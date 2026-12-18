// The only module that talks to the database. Everything else sends plain
// SQLite SQL with positional `?` parameters through this interface, so moving
// to another SQLite host means writing another implementation of Db.

import { Client, createClient, InValue, ResultSet } from '@libsql/client/web';

export interface Db {
  all<T>(sql: string, binds: unknown[]): Promise<T[]>;
  // Runs the statements together in one round trip.
  batch(statements: [sql: string, binds: unknown[]][]): Promise<unknown[][]>;
}

export interface DbEnv {
  TURSO_DATABASE_URL: string;
  TURSO_AUTH_TOKEN?: string;
}

// libsql rows also carry their values by index; handlers expect plain objects.
function objects<T>(rs: ResultSet): T[] {
  return rs.rows.map((row) => Object.fromEntries(rs.columns.map((col, i) => [col, row[i]])) as T);
}

// One HTTP client per isolate, reused across requests.
let cached: { url: string; client: Client } | undefined;

export function turso(env: DbEnv): Db {
  if (cached?.url !== env.TURSO_DATABASE_URL) {
    cached = {
      url: env.TURSO_DATABASE_URL,
      client: createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN }),
    };
  }
  const client = cached.client;
  return {
    async all<T>(sql: string, binds: unknown[]): Promise<T[]> {
      return objects<T>(await client.execute({ sql, args: binds as InValue[] }));
    },
    async batch(statements: [string, unknown[]][]): Promise<unknown[][]> {
      const results = await client.batch(
        statements.map(([sql, binds]) => ({ sql, args: binds as InValue[] })),
        'read',
      );
      return results.map((rs) => objects(rs));
    },
  };
}
