// Usage:
//   tsx src/cli.ts courses [semester or year ...]   (default: current_and_next_semesters)
//   tsx src/cli.ts map
//
// Writes to local D1 (the state `wrangler dev` uses) unless --remote is given.
// --remote reads CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN and D1_DATABASE_ID.
// --max-rows-written N stops writing once a run has written N rows.
// --archive-dir DIR also saves each semester's parsed scrape as DIR/{semester}.json.gz.

import { parseArgs } from 'node:util';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { applyUnits } from './apply.ts';
import { localDb, remoteDb, type Db } from './db.ts';
import { planSemester, type Unit } from './courses/sync.ts';
import { scrapeSemester } from './courses/scrape.ts';
import { planMap } from './map.ts';
import { currentAndNextSemesters, parseSemesterArgs } from './semesters.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    remote: { type: 'boolean', default: false },
    // D1's free plan allows 100,000 rows written a day, and when they run out
    // every query fails until midnight UTC, the API's reads included. This
    // leaves room for the map scraper and for the last batch to run over.
    'max-rows-written': { type: 'string', default: '90000' },
    'archive-dir': { type: 'string' },
  },
});

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

async function openDb(): Promise<Db> {
  if (values.remote) return remoteDb(env('CLOUDFLARE_ACCOUNT_ID'), env('D1_DATABASE_ID'), env('CLOUDFLARE_API_TOKEN'));
  return localDb(resolve(import.meta.dirname, '../../wrangler.toml'));
}

async function courses(db: Db, args: string[]) {
  const semesters = args.length ? parseSemesterArgs(args) : currentAndNextSemesters();
  console.log(`scraping ${semesters.join(', ')}`);
  const units: Unit[] = [];
  for (const semester of semesters) {
    const { courses, sections } = await scrapeSemester(semester);
    if (values['archive-dir']) archive(values['archive-dir'], semester, { courses, sections });
    const planned = await planSemester(db, semester, courses, sections);
    const byKind: Record<string, number> = {};
    for (const u of planned) byKind[u.kind] = (byKind[u.kind] ?? 0) + 1;
    console.log(`${semester}: changes`, byKind);
    units.push(...planned);
  }
  const result = await applyUnits(db, units, Number(values['max-rows-written']));
  console.log('applied', result.applied);
  if (Object.keys(result.skipped).length) {
    console.log('skipped at the write budget, left for the next run', result.skipped);
  }
  console.log(`${db.rowsRead} rows read, ${db.rowsWritten} rows written`);
}

/** Saves the parsed scrape as gzipped JSON, for the workflow to upload to the archive. */
function archive(dir: string, semester: number, data: unknown) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${semester}.json.gz`);
  writeFileSync(file, gzipSync(JSON.stringify(data)));
  console.log(`${semester}: archived to ${file}`);
}

async function map(db: Db) {
  const stmts = await planMap(db);
  if (!stmts.length) {
    console.log('buildings unchanged');
    return;
  }
  const written = await db.batch(stmts);
  console.log(`updated buildings: ${stmts.length} changes, ${written} rows written`);
}

const [command, ...rest] = positionals;
const db = await openDb();
try {
  if (command === 'courses') await courses(db, rest);
  else if (command === 'map') await map(db);
  else throw new Error(`unknown command ${command ?? '(none)'}; expected courses or map`);
} finally {
  await db.close();
}
