// Usage:
//   node parity/run.ts record  --base <url> --out <dir>      [--only <text>]
//   node parity/run.ts compare --base <url> --snapshot <dir> [--only <text>]
//
// `record` requests every case from one server (the droplet, or the local copy
// in parity/droplet) and saves the responses, one JSON file per case. It
// reports cases whose status isn't the one the case expects.
//
// `compare` requests every case from another server (the Worker) and compares
// each response with the recorded one.
//
// Requests go one at a time. Against api.umd.io there is a pause between
// requests, and recording stops if the droplet starts returning 502/503/504.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { CASES, type Case } from './cases.ts';
import { compare, type Recorded } from './compare.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    base: { type: 'string' },
    out: { type: 'string' },
    snapshot: { type: 'string' },
    only: { type: 'string' },
    'delay-ms': { type: 'string' },
    'strict-order': { type: 'boolean' },
  },
});

const command = positionals[0];
const base = values.base?.replace(/\/$/, '');
if (!base || (command !== 'record' && command !== 'compare')) {
  console.error('usage: node parity/run.ts record --base <url> --out <dir> | compare --base <url> --snapshot <dir> [--only <text>]');
  process.exit(2);
}
const isDroplet = new URL(base).hostname === 'api.umd.io';
const delayMs = Number(values['delay-ms'] ?? (isDroplet ? 1000 : 0));
const cases = CASES.filter((c) => !values.only || c.name.includes(values.only) || c.path.includes(values.only));

const names = new Set<string>();
for (const c of CASES) {
  if (names.has(c.name)) throw new Error(`duplicate case name ${c.name}`);
  names.add(c.name);
}

async function request(c: Case): Promise<Recorded> {
  const method = c.method ?? 'GET';
  const res = await fetch(base + c.path, {
    method,
    headers: { 'User-Agent': 'umdio-parity', ...c.headers },
    redirect: 'manual',
    signal: AbortSignal.timeout(60_000),
  });
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => (headers[k] = v));
  return { name: c.name, method, path: c.path, base: base!, status: res.status, headers, body: await res.text() };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const unhealthy = (s: number) => s === 502 || s === 503 || s === 504;

async function record(outDir: string) {
  mkdirSync(outDir, { recursive: true });
  let unexpected = 0;
  for (const [i, c] of cases.entries()) {
    if (i > 0) await sleep(delayMs);
    let r = await request(c);
    if (unhealthy(r.status) && !unhealthy(c.status)) {
      console.log(`${c.name}: got ${r.status}, waiting 30s before one retry`);
      await sleep(30_000);
      r = await request(c);
      if (unhealthy(r.status)) {
        console.log(`${c.name}: got ${r.status} again; stopping so the server can recover`);
        process.exit(1);
      }
    }
    writeFileSync(join(outDir, `${c.name}.json`), JSON.stringify(r, null, 2) + '\n');
    const ok = r.status === c.status;
    if (!ok) unexpected++;
    console.log(`[${i + 1}/${cases.length}] ${ok ? 'ok  ' : 'DIFF'} ${r.status} ${c.name}${ok ? '' : ` (case expects ${c.status})`}`);
  }
  console.log(`recorded ${cases.length} cases to ${outDir}; ${unexpected} with a status other than the case expects`);
  if (unexpected) process.exit(1);
}

async function compareAll(snapshotDir: string) {
  const byKind: Record<string, number> = {};
  let failed = 0;
  let missing = 0;
  let orderOnly = 0;
  for (const [i, c] of cases.entries()) {
    const file = join(snapshotDir, `${c.name}.json`);
    if (!existsSync(file)) {
      missing++;
      console.log(`[${i + 1}/${cases.length}] SKIP ${c.name}: not in snapshot`);
      continue;
    }
    if (i > 0) await sleep(delayMs);
    const expected: Recorded = JSON.parse(readFileSync(file, 'utf8'));
    const actual = await request(c);
    const diffs = compare(c, expected, actual);
    if (diffs.length === 0) {
      console.log(`[${i + 1}/${cases.length}] ok   ${c.name}`);
      continue;
    }
    // Most lists come from queries without ORDER BY, and Postgres returns
    // those rows in a different order from one request to the next, so the
    // droplet has no fixed order to match there.
    if (!values['strict-order'] && diffs.every((d) => d.kind === 'order')) {
      orderOnly++;
      console.log(`[${i + 1}/${cases.length}] ok   ${c.name} (order differs: ${diffs.map((d) => d.detail.split(':')[0]).join(', ')})`);
      continue;
    }
    failed++;
    const kinds = [...new Set(diffs.map((d) => d.kind))];
    for (const k of kinds) byKind[k] = (byKind[k] ?? 0) + 1;
    console.log(`[${i + 1}/${cases.length}] FAIL ${c.name} [${kinds.join(', ')}]  ${c.method ?? 'GET'} ${c.path}`);
    for (const d of diffs) console.log(`       ${d.kind}: ${d.detail}`);
  }
  const summary = Object.entries(byKind).map(([k, n]) => `${k} ${n}`).join(', ');
  console.log(
    `\n${cases.length - failed - missing} match (${orderOnly} only in list order), ${failed} differ${summary ? ` (${summary})` : ''}, ${missing} not in snapshot`,
  );
  if (failed || missing) process.exit(1);
}

if (command === 'record') {
  if (!values.out) throw new Error('record needs --out <dir>');
  await record(values.out);
} else {
  if (!values.snapshot) throw new Error('compare needs --snapshot <dir>');
  await compareAll(values.snapshot);
}
