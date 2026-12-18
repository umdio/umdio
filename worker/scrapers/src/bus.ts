// Shuttle-UM routes, stops and schedules from its GTFS feed. The Ruby
// scrapers read these from NextBus/Umo, which stopped carrying Shuttle-UM
// when it moved to the Transit app in 2022. The rows keep the shape the Umo
// data had, so the API's responses keep their keys and types:
//
// - route_id is the GTFS route_id, lowercased without spaces ("104").
// - stop_id is the GTFS stop_id ("1001").
// - A route's directions are GTFS direction_ids ("0", "1"), each with the
//   stops of its most common trip pattern, titled with its last stop.
// - schedules hold the services running in the coming seven days, one row per
//   route, service and direction. days lists the weekdays the service runs
//   that week ("mtw", "sat"); schedule_class is the GTFS service_id. Each
//   trip lists its timed stops, with arrival_time_secs in milliseconds as a
//   string, as Umo gave it.

import type { Db, Stmt, Value } from './db.ts';
import { readGtfs, type Table } from './gtfs.ts';
import { fetchBytes } from './http.ts';
import { jsonbText } from './json.ts';
import { planReplace } from './tables.ts';

// Listed in Transitland's feed registry as Shuttle-UM's current static feed.
export const GTFS_URL = 'https://feed.actionfigure.ai/university-of-maryland-shuttle-um.zip';

const DAY_CODES = ['m', 't', 'w', 'th', 'f', 'sat', 'sun'];
const CALENDAR_DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

export const routeKey = (id: string) => id.toLowerCase().replace(/\s+/g, '');

function seconds(time: string): number {
  const [h, m, s] = time.split(':').map(Number);
  return h * 3600 + m * 60 + (s || 0);
}

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  return out;
}

function mostCommon<T>(items: T[], key: (t: T) => string): T {
  const counts = new Map<string, { item: T; n: number }>();
  for (const it of items) {
    const k = key(it);
    const c = counts.get(k);
    if (c) c.n++;
    else counts.set(k, { item: it, n: 1 });
  }
  return [...counts.values()].reduce((a, b) => (b.n > a.n ? b : a)).item;
}

/** YYYYMMDD dates of the seven days starting `today` in America/New_York, with their weekday index (0 = Monday). */
function week(today: Date): { date: string; weekday: number }[] {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(today)
    .split('-')
    .map(Number);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(Date.UTC(ymd[0], ymd[1] - 1, ymd[2] + i));
    return { date: d.toISOString().slice(0, 10).replaceAll('-', ''), weekday: (d.getUTCDay() + 6) % 7 };
  });
}

/** Weekdays each service runs on in the coming week. */
function servicesThisWeek(feed: Record<string, Table>, today: Date): Map<string, Set<number>> {
  const exceptions = groupBy(feed.calendar_dates ?? [], (r) => r.date);
  const out = new Map<string, Set<number>>();
  for (const { date, weekday } of week(today)) {
    const running = new Set(
      (feed.calendar ?? [])
        .filter((c) => c[CALENDAR_DAYS[weekday]] === '1' && c.start_date <= date && date <= c.end_date)
        .map((c) => c.service_id),
    );
    for (const e of exceptions.get(date) ?? []) {
      if (e.exception_type === '1') running.add(e.service_id);
      if (e.exception_type === '2') running.delete(e.service_id);
    }
    for (const s of running) {
      if (!out.has(s)) out.set(s, new Set());
      out.get(s)!.add(weekday);
    }
  }
  return out;
}

export interface BusRows {
  routes: Record<string, Value>[];
  stops: Record<string, Value>[];
  schedules: Record<string, Value>[];
}

export function busRows(feed: Record<string, Table>, today = new Date()): BusRows {
  const stopsById = new Map(feed.stops.map((s) => [s.stop_id, s]));
  const stopTimes = groupBy(feed.stop_times, (st) => st.trip_id);
  for (const list of stopTimes.values()) list.sort((a, b) => Number(a.stop_sequence) - Number(b.stop_sequence));
  const shapes = groupBy(feed.shapes ?? [], (p) => p.shape_id);
  for (const list of shapes.values()) list.sort((a, b) => Number(a.shape_pt_sequence) - Number(b.shape_pt_sequence));
  const tripsByRoute = groupBy(
    feed.trips.filter((t) => stopTimes.has(t.trip_id)),
    (t) => t.route_id,
  );
  const timed = (tripId: string) => {
    const all = stopTimes.get(tripId)!;
    const points = all.filter((st) => st.timepoint === '1');
    return points.length ? points : all;
  };

  // Numbered routes first, in number order, as Umo listed them.
  const gtfsRoutes = feed.routes
    .filter((r) => tripsByRoute.has(r.route_id))
    .sort((a, b) => {
      const na = Number(a.route_id);
      const nb = Number(b.route_id);
      if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
      if (!Number.isNaN(na)) return -1;
      if (!Number.isNaN(nb)) return 1;
      return a.route_id < b.route_id ? -1 : a.route_id > b.route_id ? 1 : 0;
    });

  const usedStops = new Set<string>();
  const routes = gtfsRoutes.map((r) => {
    const trips = tripsByRoute.get(r.route_id)!;
    const directions = [...groupBy(trips, (t) => t.direction_id || '0')]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([direction, list]) => {
        const pattern = mostCommon(list, (t) => stopTimes.get(t.trip_id)!.map((st) => st.stop_id).join(' '));
        const stops = stopTimes.get(pattern.trip_id)!.map((st) => st.stop_id);
        return { direction_id: direction, title: stopsById.get(stops.at(-1)!)?.stop_name ?? '', stops };
      });
    const stops = [...new Set(directions.flatMap((d) => d.stops))];
    for (const s of stops) usedStops.add(s);
    const paths = [...new Set(trips.map((t) => t.shape_id).filter((s) => shapes.has(s)))].map((id) =>
      shapes.get(id)!.map((p) => ({ lat: p.shape_pt_lat, lon: p.shape_pt_lon })),
    );
    const points = [
      ...paths.flat().map((p) => [Number(p.lat), Number(p.lon)]),
      ...stops.map((s) => [Number(stopsById.get(s)?.stop_lat), Number(stopsById.get(s)?.stop_lon)]),
    ].filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon));
    return {
      route_id: routeKey(r.route_id),
      title: [r.route_short_name, r.route_long_name].filter(Boolean).join(' '),
      lat_max: Math.max(...points.map((p) => p[0])),
      lat_min: Math.min(...points.map((p) => p[0])),
      long_max: Math.max(...points.map((p) => p[1])),
      long_min: Math.min(...points.map((p) => p[1])),
      stops: jsonbText(stops),
      directions: jsonbText(directions),
      paths: jsonbText(paths),
    };
  });

  const stops = feed.stops
    .filter((s) => usedStops.has(s.stop_id))
    .map((s) => ({ stop_id: s.stop_id, title: s.stop_name, long: Number(s.stop_lon), lat: Number(s.stop_lat) }));

  const services = [...servicesThisWeek(feed, today)].sort(
    ([a, da], [b, db]) => Math.min(...da) - Math.min(...db) || (a < b ? -1 : a > b ? 1 : 0),
  );
  const schedules: Record<string, Value>[] = [];
  for (const r of gtfsRoutes) {
    for (const [serviceId, weekdays] of services) {
      const trips = tripsByRoute.get(r.route_id)!.filter((t) => t.service_id === serviceId);
      for (const [direction, list] of [...groupBy(trips, (t) => t.direction_id || '0')].sort(([a], [b]) => (a < b ? -1 : 1))) {
        list.sort((a, b) => seconds(stopTimes.get(a.trip_id)![0].arrival_time) - seconds(stopTimes.get(b.trip_id)![0].arrival_time));
        const longest = list.reduce((a, b) => (timed(b.trip_id).length > timed(a.trip_id).length ? b : a));
        const header = [...new Set([longest, ...list].flatMap((t) => timed(t.trip_id).map((st) => st.stop_id)))];
        schedules.push({
          route: routeKey(r.route_id),
          days: [...weekdays].sort().map((d) => DAY_CODES[d]).join(''),
          direction,
          schedule_class: serviceId,
          stops: jsonbText(header.map((id) => ({ stop_id: id, name: stopsById.get(id)?.stop_name ?? '' }))),
          trips: jsonbText(
            list.map((t) =>
              timed(t.trip_id).map((st) => ({
                stop_id: st.stop_id,
                arrival_time: st.arrival_time,
                arrival_time_secs: String(seconds(st.arrival_time) * 1000),
              })),
            ),
          ),
        });
      }
    }
  }
  return { routes, stops, schedules };
}

export async function planBus(db: Db, url = GTFS_URL): Promise<Stmt[]> {
  const feed = readGtfs(await fetchBytes(url));
  for (const f of ['routes', 'stops', 'trips', 'stop_times']) {
    if (!feed[f]?.length) throw new Error(`${url} has no ${f}.txt rows`);
  }
  const rows = busRows(feed);
  return [
    ...(await planReplace(db, 'routes', rows.routes, { pid: true })),
    ...(await planReplace(db, 'stops', rows.stops, { pid: true })),
    // No schedules is possible: a week with no service, like winter break.
    ...(await planReplace(db, 'schedules', rows.schedules, { pid: false, allowEmpty: true })),
  ];
}

