// helpers.rb and the shared parts of courses_helpers.rb.

import { Ctx, Halt, ServerError } from './app.ts';
import { toJson } from './json.ts';
import { rubyIsNumber, rubyToI, rubyToS } from './ruby.ts';
import { first, MALFORMED, pgInt } from './sql.ts';

export interface Page {
  limit: number;
  page: bigint;
  perPage: bigint;
  offset: bigint;
  // The query string with `page` replaced, from the parameters as they were
  // when the request started.
  query: (page: bigint) => string;
}

// begin_paginate!: reads page and per_page (default 30, at most 100) and
// writes the values used back into the parameters.
export function beginPaginate(c: Ctx): Page {
  const p = c.params;
  let page = rubyToI(p.truthy('page') ? p.get('page') : 1n);
  if (page < 1n) page = 1n;
  p.set('page', page);

  let perPage = rubyToI(p.truthy('per_page') ? p.get('per_page') : 30n);
  if (perPage > 100n) perPage = 100n;
  if (perPage < 1n) perPage = 1n;
  p.set('per_page', perPage);

  const offset = (page - 1n) * perPage;
  if (offset > 9223372036854775807n) throw new Halt(400, MALFORMED);

  const entries = [...p.map];
  const query = (n: bigint) =>
    entries
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(k === 'page' ? String(n) : rubyToS(v))}`)
      .join('&');
  return { limit: Number(perPage), page, perPage, offset, query };
}

// end_paginate!: the pagination headers for a page of `resultCount` rows out
// of `total` matching rows.
export function endPaginate(c: Ctx, pg: Page, resultCount: number, total: number): void {
  const base = `${c.baseUrl}${c.path}?`;
  const links: string[] = [];
  if (pg.offset + BigInt(resultCount) < BigInt(total)) {
    const next = base + pg.query(pg.page + 1n);
    links.push(`<${next}>; rel="next"`);
    c.headers.set('X-Next-Page', next);
  }
  if (pg.page > 1n) {
    // From past the end, prev is the last page.
    const lastPage = BigInt(total) === 0n ? 1n : (BigInt(total) + pg.perPage - 1n) / pg.perPage;
    const prev = base + pg.query(pg.page - 1n < lastPage ? pg.page - 1n : lastPage);
    links.push(`<${prev}>; rel="prev"`);
    c.headers.set('X-Prev-Page', prev);
  }
  if (links.length > 0) c.headers.set('Link', links.join(', '));
  c.headers.set('X-Total-Count', String(total));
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
  if (n === null) {
    throw new Halt(400, toJson({ error_code: 400, message: 'Invalid semester parameter! semester must be 6 digits' }));
  }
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
