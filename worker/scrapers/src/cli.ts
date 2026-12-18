// Usage:
//   tsx src/cli.ts courses [semester or year ...]   (default: current_and_next_semesters)
//   tsx src/cli.ts map
//   tsx src/cli.ts bus
//   tsx src/cli.ts majors
//
// Writes to the database at TURSO_DATABASE_URL (libsql://, http:// or
// file:), authenticating with TURSO_AUTH_TOKEN if it's set.
// --archive-dir DIR also saves each semester's parsed scrape as DIR/{semester}.json.gz.

import { parseArgs } from 'node:util';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { applyUnits } from './apply.ts';
import { openDb, type Db, type Stmt } from './db.ts';
import { planSemester, type Unit } from './courses/sync.ts';
import { scrapeSemester } from './courses/scrape.ts';
import { planMap } from './map.ts';
import { planBus } from './bus.ts';
import { planMajors } from './majors.ts';
import { currentAndNextSemesters, parseSemesterArgs } from './semesters.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'archive-dir': { type: 'string' },
  },
});

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

/**
 * A semester whose pages fail to load is left out, so it doesn't hold back the
 * others; the run then exits with an error.
 */
async function courses(db: Db, args: string[]) {
  const semesters = args.length ? parseSemesterArgs(args) : currentAndNextSemesters();
  console.log(`scraping ${semesters.join(', ')}`);
  const units: Unit[] = [];
  const failed: number[] = [];
  for (const semester of semesters) {
    let scraped;
    try {
      scraped = await scrapeSemester(semester);
    } catch (err) {
      console.error(`${semester}: scrape failed, nothing will be written for it:`, err);
      failed.push(semester);
      continue;
    }
    const { courses, sections } = scraped;
    if (values['archive-dir']) archive(values['archive-dir'], semester, { courses, sections });
    const planned = await planSemester(db, semester, courses, sections);
    const byKind: Record<string, number> = {};
    for (const u of planned) byKind[u.kind] = (byKind[u.kind] ?? 0) + 1;
    console.log(`${semester}: changes`, byKind);
    units.push(...planned);
  }
  const result = await applyUnits(db, units);
  console.log('applied', result.applied);
  console.log(`${result.rowsWritten} rows written`);
  if (failed.length) throw new Error(`scrape failed for ${failed.join(', ')}`);
}

/** Saves the parsed scrape as gzipped JSON, for the workflow to upload to the archive. */
function archive(dir: string, semester: number, data: unknown) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${semester}.json.gz`);
  writeFileSync(file, gzipSync(JSON.stringify(data)));
  console.log(`${semester}: archived to ${file}`);
}

/** Writes a plan in one transaction, so readers never see a table half-replaced. */
async function write(name: string, stmts: Stmt[]) {
  if (!stmts.length) {
    console.log(`${name} unchanged`);
    return;
  }
  const written = await db.batch(stmts);
  console.log(`${name}: ${written} rows written`);
}

const [command, ...rest] = positionals;
const db = openDb(env('TURSO_DATABASE_URL'), process.env.TURSO_AUTH_TOKEN || undefined);
try {
  if (command === 'courses') await courses(db, rest);
  else if (command === 'map') await write('map', await planMap(db));
  else if (command === 'bus') await write('bus', await planBus(db));
  else if (command === 'majors') await write('majors', await planMajors(db));
  else throw new Error(`unknown command ${command ?? '(none)'}; expected courses, map, bus or majors`);
} finally {
  db.close();
}
