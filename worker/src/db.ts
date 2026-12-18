// The only module that talks to the database. Everything else sends plain
// SQLite SQL with positional `?` parameters through this interface, so moving
// to another SQLite host means writing another implementation of Db.

export interface Db {
  all<T>(sql: string, binds: unknown[]): Promise<T[]>;
  // Runs the statements together in one round trip.
  batch(statements: [sql: string, binds: unknown[]][]): Promise<unknown[][]>;
}

export function d1(db: D1Database): Db {
  return {
    async all<T>(sql: string, binds: unknown[]): Promise<T[]> {
      return (await db.prepare(sql).bind(...binds).all<T>()).results;
    },
    async batch(statements: [string, unknown[]][]): Promise<unknown[][]> {
      const results = await db.batch(statements.map(([sql, binds]) => db.prepare(sql).bind(...binds)));
      return results.map((r) => r.results);
    },
  };
}
