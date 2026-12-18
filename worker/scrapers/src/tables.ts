// For tables the API returns whole, in insertion order (routes, stops,
// schedules, majors): when the scraped rows differ from what's stored, the
// table is emptied and refilled in the new order.

import { stmt, type Db, type Stmt, type Value } from './db.ts';

export async function planReplace(
  db: Db,
  table: string,
  rows: Record<string, Value>[],
  // Tables with a pid column get new pids continuing from the highest one,
  // as the Postgres sequence assigned them.
  { pid, allowEmpty = false }: { pid: boolean; allowEmpty?: boolean },
): Promise<Stmt[]> {
  if (!rows.length && !allowEmpty) throw new Error(`no rows scraped for ${table}`);
  if (!rows.length) {
    const [{ n }] = await db.all<{ n: number }>(`SELECT count(*) AS n FROM ${table}`);
    return n ? [stmt(`DELETE FROM ${table}`)] : [];
  }
  const columns = Object.keys(rows[0]);
  const existing = await db.all(`SELECT ${columns.join(', ')} FROM ${table} ORDER BY rowid`);
  const same =
    existing.length === rows.length && existing.every((e, i) => columns.every((c) => e[c] === rows[i][c]));
  if (same) return [];

  let next = 1;
  if (pid) {
    const [{ max }] = await db.all<{ max: number | null }>(`SELECT max(pid) AS max FROM ${table}`);
    next = (max ?? 0) + 1;
  }
  const cols = pid ? ['pid', ...columns] : columns;
  const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
  return [
    stmt(`DELETE FROM ${table}`),
    ...rows.map((r) => stmt(sql, ...(pid ? [next++] : []), ...columns.map((c) => r[c]))),
  ];
}
