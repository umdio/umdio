# Parity tests

These tests check that the Cloudflare Worker keeps the API contract of the
droplet at api.umd.io. The contract is the status, the headers, and the keys
and value types of each JSON body. The values must match too, except where the
Worker fixes a droplet bug on purpose. `differences.ts` lists each of those
fixes and the headers and JSON paths whose values it changes.

Each case in `cases.ts` is one request. `run.ts record` sends every case to one
server and saves the responses. `run.ts compare` sends the same cases to
another server and compares them with the saved responses.

```sh
node parity/run.ts record  --base https://api.umd.io   --out parity/snapshots/live
node parity/run.ts compare --base http://localhost:8787 --snapshot parity/snapshots/live
```

`--only <text>` runs only the cases whose name or path contains the text. Node 24
runs the TypeScript directly, so there is nothing to install.

## The droplet and the local copy

The droplet has 1 GB of RAM, and slow queries have taken it down before.
`run.ts` sends requests one at a time and pauses for a second between requests
to api.umd.io. If the droplet returns a 502, 503 or 504, `run.ts` waits 30
seconds and retries once, then stops recording. Record from the droplet only
when you need a fresh recording, not after every Worker change.

`droplet/` holds a local copy of the droplet as a docker compose project:
Postgres 11 loaded from a dump, the Sinatra app with the droplet's gem versions
and its uncommitted `check_semester` edit, and nginx sending the same CORS
headers. It answers like the droplet, except for data that changed after the
dump. Record from it during day-to-day work:

```sh
parity/droplet/load-dump.sh ~/dev/projects/archive/umdio-backups/umdio-20261217.dump
node parity/run.ts record --base http://localhost:55430 --out parity/snapshots/local
```

A comparison only means something when both servers have the same data. The
nightly scrape rewrites the current and next semesters on the droplet, so to
compare with the live droplet, record it right after taking the dump the Worker
is loaded from. Most cases use semester 202308, which the scrape no longer
touches. The cases copied from the access logs use the current semesters, as
the clients do.

## How responses are compared

- The status must be equal.
- Every header the droplet sends must come back with the same value, except
  per-hop headers such as Date, Server and Content-Length. The Worker must not
  send content-type, caching, pagination or CORS headers that the droplet
  doesn't send. The droplet builds the URLs in `Link`, `X-Next-Page` and
  `X-Prev-Page` from the Host header, so each server's own origin is replaced
  with a placeholder before comparing. A header with an empty value counts as
  missing: the droplet sends `Link: ` on a single page of results, and Workers
  drop headers with empty values.
- JSON bodies are compared as parsed JSON. If the JSON is equal but the bytes
  differ, the case fails with a `bytes` difference.
- Where an entry in `differences.ts` matches the case's method and path, and
  the droplet's status if the entry lists statuses, it changes what the Worker
  is expected to return. An entry can give the Worker's status, header values and body exactly, or set a header to null so
  that the Worker must not send it. It can list headers whose values aren't
  compared, and JSON paths where only the keys and value types are compared. A
  null matches any type there, and an empty list matches any list. It can also
  have the pagination URLs compared after decoding. `compare` prints the IDs
  of the entries that hid a difference. `run.ts` stops if an entry with a path
  matches no case. Entries without a path describe fixes that no case reaches.
- `--no-differences` turns `differences.ts` off. Use it when both sides are the
  droplet, such as the local copy compared with a recording from api.umd.io.
- Most lists in a response come from queries without ORDER BY, and Postgres can
  return their rows in a different order on the next request. A difference only
  in the order of such a list is printed but doesn't fail the case. The top
  level of the routes that sort their results must match in order:
  `/courses`, `/courses/sections`, `/courses/semesters`,
  `/courses/departments`, `/courses/list` and `/professors`. `--strict-order`
  fails every order difference.
- For a 500, only the status and headers are compared. The droplet's body is a
  Sinatra debug page with a Ruby backtrace. The body isn't compared either when
  `differences.ts` changes the status without giving a body.
- The live bus routes (`arrivals`, `locations`) pass the Umo feed through, and
  the feed changes between requests. For those routes, both bodies must be JSON
  objects with the same top-level keys.

## Requests the droplet can't answer

Two kinds of request make the app load a whole table into Ruby, and nginx
returns a 502 before the app finishes. The access logs show them failing this
way. The Worker answers them, and the local copy has the memory to answer them
too, so their cases are marked `localOnly` and recorded from the local copy.
`run.ts` never sends them to api.umd.io, and `compare` skips them when the
snapshot doesn't have them.

- `/v0/courses/sections`, unless the query is malformed and gets a 400 first.
  Every other request loads all meetings.
- `/v1/professors?name=...` without `course_id` or `semester`. It loads all
  sections.
