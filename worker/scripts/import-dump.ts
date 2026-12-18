// Converts a pg_dump custom-format dump of the umdio Postgres database into a
// SQL file for D1, then loads it with wrangler.
//
//   node scripts/import-dump.ts <dump file> [--local | --remote] [--sql-only]
//
// The dump is only read, through `pg_restore --data-only -f -`. The SQL file
// deletes every row from the tables before inserting, so running it again
// with a newer dump replaces the data. Postgres ids are kept, so meetings and
// professors_sections stay linked to their sections and professors. Rows are
// inserted in dump order, which is the order Postgres stored them; the bus,
// map and majors lists are returned in that order.

import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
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

// D1 rejects statements over 100 KB.
const MAX_STATEMENT_BYTES = 90_000;

function usage(): void {
  console.error('usage: node scripts/import-dump.ts <dump file> [--local | --remote] [--sql-only]');
  process.exit(2);
}

const args: string[] = process.argv.slice(2);
const dump = args.find((a) => !a.startsWith('--')) ?? '';
if (!dump) usage();
const target = args.includes('--remote') ? '--remote' : '--local';
const sqlOnly = args.includes('--sql-only');

const workerDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(workerDir, '.wrangler', 'import');
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, 'import.sql');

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

function sqlString(s: string): string {
  return `'${s.replaceAll("'", "''")}'`;
}

function sqlValue(field: string, kind: Kind): string {
  if (field === '\\N') return 'NULL';
  const v = unescapeCopy(field);
  switch (kind) {
    case 'int':
      if (!/^-?\d+$/.test(v)) throw new Error(`not an integer: ${v}`);
      return v;
    case 'real':
      if (!/^-?\d+(\.\d+)?(e[-+]?\d+)?$/i.test(v)) throw new Error(`not a finite float: ${v}`);
      return v;
    case 'json':
      // jsonb text has spaces after commas and colons; JSON.stringify keeps
      // the key order and drops the spaces. No JSON column holds numbers, so
      // this matches what the Ruby app printed.
      return sqlString(JSON.stringify(JSON.parse(v)));
    case 'text':
      return sqlString(v);
  }
}

async function writeTable(table: string, out: NodeJS.WritableStream): Promise<number> {
  const kinds = TABLES[table];
  const proc = spawn('pg_restore', ['--data-only', '--table', table, '-f', '-', dump], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const lines = createInterface({ input: proc.stdout!, crlfDelay: Infinity });

  let columns: string[] | null = null;
  let colKinds: Kind[] = [];
  let header = '';
  let batch: string[] = [];
  let batchBytes = 0;
  let rows = 0;

  const flush = () => {
    if (batch.length === 0) return;
    out.write(`${header}\n${batch.join(',\n')};\n`);
    batch = [];
    batchBytes = 0;
  };

  for await (const line of lines) {
    if (columns === null) {
      const m = /^COPY public\.(\w+) \(([^)]*)\) FROM stdin;$/.exec(line);
      if (m) {
        if (m[1] !== table) throw new Error(`expected COPY for ${table}, got ${m[1]}`);
        columns = m[2].split(', ').map((c) => c.replace(/^"|"$/g, ''));
        colKinds = columns.map((c) => kinds[c] ?? 'text');
        header = `INSERT INTO ${table} (${columns.map((c) => `"${c}"`).join(', ')}) VALUES`;
      }
      continue;
    }
    if (line === '\\.') {
      columns = null;
      break;
    }
    const fields = line.split('\t');
    if (fields.length !== colKinds.length) throw new Error(`${table}: expected ${colKinds.length} fields, got ${fields.length}`);
    const tuple = `(${fields.map((f, i) => sqlValue(f, colKinds[i])).join(', ')})`;
    const tupleBytes = Buffer.byteLength(tuple) + 2;
    if (batchBytes + tupleBytes + header.length > MAX_STATEMENT_BYTES) flush();
    batch.push(tuple);
    batchBytes += tupleBytes;
    rows++;
    if (rows % 50_000 === 0) console.error(`  ${table}: ${rows} rows`);
  }
  flush();

  const code: number = await new Promise((res) => proc.on('close', res));
  if (code !== 0) throw new Error(`pg_restore exited ${code} for ${table}`);
  return rows;
}

async function main() {
  const out = createWriteStream(outFile);
  // Children before parents, in case foreign keys are ever enforced.
  for (const table of Object.keys(TABLES).reverse()) out.write(`DELETE FROM ${table};\n`);

  for (const table of Object.keys(TABLES)) {
    const rows = await writeTable(table, out);
    console.error(`${table}: ${rows} rows`);
  }

  out.write(`INSERT OR REPLACE INTO table_counts (name, n) VALUES
  ('courses', (SELECT count(*) FROM courses)),
  ('sections', (SELECT count(*) FROM sections)),
  ('professors', (SELECT count(*) FROM professors));
`);
  await new Promise<void>((res, rej) => out.end((err?: Error | null) => (err ? rej(err) : res())));
  console.error(`wrote ${outFile}`);

  if (sqlOnly) return;
  console.error(`loading into D1 (${target})`);
  const r = spawnSync('npx', ['wrangler', 'd1', 'execute', 'umdio', target, '--yes', `--file=${outFile}`], {
    cwd: workerDir,
    stdio: 'inherit',
  });
  process.exit(r.status ?? 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
