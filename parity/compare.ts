// Compares a response with the one recorded earlier for the same request.

import type { Case } from './cases.ts';

export interface Recorded {
  name: string;
  method: string;
  path: string;
  base: string;
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface Diff {
  kind: 'status' | 'header' | 'body' | 'order' | 'bytes';
  detail: string;
}

// The headers the API sets itself. The rest come from the server in front of it.
const WATCHED_HEADERS = new Set([
  'content-type',
  'cache-control',
  'link',
  'x-total-count',
  'x-next-page',
  'x-prev-page',
  'x-content-type-options',
  'access-control-allow-origin',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-expose-headers',
]);

// Headers holding absolute URLs built from the request's host.
const URL_HEADERS = new Set(['link', 'x-next-page', 'x-prev-page']);

const SORTED_ROUTES = /^\/v[01]\/(courses|courses\/sections|courses\/semesters|courses\/departments|courses\/list|professors)$/;

const MAX_DIFFS = 8;

export function compare(c: Case, expected: Recorded, actual: Recorded): Diff[] {
  const diffs: Diff[] = [];
  if (expected.status !== actual.status) {
    diffs.push({ kind: 'status', detail: `expected ${expected.status}, got ${actual.status}` });
  }
  compareHeaders(expected, actual, diffs);
  if (c.method === 'HEAD') return diffs;

  const e = parseJson(expected.body);
  const a = parseJson(actual.body);
  if (e.ok && a.ok) {
    const bodyDiffs: Diff[] = [];
    deepDiff(e.value, a.value, '$', bodyDiffs);
    // These routes sort their results, so the top-level order has to match.
    if (SORTED_ROUTES.test(new URL(c.path, 'http://x').pathname)) {
      for (const d of bodyDiffs) if (d.kind === 'order' && d.detail.startsWith('$:')) d.kind = 'body';
    }
    diffs.push(...bodyDiffs);
    if (bodyDiffs.length === 0 && expected.body !== actual.body) {
      diffs.push({ kind: 'bytes', detail: `same JSON, different bytes at offset ${firstDifference(expected.body, actual.body)}: ${excerpt(expected.body, actual.body)}` });
    }
  } else {
    // The HTML 404 page for unrouted methods contains the request's origin.
    // Other text bodies, like the OpenAPI spec, contain https://api.umd.io
    // literally.
    const page = expected.status === 404 && expected.headers['content-type']?.startsWith('text/html');
    const want = page ? normalizeOrigin(expected.body, expected.base) : expected.body;
    const have = page ? normalizeOrigin(actual.body, actual.base) : actual.body;
    if (want !== have) {
      diffs.push({ kind: 'body', detail: `text differs at offset ${firstDifference(want, have)}: ${excerpt(want, have)}` });
    }
  }
  return diffs;
}

function compareHeaders(expected: Recorded, actual: Recorded, diffs: Diff[]) {
  const want = expected.headers;
  const have = actual.headers;
  for (const [name, value] of Object.entries(want)) {
    if (!WATCHED_HEADERS.has(name)) continue;
    const got = have[name];
    if (got === undefined) {
      diffs.push({ kind: 'header', detail: `${name}: missing, expected ${JSON.stringify(value)}` });
      continue;
    }
    const w = URL_HEADERS.has(name) ? normalizeOrigin(value, expected.base) : value;
    const h = URL_HEADERS.has(name) ? normalizeOrigin(got, actual.base) : got;
    if (w !== h) diffs.push({ kind: 'header', detail: `${name}: expected ${JSON.stringify(w)}, got ${JSON.stringify(h)}` });
  }
  for (const name of Object.keys(have)) {
    if (WATCHED_HEADERS.has(name) && !(name in want)) {
      diffs.push({ kind: 'header', detail: `${name}: not in the recording, got ${JSON.stringify(have[name])}` });
    }
  }
}

// Pagination URLs are built from the request's host, so each side's start with
// its own origin.
function normalizeOrigin(value: string, base: string): string {
  return value.split(new URL(base).origin).join('{origin}');
}

function deepDiff(e: unknown, a: unknown, path: string, diffs: Diff[]) {
  if (diffs.length >= MAX_DIFFS) return;
  if (typeOf(e) !== typeOf(a)) {
    diffs.push({ kind: 'body', detail: `${path}: expected ${short(e)}, got ${short(a)}` });
    return;
  }
  if (Array.isArray(e) && Array.isArray(a)) {
    if (e.length !== a.length) {
      diffs.push({ kind: 'body', detail: `${path}: expected ${e.length} items, got ${a.length}` });
      return;
    }
    const eu = e.map(unordered);
    const au = a.map(unordered);
    if (eu.some((x, i) => x !== au[i]) && [...eu].sort().join() === [...au].sort().join()) {
      diffs.push({ kind: 'order', detail: `${path}: same items in a different order` });
      return;
    }
    for (let i = 0; i < e.length; i++) deepDiff(e[i], a[i], `${path}[${i}]`, diffs);
    return;
  }
  if (isObject(e) && isObject(a)) {
    for (const k of Object.keys(e)) {
      if (!(k in a)) diffs.push({ kind: 'body', detail: `${path}.${k}: missing` });
      else deepDiff(e[k], a[k], `${path}.${k}`, diffs);
      if (diffs.length >= MAX_DIFFS) return;
    }
    for (const k of Object.keys(a)) {
      if (!(k in e)) diffs.push({ kind: 'body', detail: `${path}.${k}: not in the recording` });
    }
    return;
  }
  if (e !== a) diffs.push({ kind: 'body', detail: `${path}: expected ${short(e)}, got ${short(a)}` });
}

// Canonical form that ignores the order of every list, at any depth.
function unordered(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(unordered).sort().join(',') + ']';
  if (isObject(v)) {
    const keys = Object.keys(v).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + unordered(v[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}

function parseJson(body: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(body) };
  } catch {
    return { ok: false };
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function typeOf(v: unknown): string {
  return v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
}

function short(v: unknown): string {
  const s = JSON.stringify(v) ?? String(v);
  return s.length > 80 ? s.slice(0, 77) + '...' : s;
}

function firstDifference(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

function excerpt(a: string, b: string): string {
  const i = firstDifference(a, b);
  const from = Math.max(0, i - 20);
  return `expected ${JSON.stringify(a.slice(from, i + 40))}, got ${JSON.stringify(b.slice(from, i + 40))}`;
}
