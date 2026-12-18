// The only module that talks to the database. It goes through @libsql/client,
// so the same code writes to Turso, to `turso dev`, or to a local SQLite file.

import { createClient, type Client } from '@libsql/client';

export type Value = string | number | null;

export interface Stmt {
  sql: string;
  params: Value[];
}

export interface Db {
  all<T = Record<string, Value>>(sql: string, params?: Value[]): Promise<T[]>;
  /** Runs the statements in one write transaction and returns the rows they changed. */
  batch(stmts: Stmt[]): Promise<number>;
  close(): void;
  /** Rows changed by this connection's batches. */
  rowsWritten: number;
}

// Lists of ids are bound in chunks of this many parameters per statement.
export const MAX_PARAMS = 100;

export function stmt(sql: string, ...params: Value[]): Stmt {
  return { sql, params };
}

/** `url` is a libsql:// or http:// URL, or file:path for a local SQLite file. */
export function openDb(url: string, authToken?: string): Db {
  const client: Client = createClient({ url, authToken });
  const db: Db = {
    rowsWritten: 0,
    async all<T>(sql: string, params: Value[] = []) {
      const res = await client.execute({ sql, args: params });
      return res.rows as T[];
    },
    async batch(stmts) {
      if (!stmts.length) return 0;
      const results = await client.batch(
        stmts.map((s) => ({ sql: s.sql, args: s.params })),
        'write',
      );
      const written = results.reduce((n, r) => n + r.rowsAffected, 0);
      db.rowsWritten += written;
      return written;
    },
    close: () => client.close(),
  };
  return db;
}

/** Splits `items` so each chunk can be bound to a statement with `perItem` parameters per item. */
export function chunksFor<T>(items: T[], perItem: number, reserved = 0): T[][] {
  const size = Math.max(1, Math.floor((MAX_PARAMS - reserved) / perItem));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function placeholders(n: number): string {
  return Array.from({ length: n }, () => '?').join(', ');
}
