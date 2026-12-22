# Contributing to UMD.io

Thank you for taking time to contribute! UMD.io is run and built by a community
of volunteer developers, and it's people like you who help make it possible.

- Join our [Discord community](https://discord.gg/V4FF4jMJEc) for support and updates.
- Look through the [issues](https://github.com/umdio/umdio/issues). The ones
  labeled ["good first issue"](https://github.com/umdio/umdio/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
  are good places to start.
- Read the published [API docs](https://beta.umd.io).

To submit a change, fork the repo and open a pull request to `master`.

## How it works

| Part | Where | What it does |
|---|---|---|
| API | `worker/src` | Cloudflare Worker that answers api.umd.io, v0 and v1 |
| Database | `worker/schema.sql` | Turso, which is hosted SQLite |
| Scrapers | `worker/scrapers` | Node scripts that read Testudo and other sources and write to the database |
| API docs | `openapi.yaml` | Published at [beta.umd.io](https://beta.umd.io), and served at `/v1/spec.yaml` |
| API check | `parity` | Compares the API's responses before and after a change |
| Automation | `.github/workflows` | Runs the scrapers, tests and deploys |

Cloudflare, Turso and GitHub Actions all run on free plans.

## Running it locally

You need [Node](https://nodejs.org) 24, `sqlite3`, and the
[Turso CLI](https://docs.turso.tech/cli/installation) with `sqld`, its local
server. With Homebrew:

```sh
brew install node tursodatabase/tap/turso libsql/sqld/sqld
```

You don't need any accounts or keys. Create a database and fill it with the
scrapers:

```sh
cd worker
npm install
sqlite3 local.db < schema.sql

cd scrapers
npm install
export TURSO_DATABASE_URL=file:../local.db
npx tsx src/cli.ts map
npx tsx src/cli.ts bus
npx tsx src/cli.ts majors
npx tsx src/cli.ts courses     # the current and next semesters
```

Then, from `worker/`, serve the database in one terminal:

```sh
turso dev --db-file local.db --port 8080
```

and the API in another:

```sh
echo TURSO_DATABASE_URL=http://127.0.0.1:8080 > .dev.vars
npx wrangler dev
```

Try http://localhost:8787/v1/courses/CMSC131. The Worker reloads when you save a
file.

## Making changes

People's apps depend on this API, so existing responses keep the same keys and
value types. Adding a field or an endpoint is fine.

**API:** record the responses before your change, then compare them after it.
[`parity/README.md`](parity/README.md) has the commands. Run `npm run typecheck`
in `worker/`.

**Scrapers:** run `npm test` and `npm run typecheck` in `worker/scrapers/`. The
tests parse saved copies of Testudo pages, in `test/fixtures`.

**Docs:** edit `openapi.yaml`. The page at beta.umd.io is rebuilt from it after
a merge.

### Adding new data

Majors are the simplest example to copy.

1. Add a table to `worker/schema.sql`.
2. Write a scraper like `worker/scrapers/src/majors.ts`, and add it to `cli.ts`
   and `.github/workflows/scrape.yml`.
3. Add the routes in `worker/src`. The majors routes are in `misc.ts`.
4. Document them in `openapi.yaml`.
5. Add requests for them to `parity/cases.ts`.

A new table also has to be created in the production database before the merge,
by someone with access to it: `turso db shell umdio`.

## When a scraper breaks

Scrapers break when the site they read changes. Failed runs show up in the
[scrape workflow](https://github.com/umdio/umdio/actions/workflows/scrape.yml).
The API keeps serving the data it already has, so nothing is lost while you fix
it.

1. Read the log of the failed run. If a page didn't load, run the workflow again
   with "Run workflow".
2. Run the same scraper locally to reproduce it.
3. If the page's HTML changed, save the new page in `test/fixtures`, add a test
   for it, and fix the parser. Courses are in `src/courses/parse.ts`.
4. After the merge, run the workflow by hand and check the API.

The Worker starts the scrapes on its cron triggers, through the GitHub API, as
the umdio-scraper GitHub App. If no run has started for a night, look for errors
from the cron in the Worker's logs.

## Running the service

Merging to `master` deploys the API. To undo a bad deploy, revert the change, or
run `npx wrangler rollback` in `worker/`.

Maintainers need access to:

- **Cloudflare**, for the Worker, the umd.io DNS records, and the `umdio-archive`
  R2 bucket, which keeps copies of the scraped course data
- **Turso**, for the `umdio` database
- **This repository's settings**, for the secrets the workflows use
- **The umdio-scraper GitHub App**, in the umdio organization's settings. Its ID
  and private key are the repository secrets `UMDIO_SCRAPER_APP_ID` and
  `UMDIO_SCRAPER_APP_PRIVATE_KEY`, which the deploy copies to the Worker. To
  replace the key, generate a new one in the app's settings, convert it with
  `openssl pkcs8 -topk8 -nocrypt -in key.pem`, set the secret, and run the
  deploy workflow.

The Worker's logs are in the Cloudflare dashboard, or run `npx wrangler tail` in
`worker/`. [`worker/README.md`](worker/README.md) and
[`worker/scrapers/README.md`](worker/scrapers/README.md) have more detail on each
part.
