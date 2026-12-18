# Scrapers

Scrape Testudo's schedule of classes and the umdio-data building list into the
Worker's D1 database. `.github/workflows/scrape.yml` runs the courses scrape
nightly at 01:00 UTC, and either scraper by hand from the Actions tab.

```sh
npm install
npx tsx src/cli.ts courses            # current and next semesters, into local D1
npx tsx src/cli.ts courses 202701     # one semester; a year like 2026 means its four terms
npx tsx src/cli.ts map
npm test
```

Without `--remote` they write to the local D1 that `wrangler dev` in `worker/`
uses; apply the migrations there first with `npm run migrate:local` in
`worker/`. With `--remote` they use the D1 REST API and read
`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and `D1_DATABASE_ID`.

## How the courses scrape writes

Each run scrapes every course and section Testudo lists for a semester,
compares them with what D1 has, and writes only the differences: changed
courses and seat counts get updated, a section whose meetings or instructors
changed gets those replaced, and courses and sections Testudo no longer lists
get deleted. Testudo drops many sections from past terms, so scraping an old
semester deletes them. If any page of a semester fails to load, nothing is
written for that semester, so a Testudo outage can't delete one.

D1's free plan allows 100,000 rows written a day, counting every index entry,
and when they run out every query fails until midnight UTC, including the
API's. A quiet night writes a few thousand rows. The first scrape of a new
semester writes about 100,000, so writing stops once 90,000 rows have been
written that UTC day (`--max-rows-written`), and the next night's run finishes
the rest. With `--remote` the count includes earlier runs that day, read from
D1's analytics, so the API token also needs Account Analytics Read. Seat counts
are written first and deletes last.

## Bus and majors

These had scrapers in the Ruby app, and they aren't ported. Umo, the bus feed,
no longer serves UMD, and the admissions page the majors scraper read is gone.
Their tables keep the data loaded from the Postgres dump.
