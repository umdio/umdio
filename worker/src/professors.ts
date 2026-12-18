// professors_controller.rb.
//
// Postgres sorted names with the en_US collation, which ignores case and
// punctuation (and spaces) on the first pass. SQLite can only sort bytewise,
// so the matching professors are sorted here with an ICU collator set to
// ignore punctuation. That matches Postgres 11's order for every name in the
// 2026-12-17 dump. professors has two columns, so every sort can be done here.

import { App, Ctx, Halt, notFoundError, ServerError, json } from './app.ts';
import { beginPaginate, endPaginate, fixSem, Page, renameParam, upperParam } from './helpers.ts';
import { JsonValue, toJson } from './json.ts';
import { intToS } from './models.ts';
import { all, compareCollated as compareNames, MALFORMED, parseQueryV0, parseSorting, SortKey, Where } from './sql.ts';

interface ProfRow {
  professor_id: number;
  name: string | null;
}


function sortProfs(rows: ProfRow[], sort: SortKey[]): void {
  for (const k of sort) {
    if (k.col !== 'name' && k.col !== 'professor_id') {
      throw new Halt(400, MALFORMED);
    }
  }
  rows.sort((a, b) => {
    for (const k of sort) {
      const d = k.col === 'name' ? compareNames(a.name, b.name) : a.professor_id - b.professor_id;
      if (d !== 0) return k.desc ? -d : d;
    }
    return 0;
  });
}

// The page of professors matching `where`, sorted, and how many match.
async function findPage(c: Ctx, where: Where, sort: SortKey[], pg: Page): Promise<[ProfRow[], number]> {
  const rows = await all<ProfRow>(c, where, `SELECT professor_id, name FROM professors WHERE ${where.sql()}`, where.binds);
  sortProfs(rows, sort);
  const start = pg.offset > BigInt(rows.length) ? rows.length : Number(pg.offset);
  return [rows.slice(start, start + pg.limit), rows.length];
}

// Each professor's sections, as (course_id, semester), in section_id order.
async function taughtBy(c: Ctx, profs: ProfRow[]): Promise<Map<number, { course_id: string | null; semester: number | null }[]>> {
  const out = new Map<number, { course_id: string | null; semester: number | null }[]>();
  if (profs.length === 0) return out;
  const rows = await all<{ professor_id: number; course_id: string | null; semester: number | null }>(
    c, null,
    'SELECT ps.professor_id, s.course_id, s.semester FROM professors_sections ps ' +
      'JOIN sections s ON s.section_id = ps.section_id ' +
      'WHERE ps.professor_id IN (SELECT value FROM json_each(?)) ORDER BY ps.professor_id, ps.section_id',
    [JSON.stringify(profs.map((p) => p.professor_id))],
  );
  for (const r of rows) {
    let list = out.get(r.professor_id);
    if (!list) out.set(r.professor_id, (list = []));
    list.push(r);
  }
  return out;
}

function uniq<T>(xs: T[], keyOf: (x: T) => string = String): T[] {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = keyOf(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// Professor#to_v1
async function renderV1(c: Ctx, profs: ProfRow[]): Promise<JsonValue[]> {
  const taught = await taughtBy(c, profs);
  return profs.map((p) => {
    const list = (taught.get(p.professor_id) ?? [])
      .filter((s) => s.course_id !== null)
      .map((s) => ({ course_id: s.course_id, semester: intToS(s.semester) }));
    return { name: p.name, taught: uniq(list, (t) => `${t.course_id}\u0000${t.semester}`) };
  });
}

// Professor#to_v0
async function renderV0(c: Ctx, profs: ProfRow[]): Promise<JsonValue[]> {
  const taught = await taughtBy(c, profs);
  return profs.map((p) => {
    const ss = (taught.get(p.professor_id) ?? []).filter((s) => s.course_id !== null);
    return {
      name: p.name,
      semester: uniq(ss.map((s) => intToS(s.semester))),
      courses: uniq(ss.map((s) => s.course_id as string)),
      department: uniq(ss.map((s) => [...(s.course_id as string)].slice(0, 4).join(''))),
    };
  });
}

// professors.professor_id IN (professors with a section matching `sections`),
// which is how Sequel filters a many_to_many association by a dataset.
// Keeps the professors who taught a section matching the section filters.
// With section filters the subquery starts from the sections index; without
// them it checks each candidate professor's own sections, which keeps a
// lookup by name from joining every section.
function withSections(where: Where, sections: Where): void {
  if (sections.error) where.fail(sections.error);
  if (sections.empty) {
    where.add(
      'EXISTS (SELECT 1 FROM professors_sections ps JOIN sections ON sections.section_id = ps.section_id ' +
        'WHERE ps.professor_id = professors.professor_id)',
    );
    return;
  }
  where.add(
    'professor_id IN (SELECT ps.professor_id FROM sections JOIN professors_sections ps ON ps.section_id = sections.section_id ' +
      `WHERE ${sections.sql()})`,
    ...sections.binds,
  );
}

export function registerProfessors(app: App): void {
  app.before('/v1/professors*', async (c) => {
    renameParam(c, 'course', 'course_id');
    renameParam(c, 'courses', 'course_id');
    upperParam(c, 'course_id');
  });

  app.get('/v1/professors', async (c) => {
    const pg = beginPaginate(c);
    const sort = parseSorting(c, 'name');
    const where = parseQueryV0(c, 'professors', ['name']);
    const sections = parseQueryV0(c, 'sections', ['semester', 'course_id']);

    // With no filters at all this lists every professor. With only a name
    // filter it keeps the professors who taught at least one section.
    const unfiltered = where.empty && sections.empty;
    if (!unfiltered) withSections(where, sections);
    const [page, total] = await findPage(c, where, sort, pg);
    const res = await renderV1(c, page);
    endPaginate(c, pg, res.length, total);
    if (res.length === 0 && !unfiltered) {
      throw new Halt(404, notFoundError('There were no professors that matched your search.', 'https://beta.umd.io/#tag/professors'));
    }
    return json(res);
  });

  app.before('/v0/professors*', async (c) => {
    renameParam(c, 'courses', 'course_id');
    renameParam(c, 'departments', 'dept_id');
    upperParam(c, 'course_id');
    upperParam(c, 'dept_id');
    await fixSem(c);
  });

  app.get('/v0/professors', async (c) => {
    const pg = beginPaginate(c);
    const sort = parseSorting(c, 'name');
    const where = parseQueryV0(c, 'professors', ['name']);
    const sections = parseQueryV0(c, 'sections', ['semester', 'course_id', 'dept_id']);
    withSections(where, sections);
    const [page, total] = await findPage(c, where, sort, pg);
    const res = await renderV0(c, page);
    endPaginate(c, pg, res.length, total);
    if (res.length === 0) {
      throw new Halt(
        404,
        toJson({ error_code: 404, message: 'There were no professors that matched your search.', docs: 'https://docs.umd.io/professors' }),
      );
    }
    return json(res);
  });
}
