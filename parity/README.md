# API check

These scripts show how a change to the Worker affects the API's responses. They
send about 250 requests, listed in `cases.ts`, and compare the status, headers
and body of each response with a recording made earlier.

Start the API locally, as described in the
[contributing guide](../CONTRIBUTING.md#running-it-locally). From the root of the
repo, record its responses before your change:

```sh
node parity/run.ts record --base http://localhost:8787 --semester 202608 --out parity/snapshots/before
```

After your change, compare:

```sh
node parity/run.ts compare --base http://localhost:8787 --semester 202608 --snapshot parity/snapshots/before
```

Every difference is printed. If you meant to make it, that's fine.

Most cases ask for 202308. `--semester` replaces it with a semester that your
database has. `record` lists the cases whose status isn't the expected one. A few
are normal on a local database, which doesn't have the older semesters.

`--only <text>` runs only the cases whose name or path contains the text. Most
lists have no fixed order, so a difference only in order is printed but doesn't
fail the case; `--strict-order` makes it fail.

Both sides need the same data, so don't scrape between the two runs. You can also
record https://api.umd.io before a deploy and compare it after, without
`--semester`.

When you add an endpoint, add requests for it to `cases.ts`.
