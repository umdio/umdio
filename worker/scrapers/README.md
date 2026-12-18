# Scrapers

Scrape Testudo's schedule of classes and the umdio-data building list into the
Worker's database. `.github/workflows/scrape.yml` runs the courses scrape
nightly at 01:00 UTC, and either scraper by hand from the Actions tab.

```sh
npm install
export TURSO_DATABASE_URL=file:local.db   # or turso dev's http://127.0.0.1:8080
sqlite3 local.db < ../migrations/0001_init.sql
npx tsx src/cli.ts courses            # current and next semesters
npx tsx src/cli.ts courses 202701     # one semester; a year like 2026 means its four terms
npx tsx src/cli.ts map
npm test
```

Against Turso, `TURSO_DATABASE_URL` is the `libsql://` URL and
`TURSO_AUTH_TOKEN` a token for it.

## How the courses scrape writes

Each run scrapes every course and section Testudo lists for a semester,
compares them with what the database has, and writes only the differences:
changed courses and seat counts get updated, a section whose meetings or
instructors changed gets those replaced, and courses and sections Testudo no
longer lists get deleted. Testudo drops many sections from past terms, so
scraping an old semester deletes them. If any page of a semester fails to
load, nothing is written for that semester, so a Testudo outage can't delete
one.

A quiet night writes nothing, and the first scrape of a new semester writes
about 40,000 rows.

## Bus and majors

These had scrapers in the Ruby app, and they aren't ported yet. Umo, the bus
feed, no longer serves UMD, and the admissions page the majors scraper read is
gone. Their tables keep the data loaded from the Postgres dump.
