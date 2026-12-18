// Access to D1 from Node. Locally this goes through wrangler's
// getPlatformProxy, which uses the same local state as `wrangler dev`; in
// GitHub Actions it goes through the D1 REST API.

import { dirname, join } from 'node:path';

export type Value = string | number | null;

export interface Stmt {
  sql: string;
  params: Value[];
}

interface Meta {
  rows_read?: number;
  rows_written?: number;
}

export interface Db {
  all<T = Record<string, Value>>(sql: string, params?: Value[]): Promise<T[]>;
  /** Runs the statements in order and returns the rows written, counting index entries, as D1 reports them. */
  batch(stmts: Stmt[]): Promise<number>;
  close(): Promise<void>;
  /** Totals D1 reported for this connection; these are what the daily limits count. */
  rowsRead: number;
  rowsWritten: number;
}

// D1 allows 100 bound parameters per statement.
export const MAX_PARAMS = 100;

export function stmt(sql: string, ...params: Value[]): Stmt {
  return { sql, params };
}

function counting(
  run: {
    all<T>(sql: string, params: Value[]): Promise<{ results: T[]; meta: Meta }>;
    batch(stmts: Stmt[]): Promise<Meta[]>;
  },
  close: () => Promise<void>,
): Db {
  const db: Db = {
    rowsRead: 0,
    rowsWritten: 0,
    async all<T>(sql: string, params: Value[] = []) {
      const { results, meta } = await run.all<T>(sql, params);
      db.rowsRead += meta.rows_read ?? 0;
      return results;
    },
    async batch(stmts) {
      if (!stmts.length) return 0;
      const metas = await run.batch(stmts);
      const written = metas.reduce((n, m) => n + (m.rows_written ?? 0), 0);
      db.rowsRead += metas.reduce((n, m) => n + (m.rows_read ?? 0), 0);
      db.rowsWritten += written;
      return written;
    },
    close,
  };
  return db;
}

/** `persistPath` defaults to the state wrangler keeps next to the config, which getPlatformProxy would otherwise look for in the current directory. */
export async function localDb(configPath: string, persistPath?: string): Promise<Db> {
  const { getPlatformProxy } = await import('wrangler');
  const persist = { path: persistPath ?? join(dirname(configPath), '.wrangler/state/v3') };
  const proxy = await getPlatformProxy<{ DB: D1Database }>({ configPath, persist, remoteBindings: false });
  const d1 = proxy.env.DB;
  return counting(
    {
      async all<T>(sql: string, params: Value[]) {
        const res = await d1.prepare(sql).bind(...params).all<T>();
        return { results: res.results, meta: res.meta };
      },
      async batch(stmts) {
        const res = await d1.batch(stmts.map((s) => d1.prepare(s.sql).bind(...s.params)));
        return res.map((r) => r.meta);
      },
    },
    () => proxy.dispose(),
  );
}

interface RestResult<T> {
  success: boolean;
  errors: { code: number; message: string }[];
  result: { success: boolean; results: T[]; meta: Meta }[] | null;
}

export function remoteDb(accountId: string, databaseId: string, token: string): Db {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;

  async function post<T>(body: unknown): Promise<NonNullable<RestResult<T>['result']>> {
    for (let attempt = 0; ; attempt++) {
      // A retried batch may have gone through the first time. Its inserts
      // then fail on a unique constraint and the run stops; the next run's
      // diff starts from what's there. Meetings have no unique key, so they
      // could be inserted twice, and the next run's diff replaces them.
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      } catch (err) {
        if (attempt >= 3) throw err;
        await sleep(5000 * 2 ** attempt);
        continue;
      }
      // The Cloudflare API allows 1,200 requests per 5 minutes. Past that it
      // answers 429 for the next 5 minutes.
      if (res.status === 429 && attempt < 3) {
        await sleep(Number(res.headers.get('retry-after')) * 1000 || 5 * 60_000);
        continue;
      }
      if (res.status >= 500 && attempt < 3) {
        await sleep(5000 * 2 ** attempt);
        continue;
      }
      const text = await res.text();
      let json: RestResult<T>;
      try {
        json = JSON.parse(text) as RestResult<T>;
      } catch {
        throw new Error(`D1 query failed (${res.status}): ${text.slice(0, 500)}`);
      }
      if (!json.success || !json.result) {
        throw new Error(`D1 query failed (${res.status}): ${json.errors.map((e) => `${e.code} ${e.message}`).join('; ')}`);
      }
      return json.result;
    }
  }

  return counting(
    {
      async all<T>(sql: string, params: Value[]) {
        const [r] = await post<T>({ sql, params });
        return r;
      },
      async batch(stmts) {
        const results = await post({ batch: stmts });
        return results.map((r) => r.meta);
      },
    },
    async () => {},
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Rows written to the database since 00:00 UTC, from D1's analytics. D1's
 * daily limit counts every write that day, including other runs'.
 */
export async function rowsWrittenToday(accountId: string, databaseId: string, token: string): Promise<number> {
  const today = new Date().toISOString().slice(0, 10);
  const query = `query ($account: string!, $database: string!, $date: Date!) {
    viewer { accounts(filter: { accountTag: $account }) {
      d1AnalyticsAdaptiveGroups(limit: 10, filter: { date_geq: $date, date_leq: $date, databaseId: $database }) {
        sum { rowsWritten }
      }
    } }
  }`;
  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables: { account: accountId, database: databaseId, date: today } }),
  });
  const text = await res.text();
  let json: { data?: { viewer: { accounts: { d1AnalyticsAdaptiveGroups: { sum: { rowsWritten: number } }[] }[] } }; errors?: { message: string }[] | null };
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`D1 analytics query failed (${res.status}): ${text.slice(0, 500)}`);
  }
  const account = json.data?.viewer.accounts[0];
  if (json.errors?.length || !account) {
    throw new Error(`D1 analytics query failed (${res.status}): ${json.errors?.map((e) => e.message).join('; ') ?? 'no account'}`);
  }
  return account.d1AnalyticsAdaptiveGroups.reduce((n, g) => n + g.sum.rowsWritten, 0);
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
