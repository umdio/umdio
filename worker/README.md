# api.umd.io Worker

The v0 and v1 API as a Cloudflare Worker backed by a Turso (libSQL) database, replacing the Sinatra app in the rest of this repo. The routes, query parameters and response shapes are the same as before. Where the Ruby app had bugs, the Worker fixes them; `parity/differences.ts` at the repo root lists each of those changes.

## Layout

- `src/index.ts` registers the routes in the order the Sinatra app did, since the first route that matches wins.
- `src/app.ts` handles routing, before filters and response headers.
- `src/courses.ts`, `src/professors.ts`, `src/bus.ts` and `src/misc.ts` (map, majors, root) hold the route handlers.
- `src/sql.ts` turns filter, comparison and sort parameters into SQL.
- `src/db.ts` is the only code that talks to the database. Moving to another SQLite host means replacing it.
- `schema.sql` holds the schema. Comments there explain each index.
- `scripts/import-dump.ts` builds a SQLite file from a Postgres dump of the old droplet.

## Running locally

```sh
npm install
node scripts/import-dump.ts ~/path/to/umdio.dump umdio.db
turso dev --db-file umdio.db --port 8080
echo TURSO_DATABASE_URL=http://127.0.0.1:8080 > .dev.vars
npx wrangler dev
```

The import needs `pg_restore`, reads the dump without changing it, and refuses to overwrite an existing file. It takes a few seconds.

## Deploying

Merging a change to master deploys it, through `.github/workflows/deploy.yml`. To set up the database and the Worker from scratch:

```sh
node scripts/import-dump.ts ~/path/to/umdio.dump umdio.db --create umdio
turso db show umdio --url | npx wrangler secret put TURSO_DATABASE_URL
turso db tokens create umdio --read-only | npx wrangler secret put TURSO_AUTH_TOKEN
npx wrangler deploy
```

`--create` runs `turso db create umdio --from-file umdio.db`. To replace the data from a newer dump, create a database under a new name the same way, point the two secrets at it, then destroy the old one. The API keeps answering from the old database until the secrets change.

The scrapers write to the same database with their own token.

## Database reads

Turso's free plan allows 500M rows read a month. Every row a query visits counts, including rows skipped by OFFSET and rows counted for `X-Total-Count`. Replaying 400 requests sampled from the December 2026 access log averaged 88 rows read per request, or about 2.1M a day at current traffic. Before adding a query, check its plan with `EXPLAIN QUERY PLAN`. SQLite has no table statistics here, and it sometimes picks the less selective index. `findSections` in `src/courses.ts` shows how to steer it.
