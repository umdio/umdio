// The query-building parts of helpers.rb: filter parameters, comparison
// operators and sorting, turned into SQLite.
//
// The Ruby app sent its SQL to Postgres, which raised on some inputs (an
// unknown sort column, a non-integer semester) and the app answered 500. Those
// checks run here when a query executes, so a 400 from parameter parsing still
// wins over a 500, as it did when Sequel only ran the query at the end.

import { Ctx, Halt, ServerError } from './app.ts';
import { ParamValue, rubySplit, rubyToS } from './ruby.ts';
import { toJson } from './json.ts';

export type Table = 'courses' | 'sections' | 'meetings' | 'professors';

type ColKind = 'int' | 'text' | 'jsonb';

const COLUMNS: Record<Table, Record<string, ColKind>> = {
  courses: {
    pid: 'int', course_id: 'text', semester: 'int', name: 'text', dept_id: 'text', department: 'text',
    credits: 'text', description: 'text', grading_method: 'jsonb', gen_ed: 'text', core: 'jsonb',
    relationships: 'jsonb',
  },
  sections: {
    section_id: 'int', section_id_str: 'text', course_id: 'text', semester: 'int', number: 'text',
    seats: 'text', open_seats: 'text', waitlist: 'text',
  },
  meetings: {
    meeting_key: 'int', section_key: 'int', days: 'text', room: 'text', building: 'text', classtype: 'text',
    start_time: 'text', end_time: 'text', start_seconds: 'int', end_seconds: 'int',
  },
  professors: { professor_id: 'int', name: 'text' },
};

export const MALFORMED = toJson({ error_code: 400, message: 'Malformed parameters' });

// A WHERE clause under construction. `error` holds the Postgres error the
// Ruby app would have hit when running it.
export class Where {
  parts: string[] = [];
  binds: unknown[] = [];
  error: string | null = null;

  add(sql: string, ...binds: unknown[]): this {
    this.parts.push(sql);
    this.binds.push(...binds);
    return this;
  }

  fail(message: string): void {
    this.error ??= message;
  }

  merge(other: Where): this {
    this.parts.push(...other.parts);
    this.binds.push(...other.binds);
    if (other.error) this.fail(other.error);
    return this;
  }

  get empty(): boolean {
    return this.parts.length === 0;
  }

  sql(): string {
    return this.parts.length === 0 ? '1' : this.parts.map((p) => `(${p})`).join(' AND ');
  }
}

// Postgres's integer input: optional spaces, a sign and digits, within int4.
export function pgInt(v: ParamValue): number | null {
  const s = rubyToS(v);
  if (!/^\s*[+-]?\d+\s*$/.test(s)) return null;
  const n = Number(s.trim());
  if (n < -2147483648 || n > 2147483647) return null;
  return n;
}

// jsonb sorts object keys by length, then bytewise.
function jsonbCanonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(jsonbCanonical);
  if (v !== null && typeof v === 'object') {
    const keys = Object.keys(v).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
    const out: Record<string, unknown> = {};
    for (const k of keys) out[k] = jsonbCanonical((v as Record<string, unknown>)[k]);
    return out;
  }
  return v;
}

// Binds a parameter value against a column the way Postgres would have cast
// the quoted literal Sequel sent. Returns undefined when Postgres would raise.
function castValue(table: Table, col: string, v: ParamValue, where: Where): unknown {
  if (v === null) return null;
  const kind = COLUMNS[table][col];
  if (kind === 'int') {
    const n = pgInt(v);
    if (n === null) where.fail(`PG::InvalidTextRepresentation: ERROR:  invalid input syntax for integer: "${rubyToS(v)}"`);
    return n;
  }
  if (kind === 'jsonb') {
    try {
      return JSON.stringify(jsonbCanonical(JSON.parse(rubyToS(v))));
    } catch {
      where.fail('PG::InvalidTextRepresentation: ERROR:  invalid input syntax for type json');
      return null;
    }
  }
  return rubyToS(v);
}

function checkColumn(table: Table, col: string, where: Where): boolean {
  if (Object.hasOwn(COLUMNS[table], col)) return true;
  where.fail(`PG::UndefinedColumn: ERROR:  column "${col}" does not exist`);
  return false;
}

// "col op ?", or Sequel.~ of it for != (which makes it an equality test).
function comparison(table: Table, col: string, delim: string, value: ParamValue, where: Where): void {
  if (!checkColumn(table, col, where)) return;
  const bound = castValue(table, col, value, where);
  const cmp = `"${col}" ${delim} ?`;
  where.add(delim.includes('!') ? `NOT (${cmp})` : cmp, bound);
}

// Postgres LIKE is case sensitive and SQLite's isn't, so LIKE patterns become
// GLOB patterns. Backslash escapes the next character, as in Postgres.
function likeToGlob(pattern: string, where: Where): string {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    let ch = pattern[i];
    if (ch === '\\') {
      if (i + 1 >= pattern.length) {
        where.fail('PG::InvalidEscapeSequence: ERROR:  LIKE pattern must not end with escape character');
        return out;
      }
      ch = pattern[++i];
      out += ch === '*' || ch === '?' || ch === '[' ? `[${ch}]` : ch;
      continue;
    }
    if (ch === '%') out += '*';
    else if (ch === '_') out += '?';
    else if (ch === '*' || ch === '?' || ch === '[') out += `[${ch}]`;
    else out += ch;
  }
  return out;
}

// parse_delim
function parseDelim(d: string | undefined): string {
  const vals: Record<string, string> = { eq: '=', neq: '!=', lt: '<', gt: '>', leq: '<=', geq: '>=' };
  if (d === undefined) throw new ServerError("NoMethodError: undefined method `to_sym' for nil:NilClass");
  if (!Object.hasOwn(vals, d)) throw new Halt(400, MALFORMED);
  return vals[d];
}

// standardize_params_v1: "value|op" for every parameter, whitelisted or not.
function standardizeV1(c: Ctx): [string, ParamValue, string][] {
  const out: [string, ParamValue, string][] = [];
  for (const [key, value] of c.params.map) {
    if (rubyToS(value).includes('|')) {
      const x = rubySplit(value as string, '|');
      out.push([key, x[0] ?? null, parseDelim(x[1])]);
    } else {
      out.push([key, value, '=']);
    }
  }
  return out;
}

// standardize_params (v0): operators in the key, as in "credits>=3" (Rack
// reads that as key "credits>" and value "3") or "credits<3" (key only).
function standardizeV0(c: Ctx): Map<string, [ParamValue, string]> {
  const out = new Map<string, [ParamValue, string]>();
  for (let [key, value] of c.params.map) {
    let delim: string;
    if (key.includes('<') || key.includes('>')) {
      delim = key.includes('<') ? '<' : '>';
      const parts = rubySplit(key, delim);
      if (parts.length === 1) {
        key = parts[0];
        delim += '=';
      } else {
        key = parts[0];
        value = parts[1];
      }
    } else if (key.includes('!')) {
      key = rubySplit(key, '!')[0];
      delim = '!=';
    } else if (value !== null) {
      delim = '=';
    } else {
      throw new Halt(400, MALFORMED);
    }
    if (typeof value === 'string') value = value.replace(/ {2,}/g, ' ');
    // Ruby assigns into a hash, so a repeated key keeps its first position.
    out.set(key, [value, delim]);
  }
  return out;
}

export function parseQueryV0(c: Ctx, table: Table, valid: string[]): Where {
  const where = new Where();
  for (const [key, [value, delim]] of standardizeV0(c)) {
    if (!valid.includes(key)) continue;
    comparison(table, key, delim, value, where);
  }
  return where;
}

export function parseQueryV1(c: Ctx, table: Table, valid: string[]): Where {
  const where = new Where();
  const std = new Map<string, [ParamValue, string]>();
  for (const [k, v, d] of standardizeV1(c)) std.set(k, [v, d]);
  for (const [key, [value, delim]] of std) {
    if (!valid.includes(key)) continue;
    if (key === 'gen_ed') {
      if (!checkColumn(table, key, where)) continue;
      const glob = likeToGlob(`%${rubyToS(value)}%`, where);
      where.add(delim.includes('!') ? 'NOT ("gen_ed" GLOB ?)' : '"gen_ed" GLOB ?', glob);
    } else {
      comparison(table, key, delim, value, where);
    }
  }
  return where;
}

export interface SortKey {
  col: string;
  desc: boolean;
}

// parse_sorting_params: sets request.params['sort'] to the default when it's
// missing or nil, as the Ruby did.
export function parseSorting(c: Ctx, dflt: string): SortKey[] {
  if (!c.params.truthy('sort')) c.params.set('sort', dflt);
  const sort = rubyToS(c.params.get('sort'));
  if (sort === '') return [{ col: 'pid', desc: false }];
  return rubySplit(sort, ',').map((s) => {
    if (s[0] === '+' || s[0] === '-') return { col: s.slice(1), desc: s[0] === '-' };
    return { col: s, desc: false };
  });
}

// ORDER BY, with Postgres's NULL placement.
export function orderBy(table: Table, sort: SortKey[], where: Where, prefix = ''): string {
  for (const k of sort) checkColumn(table, k.col, where);
  return sort.map((k) => `${prefix}"${k.col.replaceAll('"', '""')}" ${k.desc ? 'DESC NULLS FIRST' : 'ASC NULLS LAST'}`).join(', ');
}

export function columnKind(table: Table, col: string): ColKind | undefined {
  return COLUMNS[table][col];
}

export async function all<T = Record<string, unknown>>(c: Ctx, where: Where | null, sql: string, binds: unknown[]): Promise<T[]> {
  if (where?.error) throw new ServerError(where.error);
  try {
    const r = await c.db.prepare(sql).bind(...binds).all<T>();
    return r.results;
  } catch (e) {
    throw new ServerError(e instanceof Error ? e.message : String(e));
  }
}

export async function first<T = Record<string, unknown>>(c: Ctx, sql: string, binds: unknown[]): Promise<T | null> {
  try {
    return await c.db.prepare(sql).bind(...binds).first<T>();
  } catch (e) {
    throw new ServerError(e instanceof Error ? e.message : String(e));
  }
}

// ORDER BY on a text column in Postgres 11 with the en_US.UTF-8 collation.
// ICU's en-US collator with punctuation ignored orders all 10,850 professor
// names the same way; equal strings fall back to byte order, as glibc does.
const collator = new Intl.Collator('en-US', { ignorePunctuation: true });

export function compareCollated(a: string | null, b: string | null): number {
  // Postgres puts NULLs last in ascending order.
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}
