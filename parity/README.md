# Parity tests

These check that the Cloudflare Worker answers like the droplet at api.umd.io.
Each case in `cases.ts` is one request. `run.ts record` sends every case to one
server and saves the responses. `run.ts compare` sends them to another server
and compares status, headers and body with the saved responses.

```sh
node parity/run.ts record  --base https://api.umd.io   --out parity/snapshots/live
node parity/run.ts compare --base http://localhost:8787 --snapshot parity/snapshots/live
```

`--only <text>` runs the cases whose name or path contains the text. Node 24
runs the TypeScript directly, and there are no dependencies to install.

## Which server to record from

The droplet has 1 GB of RAM, and slow queries have taken it down before.
Requests go one at a time, with a one-second pause between requests to
api.umd.io, and recording stops if it starts returning 502s. Record from it once
per comparison round, not once per Worker change.

For day-to-day work, record from the local copy of the droplet in `droplet/`:
Postgres 11 loaded from a dump, the Sinatra app with the gem versions and the
uncommitted `check_semester` edit that run on the droplet, and nginx adding the
same CORS headers. It answers like the droplet, except for data that has changed
since the dump.

```sh
parity/droplet/load-dump.sh ~/dev/projects/archive/umdio-backups/umdio-20261217.dump
node parity/run.ts record --base http://localhost:55430 --out parity/snapshots/local
```

The comparison only means something when both sides have the same data. The
nightly scrape changes the current and next semesters on the droplet, so a
comparison with the live droplet needs a snapshot recorded right after the dump
the Worker was loaded from. Most cases use semester 202308, which the scrape no
longer touches. The cases copied from real traffic use current semesters.

## How responses are compared

- Status must be equal.
- Every header the droplet sends must come back with the same value, apart from
  per-hop headers such as Date, Server and Content-Length. The Worker must not
  add pagination, CORS, caching or content-type headers the droplet doesn't
  send. In `Link`, `X-Next-Page` and `X-Prev-Page` each side's own origin is
  replaced with a placeholder, since the droplet builds those URLs from the
  Host header.
- JSON bodies are compared as JSON. If the JSON is equal but the bytes differ,
  that is reported as a `bytes` difference.
- Most lists in a response come from queries without ORDER BY, and Postgres
  can return their rows in a different order on the next request, so a difference
  only in the order of a list is reported but doesn't fail the case. The
  exception is the top level of the routes that sort: `/courses`,
  `/courses/sections`, `/courses/semesters`, `/courses/departments`,
  `/courses/list` and `/professors`. `--strict-order` fails on every order
  difference.
- For a 500 only the status and headers are compared. The body is a Sinatra
  debug page with a Ruby backtrace.
- The live bus routes (`arrivals`, `locations`) pass the Umo feed through, and
  it changes between requests. For those, both bodies must be JSON objects with
  the same top-level keys.

## Requests with no droplet answer

Two kinds of request never succeed on the droplet. Each one loads a whole
table into Ruby, and nginx returns a 502. The access logs show them failing
this way. There is nothing to record for them, and they shouldn't be sent to
the droplet:

- `/v0/courses/sections` with any query: every request loads all meetings.
- `/v1/professors?name=...` without `course_id` or `semester`: loads all
  sections.
