// helpers.rb and the shared parts of courses_helpers.rb.

import { Ctx, Halt, ServerError } from './app.ts';
import { toJson } from './json.ts';
import { rubyIsNumber, rubyToI, rubyToS } from './ruby.ts';
import { first, pgInt } from './sql.ts';

export interface Page {
  limit: number;
  page: bigint;
  offset: bigint;
  count: number;
  next: string;
  prev: string;
}

// begin_paginate!. The count is of the whole table, as in the Ruby.
export async function beginPaginate(c: Ctx, table: 'courses' | 'sections' | 'professors'): Promise<Page> {
  const p = c.params;
  let page = rubyToI(p.truthy('page') ? p.get('page') : 1n);
  if (page < 1n) page = 1n;
  p.set('page', page);

  let perPage = rubyToI(p.truthy('per_page') ? p.get('per_page') : 30n);
  if (perPage > 100n) perPage = 100n;
  if (perPage < 1n) perPage = 1n;
  p.set('per_page', perPage);
  const limit = Number(perPage);

  const base = `${c.baseUrl}${c.path}?`;
  p.set('page', page + 1n);
  const next = base + p.toLinkQuery();

  const row = await first<{ n: number }>(c, 'SELECT n FROM table_counts WHERE name = ?', [table]);
  const count = row?.n ?? 0;

  let prevPage = page - 1n;
  const bigCount = BigInt(count);
  if (prevPage * perPage > bigCount) prevPage = (bigCount + perPage - 1n) / perPage;
  p.set('page', prevPage);
  const prev = base + p.toLinkQuery();

  const offset = (page - 1n) * perPage;
  if (offset > 9223372036854775807n) throw new ServerError('PG::NumericValueOutOfRange: ERROR:  bigint out of range');
  return { limit, page, offset, count, next, prev };
}

// end_paginate!
export function endPaginate(c: Ctx, pg: Page, resultCount: number): void {
  let link = '';
  const hasNext = !(resultCount === 0 || resultCount < pg.limit);
  if (hasNext) {
    link += `<${pg.next}>; rel="next"`;
    c.headers.set('X-Next-Page', pg.next);
  }
  if (resultCount > 0 && pg.page > 1n) link += ', ';
  if (pg.page !== 1n) {
    link += `<${pg.prev}>; rel="prev"`;
    c.headers.set('X-Prev-Page', pg.prev);
  }
  c.headers.set('Link', link);
  c.headers.set('X-Total-Count', String(pg.count));
}

// SQLite takes OFFSET as a signed 64-bit integer.
export function limitOffset(pg: Page): string {
  return `LIMIT ${pg.limit} OFFSET ${pg.offset}`;
}

// current_semester, in UTC like the droplet's container.
export function currentSemester(now = new Date()): string {
  const month = now.getUTCMonth() + 1;
  const year = now.getUTCFullYear();
  if (month >= 3 && month <= 10) return `${year}08`;
  return `${month === 11 || month === 12 ? year + 1 : year}01`;
}

// check_semester, including the droplet's uncommitted edit that lets any
// value containing "|" through.
export async function checkSemester(c: Ctx, semester: string): Promise<void> {
  if (semester === 'most_recent') return;
  if (semester.includes('|')) return;
  if (!([...semester].length === 6 && rubyIsNumber(semester))) {
    throw new Halt(400, toJson({ error_code: 400, message: 'Invalid semester parameter! semester must be 6 digits' }));
  }
  const n = pgInt(semester);
  if (n === null) throw new ServerError(`PG::InvalidTextRepresentation: ERROR:  invalid input syntax for integer: "${semester}"`);
  const row = await first(c, 'SELECT 1 AS x FROM courses WHERE semester = ? LIMIT 1', [n]);
  if (!row) throw new Halt(400, toJson({ error_code: 400, message: "We don't have data for this semester!" }));
}

// fix_sem
export async function fixSem(c: Ctx): Promise<void> {
  if (!c.params.truthy('semester')) c.params.set('semester', currentSemester());
  await checkSemester(c, rubyToS(c.params.get('semester')));
}

// rename_param
export function renameParam(c: Ctx, from: string, to: string): void {
  if (!c.params.truthy(from)) return;
  const v = c.params.get(from)!;
  c.params.set(to, v);
  c.params.delete(from);
}

// upper_param
export function upperParam(c: Ctx, name: string): void {
  if (!c.params.truthy(name)) return;
  c.params.set(name, rubyToS(c.params.get(name)).toUpperCase());
}

// The expand handling in the courses before filters.
export function fixExpand(c: Ctx): void {
  if (c.params.truthy('expand')) c.params.set('expand', rubyToS(c.params.get('expand')).toLowerCase() === 'sections');
}

export function isCourseId(s: string): boolean {
  return /^[A-Z]{4}\d{3}[A-Z]?$/m.test(s);
}

export function isSectionNumber(s: string): boolean {
  return /^[A-Za-z0-9]{4}$/m.test(s);
}

export function isFullSectionId(s: string): boolean {
  return /^[A-Z]{4}\d{3}[A-Z]?-[A-Za-z0-9]{4}$/m.test(s);
}
