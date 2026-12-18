// Map buildings, ported from app/scrapers/map_scraper.rb. The source is a
// hand-maintained JSON file in the umdio-data repo.
//
// The Ruby scraper emptied the table and reloaded it from the file. The live
// table also has buildings added by hand that the file doesn't list (Iribe
// Center, Yahentamitsi and others), so this only adds and updates.

import { stmt, type Db, type Stmt } from './db.ts';
import { fetchJson } from './http.ts';

export const MAP_URL = 'https://raw.githubusercontent.com/umdio/umdio-data/master/umd-building-gis.json';

interface SourceBuilding {
  name: string;
  code: string;
  number: string;
  lng: string;
  lat: string;
}

interface BuildingRow {
  pid: number;
  name: string | null;
  code: string | null;
  id: string | null;
  long: number | null;
  lat: number | null;
}

// Names and ids each repeat in the file, but the pair doesn't.
const key = (name: string | null, id: string | null) => `${name}|${id}`;

/**
 * The API lists buildings in insertion order, so updates happen in place and
 * new buildings go at the end. New pids continue from the highest existing
 * one, like the Postgres sequence did.
 */
export async function planMap(db: Db, url = MAP_URL): Promise<Stmt[]> {
  const source = await fetchJson<SourceBuilding[]>(url);
  if (!source.length) throw new Error(`${url} has no buildings`);

  const rows = await db.all<BuildingRow>('SELECT rowid AS rid, pid, name, code, id, long, lat FROM buildings');
  const existing = new Map(rows.map((r) => [key(r.name, r.id), r]));
  let nextPid = rows.reduce((max, r) => Math.max(max, r.pid), 0) + 1;

  const stmts: Stmt[] = [];
  for (const b of source) {
    const id = b.number.toUpperCase();
    const long = Number(b.lng);
    const lat = Number(b.lat);
    const row = existing.get(key(b.name, id));
    if (!row) {
      stmts.push(stmt('INSERT INTO buildings (pid, name, code, id, long, lat) VALUES (?, ?, ?, ?, ?, ?)', nextPid++, b.name, b.code, id, long, lat));
    } else if (row.code !== b.code || row.long !== long || row.lat !== lat) {
      stmts.push(stmt('UPDATE buildings SET code = ?, long = ?, lat = ? WHERE pid = ?', b.code, long, lat, row.pid));
    }
  }
  return stmts;
}
