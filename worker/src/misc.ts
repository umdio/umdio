// map_controller.rb, majors_controller.rb and root_controller.rb.

import { App, badUrlError, Ctx, Halt, json } from './app.ts';
import { RubyFloat, rubyFloatToS, toJson } from './json.ts';
import { rubySplit } from './ruby.ts';
import { all } from './sql.ts';
import spec from '../../openapi.yaml';

interface BuildingRow {
  name: string | null;
  code: string | null;
  id: string | null;
  long: number | null;
  lat: number | null;
}

const BUILDING_COLUMNS = 'name, code, id, long, lat';

function buildingV1(b: BuildingRow) {
  return { name: b.name, code: b.code, id: b.id, long: new RubyFloat(b.long), lat: new RubyFloat(b.lat) };
}

function buildingV0(b: BuildingRow) {
  const s = (n: number | null) => (n === null ? '' : rubyFloatToS(n));
  return { name: b.name, code: b.code, id: b.id, lng: s(b.long), lat: s(b.lat) };
}

async function allBuildings(c: Ctx): Promise<BuildingRow[]> {
  return all<BuildingRow>(c, null, `SELECT ${BUILDING_COLUMNS} FROM buildings ORDER BY rowid`, []);
}

// get_buildings_by_id
async function buildingsById(c: Ctx): Promise<BuildingRow[]> {
  const raw = c.route.building_id;
  const ids = rubySplit(raw.toUpperCase(), ',');
  for (const id of ids) {
    const len = [...id].length;
    if (!(len < 6 && len > 2)) throw new Halt(400, badUrlError('Check the building id in the url.', 'https://beta.umd.io/#tag/map'));
  }
  const list = JSON.stringify(ids);
  const rows = await all<BuildingRow>(
    c, null,
    `SELECT ${BUILDING_COLUMNS} FROM buildings WHERE id IN (SELECT value FROM json_each(?)) ` +
      'OR code IN (SELECT value FROM json_each(?)) ORDER BY rowid',
    [list, list],
  );
  if (rows.length === 0) {
    throw new Halt(
      404,
      toJson({
        error_code: 404,
        message: `Building number ${raw} isn't in our database, and probably doesn't exist.`,
        available_buildings: 'https://api.umd.io/v0/map/buildings',
        docs: 'https://beta.umd.io/#tag/map',
      }),
    );
  }
  return rows;
}

export function registerMap(app: App): void {
  app.get('/v1/map', async () =>
    json({
      message: 'This is the map endpoint.',
      version: '1.0.0',
      docs: 'https://beta.umd.io/#tag/map',
      endpoints: ['/buildings', '/buildings/{:building_id}'],
    }),
  );
  app.get('/v1/map/buildings', async (c) => json((await allBuildings(c)).map(buildingV1)));
  app.get('/v1/map/buildings/:building_id', async (c) => {
    const data = (await buildingsById(c)).map(buildingV1);
    return json({ data, count: data.length });
  });

  // The Ruby namespace was '/v*/map', so these answer for any version.
  app.get('/v*/map', async () =>
    json({ message: 'This is the map endpoint.', status: 'in development', docs: 'https://beta.umd.io/#tag/map' }),
  );
  app.get('/v*/map/buildings', async (c) => json((await allBuildings(c)).map(buildingV0)));
  app.get('/v*/map/buildings/:building_id', async (c) => json((await buildingsById(c)).map(buildingV0)));
}

interface MajorRow {
  pid: number;
  major_id: string | null;
  name: string | null;
  college: string | null;
  url: string | null;
}

async function majors(c: Ctx): Promise<MajorRow[]> {
  return all<MajorRow>(c, null, 'SELECT pid, major_id, name, college, url FROM majors ORDER BY rowid', []);
}

// Array#uniq on hashes.
function uniqJson<T>(xs: T[]): T[] {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = JSON.stringify(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function registerMajors(app: App): void {
  app.get('/v1/majors', async () =>
    json({
      message: 'This is the majors endpoint.',
      version: '1.0.0',
      docs: 'https://beta.umd.io/#tag/majors',
      endpoints: ['/list'],
    }),
  );
  app.get('/v1/majors/list', async (c) =>
    json(uniqJson((await majors(c)).map((m) => ({ major_id: m.pid, name: m.name, college: m.college, url: m.url })))),
  );
  app.get('/v0/majors', async (c) =>
    json(uniqJson((await majors(c)).map((m) => ({ major_id: m.major_id, name: m.name, college: m.college, url: m.url })))),
  );
}

export function registerRoot(app: App): void {
  app.get('/', async () =>
    json({
      message: 'This is the umd.io JSON API.',
      status: 'working, most of the time',
      docs: 'https://beta.umd.io/',
      current_version: 'v0',
      versions: [
        { id: 'v1', url: 'https://api.umd.io/v1' },
        { id: 'v0', url: 'https://api.umd.io/v0' },
      ],
    }),
  );

  app.get('/v1', async () =>
    json({
      id: 'v1',
      version: '1.0.0',
      endpoints: [
        { name: 'Courses', url: 'https://api.umd.io/v1/courses', docs: 'https://beta.umd.io/#tag/courses' },
        { name: 'Professors', url: 'https://api.umd.io/v1/professors', docs: 'https://beta.umd.io/#tag/professors' },
        { name: 'Bus', url: 'https://api.umd.io/v1/bus', docs: 'https://beta.umd.io/#tag/bus' },
        { name: 'Map', url: 'https://api.umd.io/v1/map', docs: 'https://beta.umd.io/#tag/map' },
        { name: 'Majors', url: 'https://api.umd.io/v1/majors', docs: 'https://beta.umd.io/#tag/majors' },
      ],
    }),
  );

  app.get('/v0', async () =>
    json({
      id: 'v0',
      version: '0.0.1',
      name: 'naming convention?',
      endpoints: [
        { name: 'Courses', url: 'https://api.umd.io/v0/courses', docs: 'https://docs.umd.io/courses/' },
        { name: 'Bus', url: 'https://api.umd.io/v0/bus', docs: 'https://docs.umd.io/bus/' },
        { name: 'Map', url: 'https://api.umd.io/v0/map', docs: 'https://docs.umd.io/map/' },
      ],
    }),
  );

  app.get('/v1/spec.yaml', async (c) => {
    c.headers.set('Access-Control-Allow-Origin', '*');
    c.contentType = 'application/yaml';
    return spec;
  });

  app.get('/*', async (c) => {
    c.status = 404;
    return json({
      error_code: 404,
      message: "We couldn't find what you're looking for. Please see the docs for more information.",
      docs: 'https://beta.umd.io/',
    });
  });
}
