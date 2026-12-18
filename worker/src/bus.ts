// bus_controller.rb. The live routes (arrivals, locations) pass the Umo feed
// through as the Ruby did.

import { App, badUrlError, Ctx, Halt, json, notFoundError, ServerError } from './app.ts';
import { JsonValue, RawJson, RubyFloat, rubyFloatToS } from './json.ts';
import { rubySplit } from './ruby.ts';
import { all } from './sql.ts';

const API_ROOT = 'https://retro.umoiq.com/service/publicJSONFeed?a=umd';

interface RouteRow {
  route_id: string | null;
  title: string | null;
  lat_max: number | null;
  lat_min: number | null;
  long_max: number | null;
  long_min: number | null;
  stops: string | null;
  directions: string | null;
  paths: string | null;
}

interface StopRow {
  stop_id: string | null;
  title: string | null;
  long: number | null;
  lat: number | null;
}

function floatToS(n: number | null): string {
  return n === null ? '' : rubyFloatToS(n);
}

// String#to_f
function rubyToF(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return 0;
  const m = /^[\t\n\v\f\r ]*([+-]?(?:\d+(?:_\d+)*)?(?:\.\d+(?:_\d+)*)?(?:[eE][+-]?\d+)?)/.exec(v);
  const n = m ? Number(m[1].replaceAll('_', '')) : NaN;
  return Number.isNaN(n) ? 0 : n;
}

// Route#to_v1 turns each path point's "lon" string into a "long" float and
// "lat" into a float. These floats come from strings, not from Postgres, so
// they aren't rounded to 15 digits.
function routePathsV1(paths: string | null): JsonValue {
  if (paths === null) throw new ServerError("NoMethodError: undefined method `map' for nil:NilClass");
  const float = (v: unknown) => new RawJson(rubyFloatToS(rubyToF(v), false));
  const parsed = JSON.parse(paths) as Record<string, unknown>[][];
  return parsed.map((path) =>
    path.map((pp) => {
      // pp['long'] = ...; pp.delete 'lon'; pp['lat'] = ...: existing keys keep
      // their place and new ones go at the end.
      const out: { [k: string]: JsonValue } = {};
      for (const [k, v] of Object.entries(pp)) {
        if (k === 'lon') continue;
        out[k] = k === 'long' ? float(pp.lon) : k === 'lat' ? float(v) : new RawJson(JSON.stringify(v));
      }
      if (!('long' in out)) out.long = float(pp.lon);
      if (!('lat' in out)) out.lat = float(undefined);
      return out;
    }),
  );
}

async function routeIds(c: Ctx): Promise<Set<string | null>> {
  const rows = await all<{ route_id: string | null }>(c, null, 'SELECT route_id FROM routes', []);
  return new Set(rows.map((r) => r.route_id));
}

async function stopIds(c: Ctx): Promise<Set<string | null>> {
  const rows = await all<{ stop_id: string | null }>(c, null, 'SELECT stop_id FROM stops', []);
  return new Set(rows.map((r) => r.stop_id));
}

async function findRoutes(c: Ctx, ids: string[]): Promise<RouteRow[]> {
  return all<RouteRow>(
    c, null,
    'SELECT route_id, title, lat_max, lat_min, long_max, long_min, stops, directions, paths FROM routes ' +
      'WHERE route_id IN (SELECT value FROM json_each(?)) ORDER BY rowid',
    [JSON.stringify(ids)],
  );
}

async function allStops(c: Ctx, stopId?: string): Promise<StopRow[]> {
  if (stopId === undefined) return all<StopRow>(c, null, 'SELECT stop_id, title, long, lat FROM stops ORDER BY rowid', []);
  return all<StopRow>(c, null, 'SELECT stop_id, title, long, lat FROM stops WHERE stop_id = ? ORDER BY rowid', [stopId]);
}

async function schedules(c: Ctx, route: string): Promise<JsonValue[]> {
  const rows = await all<{ route: string | null; days: string | null; direction: string | null; stops: string | null; trips: string | null }>(
    c, null, 'SELECT route, days, direction, stops, trips FROM schedules WHERE route = ? ORDER BY rowid', [route],
  );
  return rows.map((s) => ({
    route: s.route,
    days: s.days,
    direction: s.direction,
    stops: new RawJson(s.stops),
    trips: new RawJson(s.trips),
  }));
}

// wrapRequest
async function umo(url: string): Promise<string> {
  const res = await fetch(`${url}&t=0`);
  return res.text();
}

function register(app: App, prefix: '/v1/bus' | '/v0/bus'): void {
  const v1 = prefix === '/v1/bus';
  const version = v1 ? 'v1' : 'v0';
  const badRoute = `umd.io doesn't know the bus route in your url. Full list at https://api.umd.io/${version}/bus/routes`;
  const badStop = `umd.io doesn't know the stop in your url. Full list at https://api.umd.io/${version}/bus/routes`;
  const docs = v1 ? 'https://beta.umd.io/#tags/bus' : 'https://docs.umd.io/bus';

  const checkRoute = async (c: Ctx, id: string) => {
    if (!(await routeIds(c)).has(id)) throw new Halt(400, badUrlError(badRoute, docs));
  };
  const checkStop = async (c: Ctx, id: string) => {
    if (!(await stopIds(c)).has(id)) throw new Halt(400, badUrlError(badStop, docs));
  };

  app.get(prefix, async () =>
    json(
      v1
        ? { message: 'This is the bus endpoint.', docs: 'https://beta.umd.io/#tags/bus/' }
        : { message: 'This is the bus endpoint.', status: 'working (we think!)', docs: 'https://docs.umd.io/bus/' },
    ),
  );

  app.get(`${prefix}/routes`, async (c) => {
    const rows = await all<{ route_id: string | null; title: string | null }>(
      c, null, 'SELECT route_id, title FROM routes ORDER BY rowid', [],
    );
    return json(rows.map((r) => ({ route_id: r.route_id, title: r.title })));
  });

  app.get(`${prefix}/routes/:route_id`, async (c) => {
    const ids = rubySplit(c.route.route_id.toLowerCase(), ',');
    const known = await routeIds(c);
    for (const id of ids) if (!known.has(id)) throw new Halt(400, badUrlError(badRoute, docs));
    const rows = await findRoutes(c, ids);
    if (v1) {
      if (rows.length === 0) throw new Halt(404, notFoundError('No routes found.', 'https://beta.umd.io/#tags/bus/'));
      return json(
        rows.map((r) => ({
          route_id: r.route_id,
          title: r.title,
          lat_max: new RubyFloat(r.lat_max),
          lat_min: new RubyFloat(r.lat_min),
          long_max: new RubyFloat(r.long_max),
          long_min: new RubyFloat(r.long_min),
          stops: new RawJson(r.stops),
          directions: new RawJson(r.directions),
          paths: routePathsV1(r.paths),
        })),
      );
    }
    const routes = rows.map((r) => ({
      route_id: r.route_id,
      title: r.title,
      lat_max: floatToS(r.lat_max),
      lat_min: floatToS(r.lat_min),
      lon_max: floatToS(r.long_max),
      lon_min: floatToS(r.long_min),
      stops: new RawJson(r.stops),
      directions: new RawJson(r.directions),
      paths: new RawJson(r.paths),
    }));
    return json(ids.length === 1 ? routes[0] ?? {} : routes);
  });

  app.get(`${prefix}/routes/:route_id/schedules`, async (c) => {
    if (!v1) c.cacheControl = 'public, must-revalidate, max-age=3600';
    const id = c.route.route_id;
    await checkRoute(c, id);
    const res = await schedules(c, id);
    if (v1 && res.length === 0) throw new Halt(404, notFoundError('No routes found.', 'https://beta.umd.io/#tags/bus/'));
    return json(res);
  });

  app.get(`${prefix}/routes/:route_id/arrivals/:stop_id`, async (c) => {
    c.cacheControl = 'public, must-revalidate, max-age=60';
    const { route_id, stop_id } = c.route;
    await checkRoute(c, route_id);
    await checkStop(c, stop_id);
    return umo(`${API_ROOT}&command=predictions&r=${route_id}&s=${stop_id}`);
  });

  app.get(`${prefix}/routes/:route_id/locations`, async (c) => {
    c.cacheControl = 'public, must-revalidate, no-cache, max-age=60';
    const id = c.route.route_id;
    await checkRoute(c, id);
    return umo(`${API_ROOT}&command=vehicleLocations&r=${id}`);
  });

  app.get(`${prefix}/locations`, async (c) => {
    c.cacheControl = 'public, must-revalidate, max-age=60';
    return umo(`${API_ROOT}&command=vehicleLocations`);
  });

  app.get(`${prefix}/stops`, async (c) =>
    json((await allStops(c)).map((s) => ({ stop_id: s.stop_id, title: s.title }))),
  );

  app.get(`${prefix}/stops/:stop_id`, async (c) => {
    const id = c.route.stop_id;
    await checkStop(c, id);
    const rows = await allStops(c, id);
    return json(
      rows.map((s): JsonValue =>
        v1
          ? { stop_id: s.stop_id, title: s.title, lat: new RubyFloat(s.lat), long: new RubyFloat(s.long) }
          : { stop_id: s.stop_id, title: s.title, lat: floatToS(s.lat), lon: floatToS(s.long) },
      ),
    );
  });
}

export function registerBus(app: App): void {
  register(app, '/v1/bus');
  register(app, '/v0/bus');
}
