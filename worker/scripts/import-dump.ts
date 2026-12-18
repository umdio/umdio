// Builds a SQLite database file from a pg_dump custom-format dump of the
// umdio Postgres database. Turso creates the database from that file.
//
//   node scripts/import-dump.ts <dump file> <output .db file> [--create <turso db name>]
//
// The dump is only read, through `pg_restore --data-only -f -`. The output
// file must not exist yet. With --create, the script then runs
// `turso db create <name> --from-file <output>`. Postgres ids are kept, so
// meetings and professors_sections stay linked to their sections and
// professors. Rows are inserted in dump order, which is the order Postgres
// stored them; the bus, map and majors lists are returned in that order.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

type Kind = 'int' | 'real' | 'text' | 'json';

// Column kinds per table. Columns not listed are text.
const TABLES: Record<string, Record<string, Kind>> = {
  courses: { pid: 'int', semester: 'int', grading_method: 'json', core: 'json', relationships: 'json' },
  sections: { section_id: 'int', semester: 'int' },
  meetings: { meeting_key: 'int', section_key: 'int', start_seconds: 'int', end_seconds: 'int' },
  professors: { professor_id: 'int' },
  professors_sections: { professor_id: 'int', section_id: 'int' },
  routes: {
    pid: 'int', lat_max: 'real', lat_min: 'real', long_max: 'real', long_min: 'real',
    stops: 'json', directions: 'json', paths: 'json',
  },
  stops: { pid: 'int', long: 'real', lat: 'real' },
  schedules: { stops: 'json', trips: 'json' },
  buildings: { pid: 'int', long: 'real', lat: 'real' },
  majors: { pid: 'int' },
};

function usage(): never {
  console.error('usage: node scripts/import-dump.ts <dump file> <output .db file> [--create <turso db name>]');
  process.exit(2);
}

const args: string[] = process.argv.slice(2);
const createAt = args.indexOf('--create');
const tursoName = createAt >= 0 ? args.splice(createAt, 2)[1] : undefined;
if (createAt >= 0 && !tursoName) usage();
const [dump, outFile] = args;
if (!dump || !outFile || args.length !== 2) usage();
if (existsSync(outFile)) {
  console.error(`${outFile} already exists`);
  process.exit(2);
}

const workerDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Decodes one field of COPY text format.
function unescapeCopy(s: string): string {
  if (!s.includes('\\')) return s;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '\\') {
      out += c;
      continue;
    }
    const n = s[++i];
    switch (n) {
      case 'b': out += '\b'; break;
      case 'f': out += '\f'; break;
      case 'n': out += '\n'; break;
      case 'r': out += '\r'; break;
      case 't': out += '\t'; break;
      case 'v': out += '\v'; break;
      case 'x': {
        const m = /^[0-9a-fA-F]{1,2}/.exec(s.slice(i + 1))!;
        out += String.fromCharCode(parseInt(m[0], 16));
        i += m[0].length;
        break;
      }
      default:
        if (n >= '0' && n <= '7') {
          const m = /^[0-7]{1,3}/.exec(s.slice(i))!;
          out += String.fromCharCode(parseInt(m[0], 8));
          i += m[0].length - 1;
        } else {
          out += n;
        }
    }
  }
  return out;
}

type Value = bigint | number | string | null;

function value(field: string, kind: Kind): Value {
  if (field === '\\N') return null;
  const v = unescapeCopy(field);
  switch (kind) {
    case 'int':
      if (!/^-?\d+$/.test(v)) throw new Error(`not an integer: ${v}`);
      return BigInt(v);
    case 'real':
      if (!/^-?\d+(\.\d+)?(e[-+]?\d+)?$/i.test(v)) throw new Error(`not a finite float: ${v}`);
      return Number(v);
    case 'json':
      // jsonb text has spaces after commas and colons; JSON.stringify keeps
      // the key order and drops the spaces. No JSON column holds numbers, so
      // this matches what the Ruby app printed.
      return JSON.stringify(JSON.parse(v));
    case 'text':
      return v;
  }
}

async function loadTable(db: DatabaseSync, table: string): Promise<number> {
  const kinds = TABLES[table];
  const proc = spawn('pg_restore', ['--data-only', '--table', table, '-f', '-', dump], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed: Promise<number | null> = new Promise((res) => proc.on('close', res));
  const lines = createInterface({ input: proc.stdout!, crlfDelay: Infinity });

  let columns: string[] | null = null;
  let colKinds: Kind[] = [];
  let insert: ReturnType<DatabaseSync['prepare']> | null = null;
  let rows = 0;

  for await (const line of lines) {
    if (insert === null) {
      const m = /^COPY public\.(\w+) \(([^)]*)\) FROM stdin;$/.exec(line);
      if (m) {
        if (m[1] !== table) throw new Error(`expected COPY for ${table}, got ${m[1]}`);
        columns = m[2].split(', ').map((c) => c.replace(/^"|"$/g, ''));
        colKinds = columns.map((c) => kinds[c] ?? 'text');
        insert = db.prepare(
          `INSERT INTO ${table} (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        );
      }
      continue;
    }
    if (line === '\\.') break;
    const fields = line.split('\t');
    if (fields.length !== colKinds.length) throw new Error(`${table}: expected ${colKinds.length} fields, got ${fields.length}`);
    insert.run(...fields.map((f, i) => value(f, colKinds[i])));
    rows++;
    if (rows % 50_000 === 0) console.error(`  ${table}: ${rows} rows`);
  }
  lines.close();
  proc.stdout!.resume();

  const code = await closed;
  if (code !== 0) throw new Error(`pg_restore exited ${code} for ${table}`);
  return rows;
}

async function main() {
  const db = new DatabaseSync(outFile);
  db.exec(readFileSync(join(workerDir, 'schema.sql'), 'utf8'));
  db.exec('BEGIN');
  for (const table of Object.keys(TABLES)) {
    const rows = await loadTable(db, table);
    console.error(`${table}: ${rows} rows`);
  }
  db.exec('COMMIT');
  db.exec('VACUUM');
  // Turso's --from-file upload creates an empty database unless the file is in WAL mode.
  db.exec('PRAGMA journal_mode=WAL');
  db.close();
  console.error(`wrote ${outFile}`);

  if (!tursoName) return;
  console.error(`creating Turso database ${tursoName}`);
  const r = spawnSync('turso', ['db', 'create', tursoName, '--from-file', outFile], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
