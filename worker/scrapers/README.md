# Scrapers

Scrape Testudo's schedule of classes, the umdio-data building list, the
Shuttle-UM GTFS feed and the admissions site's majors into the Worker's
database. They run in `.github/workflows/scrape.yml`, which the Worker's cron
triggers start: courses nightly at 01:17 UTC, bus and majors on Mondays at 02:17
UTC. Any scraper can also be run by hand from the Actions tab.

```sh
npm install
export TURSO_DATABASE_URL=file:local.db   # or turso dev's http://127.0.0.1:8080
sqlite3 local.db < ../schema.sql
npx tsx src/cli.ts courses            # current and next semesters
npx tsx src/cli.ts courses 202701     # one semester; a year like 2026 means its four terms
npx tsx src/cli.ts map
npx tsx src/cli.ts bus
npx tsx src/cli.ts majors
npm test
```

Against Turso, `TURSO_DATABASE_URL` is the `libsql://` URL and
`TURSO_AUTH_TOKEN` a token with write access; the Worker's token is
read-only.

## How the courses scrape writes

Each run scrapes every course and section Testudo lists for a semester,
compares them with what the database has, and writes only the differences:
changed courses and seat counts get updated, and a section whose meetings or
instructors changed gets those replaced. Courses and sections Testudo no
longer lists are kept, as the Ruby scraper kept them: Testudo drops many from
a term once it's under way or over, and the API serves past terms. If any page
of a semester fails to load, nothing is written for that semester.

A quiet night writes nothing, and the first scrape of a new semester writes
about 40,000 rows.

## Bus

Umo, which the Ruby scrapers read, stopped carrying Shuttle-UM in 2022. The
routes, stops and schedules now come from the shuttle's GTFS feed listed in
Transitland (`GTFS_URL` in `src/bus.ts`). Route ids are the same as before;
stop ids are the feed's numbers. Schedules hold the services running in the
coming seven days, which is why the scrape runs weekly. There's no public
source for live arrivals and bus locations, so those endpoints aren't fed by
this.

## Majors

The list moved to admissions.umd.edu, whose page fetches it from a GraphQL
endpoint with a token embedded in the page's script; the scraper reads the
token each run. The site lists each major once, where the old page listed
specializations as separate majors.

Bus, majors and map replace a table only when its rows changed.
