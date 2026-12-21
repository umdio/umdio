// Usage:
//   node parity/run.ts record  --base <url> --out <dir>      [--semester <semester>] [--only <text>]
//   node parity/run.ts compare --base <url> --snapshot <dir> [--semester <semester>] [--only <text>]
//
// `record` requests every case from one server and saves the responses, one
// JSON file per case. It reports cases whose status isn't the one the case
// expects.
//
// `compare` requests every case from a server and compares each response with
// the recorded one.
//
// Most cases ask for 202308, which Testudo no longer lists. For a local database
// that doesn't have it, --semester sends another one in its place.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { CASES, STABLE, type Case } from './cases.ts';
import { compare, type Recorded } from './compare.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    base: { type: 'string' },
    out: { type: 'string' },
    snapshot: { type: 'string' },
    only: { type: 'string' },
    semester: { type: 'string' },
    'strict-order': { type: 'boolean' },
  },
});

const command = positionals[0];
const base = values.base?.replace(/\/$/, '');
if (!base || (command !== 'record' && command !== 'compare')) {
  console.error('usage: node parity/run.ts record --base <url> --out <dir> | compare --base <url> --snapshot <dir> [--semester <semester>] [--only <text>]');
  process.exit(2);
}
const cases = CASES.map((c) => (values.semester ? { ...c, path: c.path.replaceAll(STABLE, values.semester) } : c)).filter((c) => !values.only || c.name.includes(values.only) || c.path.includes(values.only));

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

// Requests the cases ten at a time and returns the responses in order.
async function requestAll(list: Case[]): Promise<Recorded[]> {
  const out: Recorded[] = [];
  for (let i = 0; i < list.length; i += 10) out.push(...(await Promise.all(list.slice(i, i + 10).map(request))));
  return out;
}

async function record(outDir: string) {
  mkdirSync(outDir, { recursive: true });
  let unexpected = 0;
  const responses = await requestAll(cases);
  for (const [i, c] of cases.entries()) {
    const r = responses[i];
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
  const responses = await requestAll(cases);
  let missing = 0;
  let orderOnly = 0;
  for (const [i, c] of cases.entries()) {
    const file = join(snapshotDir, `${c.name}.json`);
    if (!existsSync(file)) {
      missing++;
      console.log(`[${i + 1}/${cases.length}] SKIP ${c.name}: not in snapshot`);
      continue;
    }
    const expected: Recorded = JSON.parse(readFileSync(file, 'utf8'));
    const actual = responses[i];
    const diffs = compare(c, expected, actual);
    const notes: string[] = [];
    // Most lists come from queries without ORDER BY, so their order isn't part
    // of the contract.
    if (!values['strict-order'] && diffs.length && diffs.every((d) => d.kind === 'order')) {
      orderOnly++;
      notes.push(`order differs: ${diffs.map((d) => d.detail.split(':')[0]).join(', ')}`);
    }
    if (diffs.length === 0 || notes.some((n) => n.startsWith('order'))) {
      console.log(`[${i + 1}/${cases.length}] ok   ${c.name}${notes.length ? ` (${notes.join('; ')})` : ''}`);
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
