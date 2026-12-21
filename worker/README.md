# api.umd.io Worker

The v0 and v1 API as a Cloudflare Worker backed by a Turso (libSQL) database. Until December 2026 it was a Ruby (Sinatra) app with Postgres, and this version keeps that app's routes, query parameters and response shapes. That's why some of the code reproduces Ruby behavior. The Ruby code is in the git history, before the commit that removed `app/`.

## Layout

- `src/index.ts` registers the routes in a fixed order, since the first route that matches wins.
- `src/app.ts` handles routing, before filters and response headers.
- `src/courses.ts`, `src/professors.ts`, `src/bus.ts` and `src/misc.ts` (map, majors, root) hold the route handlers.
- `src/sql.ts` turns filter, comparison and sort parameters into SQL.
- `src/db.ts` is the only code that talks to the database. Moving to another SQLite host means replacing it.
- `schema.sql` holds the schema. Comments there explain each index.
- `scripts/import-dump.ts` builds a SQLite file from a Postgres dump of the old server.

## Running locally

See the [contributing guide](../CONTRIBUTING.md#running-it-locally).

## Deploying

Merging a change to master deploys it, through `.github/workflows/deploy.yml`.

The scrapers can only load semesters Testudo still lists, so older ones exist only in the database and in the maintainers' backups. To set up the database and the Worker again from the final Postgres dump of the old server:

```sh
node scripts/import-dump.ts ~/path/to/umdio.dump umdio.db --create umdio
turso db show umdio --url | npx wrangler secret put TURSO_DATABASE_URL
turso db tokens create umdio --read-only | npx wrangler secret put TURSO_AUTH_TOKEN
npx wrangler deploy
```

The import needs `pg_restore`, reads the dump without changing it, and refuses to overwrite an existing file. `--create` runs `turso db create umdio --from-file umdio.db`. If a database already exists, create the new one under another name and point the two secrets at it. The API keeps answering from the old database until the secrets change.

The scrapers write to the same database with their own token.

## Database reads

Turso's free plan allows 500M rows read a month. Every row a query visits counts, including rows skipped by OFFSET and rows counted for `X-Total-Count`. Replaying 400 requests sampled from the December 2026 access log averaged 88 rows read per request, or about 2.1M a day at current traffic. Before adding a query, check its plan with `EXPLAIN QUERY PLAN`. SQLite has no table statistics here, and it sometimes picks the less selective index. `findSections` in `src/courses.ts` shows how to steer it.
