# [UMD.io](https://umd.io/) &middot; [![license MIT](https://img.shields.io/github/license/mashape/apistatus.svg)](./LICENSE) [![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md) [![scrape](https://github.com/umdio/umdio/actions/workflows/scrape.yml/badge.svg)](https://github.com/umdio/umdio/actions/workflows/scrape.yml)

[UMD.io](https://umd.io) is an open API for the [University of Maryland](https://umd.edu). The main purpose is to
give developers easy access to data to build great applications. In turn,
developers can improve the University of Maryland with the things they build.

## Features

Easy API access to

- Course and section data since fall 2017, updated nightly
- Shuttle-UM bus routes, stops and schedules
- Campus building names and locations
- Which professors teach which courses
- Basic info about all majors

## Getting Started

To use the api, please refer to [our documentation](https://beta.umd.io).

## Development

The API is a TypeScript [Cloudflare Worker](https://developers.cloudflare.com/workers/)
backed by a [Turso](https://turso.tech) (SQLite) database. GitHub Actions runs
the scrapers that fill the database, and deploys the Worker when a change is
merged to `master`.

The [contributing guide](/CONTRIBUTING.md) covers running it locally, making
changes, and what to do when a scraper breaks.

## Credits

See [contributors](https://github.com/umdio/umdio/graphs/contributors)

## License

We use the [MIT License](./LICENSE).
