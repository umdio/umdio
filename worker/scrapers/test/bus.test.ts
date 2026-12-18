import { describe, expect, it } from 'vitest';
import { busRows } from '../src/bus.ts';
import { parseCsv, type Table } from '../src/gtfs.ts';

const csv = (text: string): Table => parseCsv(text.trim() + '\n');

// Friday 2026-12-18, 12:00 in College Park.
const TODAY = new Date('2026-12-18T17:00:00Z');

const feed = {
  routes: csv(`
route_id,route_short_name,route_long_name
MDay Red,MDay Red,Maryland Day
104,104,College Park Metro Station`),
  stops: csv(`
stop_id,stop_name,stop_lat,stop_lon
1001,Regents Drive Garage,38.98,-76.94
2004,"Metro, Bay D",38.97,-76.92
1701,Campus Dr,38.985,-76.93
9999,Unused,0,0`),
  calendar: csv(`
service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date
WK,1,1,1,1,1,0,0,20260101,20271231
SAT,0,0,0,0,0,1,0,20260101,20271231
OLD,1,1,1,1,1,1,1,20250101,20251231`),
  calendar_dates: csv(`
service_id,date,exception_type
WK,20261221,2
SAT,20261221,1`),
  trips: csv(`
trip_id,route_id,service_id,direction_id,shape_id
a2,104,WK,0,s1
a1,104,WK,0,s1
b1,104,WK,1,s1
c1,104,SAT,0,s1
m1,MDay Red,OLD,0,`),
  stop_times: csv(`
trip_id,stop_sequence,stop_id,arrival_time,timepoint
a1,1,1001,06:00:00,1
a1,2,1701,06:05:00,0
a1,3,2004,06:10:00,1
a2,1,1001,07:00:00,1
a2,2,1701,07:05:00,0
a2,3,2004,07:10:00,1
b1,1,2004,08:00:00,1
b1,2,1001,08:15:00,1
c1,1,1001,25:00:00,1
m1,1,1001,09:00:00,1`),
  shapes: csv(`
shape_id,shape_pt_sequence,shape_pt_lat,shape_pt_lon
s1,2,38.99,-76.95
s1,1,38.96,-76.91`),
};

describe('parseCsv', () => {
  it('reads quoted fields', () => {
    expect(csv('a,b\n"x, ""y""",z')).toEqual([{ a: 'x, "y"', b: 'z' }]);
  });
});

describe('busRows', () => {
  const rows = busRows(feed, TODAY);

  it('lists numbered routes first, with ids lowercased and without spaces', () => {
    expect(rows.routes.map((r) => [r.route_id, r.title])).toEqual([
      ['104', '104 College Park Metro Station'],
      ['mdayred', 'MDay Red Maryland Day'],
    ]);
  });

  it('builds directions from the most common trip pattern', () => {
    const r = rows.routes[0];
    expect(JSON.parse(r.directions as string)).toEqual([
      { stops: ['1001', '1701', '2004'], title: 'Metro, Bay D', direction_id: '0' },
      { stops: ['2004', '1001'], title: 'Regents Drive Garage', direction_id: '1' },
    ]);
    expect(JSON.parse(r.stops as string)).toEqual(['1001', '1701', '2004']);
    expect(JSON.parse(r.paths as string)).toEqual([[{ lat: '38.96', lon: '-76.91' }, { lat: '38.99', lon: '-76.95' }]]);
    expect([r.lat_max, r.lat_min, r.long_max, r.long_min]).toEqual([38.99, 38.96, -76.91, -76.95]);
  });

  it('keeps only stops that routes use', () => {
    expect(rows.stops.map((s) => s.stop_id)).toEqual(['1001', '2004', '1701']);
  });

  it("schedules the coming week's services, with calendar exceptions", () => {
    // Fri 18 to Thu 24. Monday the 21st runs the Saturday service instead.
    // Services are listed by the first weekday they run, Monday first.
    expect(rows.schedules.map((s) => [s.route, s.schedule_class, s.days, s.direction])).toEqual([
      ['104', 'SAT', 'msat', '0'],
      ['104', 'WK', 'twthf', '0'],
      ['104', 'WK', 'twthf', '1'],
    ]);
  });

  it('lists trips in time order with their timed stops', () => {
    const s = rows.schedules[1];
    expect(JSON.parse(s.stops as string)).toEqual([
      { name: 'Regents Drive Garage', stop_id: '1001' },
      { name: 'Metro, Bay D', stop_id: '2004' },
    ]);
    expect(JSON.parse(s.trips as string)[0]).toEqual([
      { stop_id: '1001', arrival_time: '06:00:00', arrival_time_secs: '21600000' },
      { stop_id: '2004', arrival_time: '06:10:00', arrival_time_secs: '22200000' },
    ]);
    // GTFS times run past 24:00 for trips after midnight.
    expect(JSON.parse(rows.schedules[0].trips as string)[0][0].arrival_time_secs).toBe('90000000');
  });
});
