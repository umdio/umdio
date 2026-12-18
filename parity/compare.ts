// Compares a Worker response with a recorded droplet response.

import type { Case } from './cases.ts';
import { differencesFor } from './differences.ts';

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
  kind: 'status' | 'header' | 'body' | 'order' | 'bytes' | 'shape';
  detail: string;
}

export interface Result {
  diffs: Diff[];
  // IDs from differences.ts whose exemptions hid a value difference.
  allowed: string[];
}

// Set per hop or by the server software, not by the app.
const IGNORED_HEADERS = new Set([
  'date',
  'server',
  'connection',
  'keep-alive',
  'content-length',
  'transfer-encoding',
  'content-encoding',
  'vary',
]);

// Headers the Worker must not add when the droplet doesn't send them.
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

interface Exempt {
  id: string;
  pattern: RegExp;
}

// applyDifferences is false when both sides are the droplet, such as the local
// copy compared with a recording from api.umd.io.
export function compare(c: Case, expected: Recorded, actual: Recorded, applyDifferences = true): Result {
  const diffs: Diff[] = [];
  const allowed = new Set<string>();
  const differences = applyDifferences ? differencesFor(c.method ?? 'GET', c.path, expected.status) : [];

  // What the Worker returns instead, where differences.ts says so. Later
  // entries override earlier ones.
  let status = expected.status;
  let body: { id: string; text: string } | undefined;
  const fixedHeaders = new Map<string, { id: string; value: string | null }>();
  const looseHeaders = new Map<string, string>();
  let decodeUrls: string | undefined;
  for (const d of differences) {
    if (d.response?.status !== undefined) status = d.response.status;
    if (d.response?.body !== undefined) body = { id: d.id, text: d.response.body };
    for (const [h, value] of Object.entries(d.response?.headers ?? {})) fixedHeaders.set(h, { id: d.id, value });
    for (const h of d.headers ?? []) looseHeaders.set(h, d.id);
    if (d.decodeUrls) decodeUrls = d.id;
  }
  const statusChanged = differences.find((d) => d.response?.status !== undefined && d.response.status !== expected.status);
  if (statusChanged) allowed.add(statusChanged.id);

  if (status !== actual.status) {
    diffs.push({ kind: 'status', detail: `expected ${status}, got ${actual.status}` });
  }

  compareHeaders(expected, actual, { fixedHeaders, looseHeaders, decodeUrls }, diffs, allowed);

  if (body) {
    if (actual.body !== body.text) {
      diffs.push({ kind: 'body', detail: `${body.id}: text differs at offset ${firstDifference(body.text, actual.body)}: ${excerpt(body.text, actual.body)}` });
    } else if (actual.body !== expected.body) allowed.add(body.id);
    return { diffs, allowed: [...allowed] };
  }
  // When the status changed, the droplet's body is for a different status
  // and there is nothing to compare with. A 500 from the droplet is a Sinatra
  // debug page with a Ruby backtrace, so only the status and headers are
  // compared.
  if (statusChanged || expected.status === 500 || c.method === 'HEAD') return { diffs, allowed: [...allowed] };

  if (c.compare === 'shape') {
    compareTopLevelKeys(expected.body, actual.body, diffs);
    return { diffs, allowed: [...allowed] };
  }

  const e = parseJson(expected.body);
  const a = parseJson(actual.body);
  if (e.ok && a.ok) {
    const exempt: Exempt[] = differences.flatMap((d) => (d.json ?? []).map((p) => ({ id: d.id, pattern: jsonPathPattern(p) })));
    const bodyDiffs: Diff[] = [];
    const bodyAllowed = new Set<string>();
    deepDiff(e.value, a.value, '$', { diffs: bodyDiffs, exempt, allowed: bodyAllowed });
    for (const id of bodyAllowed) allowed.add(id);
    // These routes sort their results, so the top-level order has to match.
    if (SORTED_ROUTES.test(new URL(c.path, 'http://x').pathname)) {
      for (const d of bodyDiffs) if (d.kind === 'order' && d.detail.startsWith('$:')) d.kind = 'body';
    }
    diffs.push(...bodyDiffs);
    if (bodyDiffs.length === 0 && bodyAllowed.size === 0 && expected.body !== actual.body) {
      diffs.push({ kind: 'bytes', detail: `same JSON, different bytes at offset ${firstDifference(expected.body, actual.body)}: ${excerpt(expected.body, actual.body)}` });
    }
  } else {
    // Sinatra's HTML 404 page, served for unrouted methods, embeds the
    // request's origin. Other text bodies, like the OpenAPI spec, contain
    // https://api.umd.io literally.
    const page = expected.status === 404 && expected.headers['content-type']?.startsWith('text/html');
    const want = page ? normalizeOrigin(expected.body, expected.base) : expected.body;
    const have = page ? normalizeOrigin(actual.body, actual.base) : actual.body;
    if (want !== have) {
      diffs.push({ kind: 'body', detail: `text differs at offset ${firstDifference(want, have)}: ${excerpt(want, have)}` });
    }
  }
  return { diffs, allowed: [...allowed] };
}

interface HeaderRules {
  // Headers whose Worker value differences.ts gives. null means not sent.
  fixedHeaders: Map<string, { id: string; value: string | null }>;
  // Headers whose values aren't compared.
  looseHeaders: Map<string, string>;
  // The ID of the entry that compares URL headers after decoding them.
  decodeUrls?: string;
}

function compareHeaders(expected: Recorded, actual: Recorded, rules: HeaderRules, diffs: Diff[], allowed: Set<string>) {
  // The droplet sends `Link: ` with an empty value on a single page of
  // results. Workers drop headers with empty values from the response, and a
  // client can't tell an empty Link header from a missing one, so headers with
  // empty values count as absent on both sides.
  const want = present(expected.headers);
  const have = present(actual.headers);

  for (const [name, { id, value }] of rules.fixedHeaders) {
    const got = have[name] ?? null;
    if (got !== value) {
      diffs.push({ kind: 'header', detail: `${name}: ${id} expects ${JSON.stringify(value)}, got ${JSON.stringify(got)}` });
    } else if ((want[name] ?? null) !== got) allowed.add(id);
  }

  for (const [name, value] of Object.entries(want)) {
    if (IGNORED_HEADERS.has(name) || rules.fixedHeaders.has(name)) continue;
    const got = have[name];
    if (got === undefined) {
      diffs.push({ kind: 'header', detail: `${name}: missing, expected ${JSON.stringify(value)}` });
      continue;
    }
    let w = URL_HEADERS.has(name) ? normalizeOrigin(value, expected.base) : value;
    let h = URL_HEADERS.has(name) ? normalizeOrigin(got, actual.base) : got;
    if (w === h) continue;
    if (URL_HEADERS.has(name) && rules.decodeUrls) {
      w = decodeURIComponent(w);
      h = decodeURIComponent(h);
      if (w === h) {
        allowed.add(rules.decodeUrls);
        continue;
      }
    }
    const id = rules.looseHeaders.get(name);
    if (id) allowed.add(id);
    else diffs.push({ kind: 'header', detail: `${name}: expected ${JSON.stringify(w)}, got ${JSON.stringify(h)}` });
  }
  for (const name of Object.keys(have)) {
    if (!WATCHED_HEADERS.has(name) || name in want || rules.fixedHeaders.has(name)) continue;
    const id = rules.looseHeaders.get(name);
    if (id) allowed.add(id);
    else diffs.push({ kind: 'header', detail: `${name}: not sent by the droplet, got ${JSON.stringify(have[name])}` });
  }
}

function present(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([, v]) => v.trim() !== ''));
}

// The droplet builds pagination URLs from the Host header, so each side's
// URLs start with its own origin.
function normalizeOrigin(value: string, base: string): string {
  return value.split(new URL(base).origin).join('{origin}');
}

// The live bus routes pass the Umo feed through, and its contents change
// between requests. NextBus-style JSON also switches between an object and an
// array depending on how many items there are, so deeper shapes aren't
// stable either. Compare that both are JSON objects with the same top-level
// keys.
function compareTopLevelKeys(expectedBody: string, actualBody: string, diffs: Diff[]) {
  const e = parseJson(expectedBody);
  const a = parseJson(actualBody);
  if (!e.ok || !a.ok) {
    if (e.ok !== a.ok) diffs.push({ kind: 'shape', detail: `expected ${e.ok ? 'JSON' : 'non-JSON'}, got ${a.ok ? 'JSON' : 'non-JSON'}` });
    return;
  }
  const keys = (v: unknown) => (isObject(v) ? Object.keys(v).sort().join(',') : typeOf(v));
  if (keys(e.value) !== keys(a.value)) {
    diffs.push({ kind: 'shape', detail: `expected top level ${keys(e.value)}, got ${keys(a.value)}` });
  }
}

// '$[*].sections' -> matches '$[0].sections', '$[12].sections', ...
function jsonPathPattern(p: string): RegExp {
  const escaped = p.replace(/[.$^()|+?{}\\]/g, '\\$&').replace(/\[\*\]/g, '\\[\\d+\\]');
  return new RegExp('^' + escaped + '$');
}

interface DiffContext {
  diffs: Diff[];
  exempt: Exempt[];
  allowed: Set<string>;
}

function deepDiff(e: unknown, a: unknown, path: string, ctx: DiffContext) {
  const { diffs } = ctx;
  if (diffs.length >= MAX_DIFFS) return;
  const exempt = ctx.exempt.find((x) => x.pattern.test(path));
  if (exempt) {
    const before = diffs.length;
    shapeDiff(e, a, path, diffs);
    if (diffs.length === before && JSON.stringify(e) !== JSON.stringify(a)) ctx.allowed.add(exempt.id);
    return;
  }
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
    for (let i = 0; i < e.length; i++) deepDiff(e[i], a[i], `${path}[${i}]`, ctx);
    return;
  }
  if (isObject(e) && isObject(a)) {
    for (const k of Object.keys(e)) {
      if (!(k in a)) diffs.push({ kind: 'body', detail: `${path}.${k}: missing` });
      else deepDiff(e[k], a[k], `${path}.${k}`, ctx);
      if (diffs.length >= MAX_DIFFS) return;
    }
    for (const k of Object.keys(a)) {
      if (!(k in e)) diffs.push({ kind: 'body', detail: `${path}.${k}: not in droplet response` });
    }
    return;
  }
  if (e !== a) diffs.push({ kind: 'body', detail: `${path}: expected ${short(e)}, got ${short(a)}` });
}

// Keys and value types only, for values listed in differences.ts. null
// matches any type, since a field can be null in one row and set in another.
// An empty list matches any list, since there is no item to check.
function shapeDiff(e: unknown, a: unknown, path: string, diffs: Diff[]) {
  if (diffs.length >= MAX_DIFFS || e === null || a === null) return;
  if (typeOf(e) !== typeOf(a)) {
    diffs.push({ kind: 'shape', detail: `${path}: expected a ${typeOf(e)}, got a ${typeOf(a)}` });
    return;
  }
  if (Array.isArray(e) && Array.isArray(a)) {
    if (e.length === 0) return;
    for (let i = 0; i < a.length; i++) shapeDiff(e[0], a[i], `${path}[${i}]`, diffs);
    return;
  }
  if (isObject(e) && isObject(a)) {
    const ek = Object.keys(e).sort().join(',');
    const ak = Object.keys(a).sort().join(',');
    if (ek !== ak) {
      diffs.push({ kind: 'shape', detail: `${path}: expected keys ${ek}, got ${ak}` });
      return;
    }
    for (const k of Object.keys(e)) shapeDiff(e[k], a[k], `${path}.${k}`, diffs);
  }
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
