# api.umd.io Worker

The v0 and v1 API as a Cloudflare Worker backed by D1, replacing the Sinatra app in the rest of this repo. The routes, query parameters and response shapes are the same as before. Where the Ruby app had bugs, the Worker fixes them; `parity/differences.ts` lists each of those changes.

## Layout

- `src/index.ts` registers the routes in the order the Sinatra app did, since the first route that matches wins.
- `src/app.ts` handles routing, before filters and response headers.
- `src/courses.ts`, `src/professors.ts`, `src/bus.ts` and `src/misc.ts` (map, majors, root) hold the route handlers.
- `src/sql.ts` turns filter, comparison and sort parameters into SQL.
- `src/db.ts` is the only code that talks to D1. Moving to another SQLite host means replacing it.
- `migrations/` holds the schema. Comments there explain each index.
- `scripts/import-dump.ts` loads a Postgres dump from the old droplet into D1.

## Running locally

```sh
npm install
npx wrangler d1 migrations apply umdio --local
node scripts/import-dump.ts ~/path/to/umdio.dump --local
npx wrangler dev
```

The import needs `pg_restore`. It reads the dump without changing it, writes the SQL to `.wrangler/import/import.sql`, and loads it with `wrangler d1 execute`. `--sql-only` writes the file without loading it.

## Deploying

Create the database with `npx wrangler d1 create umdio` and put its id in `wrangler.toml`. Then:

```sh
npx wrangler d1 migrations apply umdio --remote
node scripts/import-dump.ts ~/path/to/umdio.dump --remote
npx wrangler deploy
```

The import writes about 2.4M rows, counting index entries. D1's free plan allows 100,000 written rows a day, so the full import only fits on the paid plan.

## Database reads

On D1's free plan every row a query visits counts toward 5M reads a day, including rows skipped by OFFSET and rows counted for `X-Total-Count`. Replaying 400 requests sampled from the December 2026 access log averaged 88 rows read per request, or about 2.1M a day at current traffic. Before adding a query, check its plan with `EXPLAIN QUERY PLAN` and its `meta.rows_read`. SQLite has no table statistics here, and it sometimes picks the less selective index. `findSections` in `src/courses.ts` shows how to steer it.
