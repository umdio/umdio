// Runs the map scraper against an in-memory SQLite database built from the Worker's schema.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, stmt, type Db } from '../src/db.ts';
import { MAP_URL, planMap } from '../src/map.ts';

const SCHEMA = resolve(import.meta.dirname, '../../schema.sql');

interface SourceBuilding {
  name: string;
  code: string;
  number: string;
  lng: string;
  lat: string;
}

let db: Db;

beforeEach(async () => {
  db = openDb(':memory:');
  const sql = readFileSync(SCHEMA, 'utf8')
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('--'))
    .join('\n');
  await db.batch(
    sql
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => stmt(s)),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

function mockSource(buildings: SourceBuilding[]) {
  return vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response(JSON.stringify(buildings), { status: 200 }));
}

async function sync(buildings: SourceBuilding[], url?: string) {
  mockSource(buildings);
  const stmts = await planMap(db, url);
  const written = await db.batch(stmts);
  return { stmts, written };
}

async function buildingsInOrder() {
  return db.all('SELECT pid, name, code, id, long, lat FROM buildings ORDER BY rowid');
}

const initial: SourceBuilding[] = [
  { name: 'McKeldin Library', code: 'MCK', number: '035', lng: '-76.9451', lat: '38.9859' },
  { name: 'Hornbake Library', code: 'HBK', number: '147a', lng: '-76.9415', lat: '38.9881' },
];

describe('planMap', () => {
  it('inserts buildings in source order with uppercased ids and numeric coordinates', async () => {
    const fetchSpy = mockSource(initial);
    const stmts = await planMap(db);
    await db.batch(stmts);

    expect(fetchSpy).toHaveBeenCalledWith(MAP_URL, expect.any(Object));
    expect(await buildingsInOrder()).toEqual([
      { pid: 1, name: 'McKeldin Library', code: 'MCK', id: '035', long: -76.9451, lat: 38.9859 },
      { pid: 2, name: 'Hornbake Library', code: 'HBK', id: '147A', long: -76.9415, lat: 38.9881 },
    ]);
  });

  it('writes nothing when nothing changed', async () => {
    await sync(initial);
    const { stmts, written } = await sync(initial);

    expect(stmts).toEqual([]);
    expect(written).toBe(0);
  });

  it('updates changed code, longitude, and latitude in place', async () => {
    await sync(initial);

    const codeAndLong = await sync([
      { name: 'McKeldin Library', code: 'LIB', number: '035', lng: '-76.9451', lat: '38.9859' },
      { name: 'Hornbake Library', code: 'HBK', number: '147A', lng: '-76.9420', lat: '38.9881' },
    ]);
    expect(codeAndLong.stmts).toHaveLength(2);
    expect(codeAndLong.written).toBe(2);

    const latOnly = await sync([
      { name: 'McKeldin Library', code: 'LIB', number: '035', lng: '-76.9451', lat: '38.9859' },
      { name: 'Hornbake Library', code: 'HBK', number: '147A', lng: '-76.9420', lat: '38.9885' },
    ]);
    expect(latOnly.stmts).toHaveLength(1);
    expect(latOnly.written).toBe(1);

    expect(await buildingsInOrder()).toEqual([
      { pid: 1, name: 'McKeldin Library', code: 'LIB', id: '035', long: -76.9451, lat: 38.9859 },
      { pid: 2, name: 'Hornbake Library', code: 'HBK', id: '147A', long: -76.942, lat: 38.9885 },
    ]);
  });

  it('keeps hand-added buildings and continues pids from the highest existing one', async () => {
    await db.batch([
      stmt(
        'INSERT INTO buildings (pid, name, code, id, long, lat) VALUES (?, ?, ?, ?, ?, ?)',
        42,
        'Brendan Iribe Center',
        'IRB',
        '432',
        -76.9365,
        38.9891,
      ),
    ]);

    await sync(initial);

    expect(await buildingsInOrder()).toEqual([
      { pid: 42, name: 'Brendan Iribe Center', code: 'IRB', id: '432', long: -76.9365, lat: 38.9891 },
      { pid: 43, name: 'McKeldin Library', code: 'MCK', id: '035', long: -76.9451, lat: 38.9859 },
      { pid: 44, name: 'Hornbake Library', code: 'HBK', id: '147A', long: -76.9415, lat: 38.9881 },
    ]);
  });

  it('distinguishes buildings that share a name or an id', async () => {
    const shared: SourceBuilding[] = [
      { name: 'Service Building', code: 'SER', number: '003', lng: '-76.938', lat: '38.984' },
      { name: 'Service Building', code: 'SR2', number: '004', lng: '-76.939', lat: '38.985' },
      { name: 'Service Annex', code: 'SAX', number: '003', lng: '-76.940', lat: '38.986' },
    ];
    await sync(shared);

    const { stmts } = await sync([
      shared[0],
      { ...shared[1], code: 'SRV' },
      shared[2],
    ]);

    expect(stmts).toHaveLength(1);
    expect(await buildingsInOrder()).toEqual([
      { pid: 1, name: 'Service Building', code: 'SER', id: '003', long: -76.938, lat: 38.984 },
      { pid: 2, name: 'Service Building', code: 'SRV', id: '004', long: -76.939, lat: 38.985 },
      { pid: 3, name: 'Service Annex', code: 'SAX', id: '003', long: -76.94, lat: 38.986 },
    ]);
  });

  it('throws when the source has no buildings and forwards a custom url', async () => {
    const customUrl = 'https://example.test/buildings.json';
    const fetchSpy = mockSource([]);

    await expect(planMap(db, customUrl)).rejects.toThrow(`${customUrl} has no buildings`);
    expect(fetchSpy).toHaveBeenCalledWith(customUrl, expect.any(Object));
  });
});
