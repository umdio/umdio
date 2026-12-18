// courses_controller.rb and courses_helpers.rb.

import { App, badUrlError, Ctx, Halt, json } from './app.ts';
import {
  beginPaginate, checkSemester, endPaginate, fixExpand, fixSem, isCourseId, isFullSectionId, isSectionNumber,
  limitOffset, renameParam, upperParam,
} from './helpers.ts';
import { JsonValue, toJson } from './json.ts';
import {
  COURSE_COLUMNS, CourseRow, courseV0, courseV1, renderSections, SECTION_COLUMNS, SectionRow,
} from './models.ts';
import { rubySplit, rubyToS } from './ruby.ts';
import { all, compareCollated, orderBy, pageAndCount, parseQueryV0, parseQueryV1, parseSorting, pgInt, Where } from './sql.ts';

const BETA_DOCS = 'https://beta.umd.io/#tag/courses';
const V0_DOCS = 'https://docs.umd.io/courses/';
const MEETING_PARAMS = ['days', 'room', 'building', 'classtype', 'start_time', 'end_time'];

// Section.where(semester: semester, ...) with the semester parameter as the
// Ruby passed it, which Postgres cast to an integer or rejected.
// `column` lets a caller write `+semester` to keep SQLite from using an
// index on semester.
function semesterWhere(semester: string, where: Where, column = 'semester'): void {
  const n = pgInt(semester);
  if (n === null) where.fail(`PG::InvalidTextRepresentation: ERROR:  invalid input syntax for integer: "${semester}"`);
  where.add(`${column} = ?`, n);
}

function semesterParam(c: Ctx): string {
  return rubyToS(c.params.get('semester'));
}

// validate_course_ids
function validateCourseIds(ids: string[]): void {
  for (const id of ids) {
    if (!isCourseId(id)) throw new Halt(400, badUrlError(`Invalid course_id ${id}.`, BETA_DOCS));
  }
}

// find_sections. Postgres returned these in index order, by section_id_str.
async function findSections(c: Ctx, semester: string, sectionIds: string[]): Promise<SectionRow[]> {
  const where = new Where();
  // Without the +, SQLite scans the whole semester through sections_semester
  // instead of looking up each id in the unique index.
  semesterWhere(semester, where, '+semester');
  where.add('section_id_str IN (SELECT value FROM json_each(?))', JSON.stringify(sectionIds));
  return all<SectionRow>(
    c, where,
    `SELECT ${SECTION_COLUMNS} FROM sections WHERE ${where.sql()} ORDER BY section_id_str, section_id`,
    where.binds,
  );
}

// find_sections_for_course(_v1) for one course: full sections when expand is
// set, otherwise the section_id_str list.
async function sectionsForCourse(c: Ctx, semester: string, courseId: string, expand: boolean): Promise<JsonValue[]> {
  const map = await sectionsForCourses(c, [[courseId, semester]], expand);
  return map.get(key(courseId, semester)) ?? [];
}

function key(courseId: string | null, semester: string | number | null): string {
  return `${courseId}\u0000${semester}`;
}

// find_sections_for_course(_v1) for each (course_id, semester) pair, in one
// query. Postgres returned each course's sections in table order; section_id
// order is the closest stable equivalent.
async function sectionsForCourses(
  c: Ctx, pairs: [string | null, string][], expand: boolean,
): Promise<Map<string, JsonValue[]>> {
  const out = new Map<string, JsonValue[]>();
  if (pairs.length === 0) return out;
  const where = new Where();
  const binds: [string | null, number][] = [];
  for (const [courseId, semester] of pairs) {
    const n = pgInt(semester);
    if (n === null) where.fail(`PG::InvalidTextRepresentation: ERROR:  invalid input syntax for integer: "${semester}"`);
    binds.push([courseId, n ?? 0]);
  }
  const cols = expand ? SECTION_COLUMNS : 'section_id, section_id_str, course_id, semester';
  const rows = await all<SectionRow>(
    c, where,
    `SELECT ${cols.split(', ').map((col) => `s.${col}`).join(', ')} FROM json_each(?) j ` +
      `JOIN sections s ON s.course_id = j.value ->> '$[0]' AND s.semester = j.value ->> '$[1]' ` +
      'ORDER BY s.section_id',
    [JSON.stringify(binds)],
  );
  const rendered: JsonValue[] = expand ? await renderSections(c, rows) : rows.map((r) => r.section_id_str);
  rows.forEach((r, i) => {
    const k = key(r.course_id, String(r.semester));
    let list = out.get(k);
    if (!list) out.set(k, (list = []));
    list.push(rendered[i]);
  });
  return out;
}

function notFoundCourses(ids: string[]): Halt {
  const s = ids.length > 1 ? 's' : '';
  return new Halt(
    404,
    toJson({
      error_code: 404,
      message: `Course${s} with course_id${s} ${ids.join(',')} not found!`,
      available_courses: 'https://api.umd.io/v0/courses',
      docs: BETA_DOCS,
    }),
  );
}

// Course.all_semesters. A recursive query steps through the semester index
// one value at a time, so it reads one row per semester instead of every
// course.
async function allSemesters(c: Ctx): Promise<string> {
  const rows = await all<{ s: number }>(
    c, null,
    'WITH RECURSIVE sems(s) AS (SELECT min(semester) FROM courses ' +
      'UNION ALL SELECT (SELECT min(semester) FROM courses WHERE semester > s) FROM sems WHERE s IS NOT NULL) ' +
      'SELECT s FROM sems WHERE s IS NOT NULL',
    [],
  );
  return json(rows.map((r) => r.s));
}

// Course.all_depts
async function allDepts(c: Ctx): Promise<string> {
  const rows = await all<{ dept_id: string | null; department: string | null }>(
    c, null, 'SELECT DISTINCT dept_id, department FROM courses', [],
  );
  // Ruby sorts the hash-ordered DISTINCT rows by dept_id with an unstable
  // sort, so the order of names under one dept_id has no rule. The droplet
  // lists them in collation order, so that's the tiebreak here.
  rows.sort((a, b) => {
    const x = a.dept_id ?? '';
    const y = b.dept_id ?? '';
    return x < y ? -1 : x > y ? 1 : compareCollated(a.department, b.department);
  });
  return json(rows.map((r) => ({ dept_id: r.dept_id, department: r.department })));
}

async function listSem(c: Ctx): Promise<{ course_id: string | null; dept_id: string | null; name: string | null }[]> {
  const where = new Where();
  semesterWhere(semesterParam(c), where);
  return all(c, where, `SELECT course_id, dept_id, name FROM courses WHERE ${where.sql()} ORDER BY course_id`, where.binds);
}

// Sections of one course, by number: /:course_id/sections/:section_id.
async function courseSectionsByNumber(c: Ctx, docs: string): Promise<string> {
  const courseId = c.route.course_id.toUpperCase();
  validateCourseIds([courseId]);
  const numbers = rubySplit(c.route.section_id.toUpperCase(), ',');
  for (const n of numbers) {
    if (!isSectionNumber(n)) throw new Halt(400, badUrlError(`Invalid section number ${n}`, docs));
  }
  const rows = await findSections(c, semesterParam(c), numbers.map((n) => `${courseId}-${n}`));
  if (rows.length === 0) throw new Halt(404, toJson({ error_code: 404, message: 'No sections found.' }));
  return json(await renderSections(c, rows));
}

// The paginated section lists. v1 takes no meeting filters. v0 with any
// filter requires at least one meeting, matching the meeting filters if
// given, and wraps the page in an extra array.
async function sectionList(c: Ctx, v0: boolean): Promise<string> {
  const pg = beginPaginate(c);
  const sort = parseSorting(c, 'section_id');
  const where = v0
    ? parseQueryV0(c, 'sections', ['section_id_str', 'course_id', 'seats', 'semester'])
    : parseQueryV1(c, 'sections', ['course_id', 'seats', 'open_seats', 'waitlist', 'semester']);
  const meetingWhere = v0 ? parseQueryV0(c, 'meetings', MEETING_PARAMS) : parseQueryV1(c, 'meetings', MEETING_PARAMS);

  const filtered = !(where.empty && meetingWhere.empty);
  if (v0 && filtered) {
    where.add(`section_id IN (SELECT section_key FROM meetings WHERE ${meetingWhere.sql()})`, ...meetingWhere.binds);
    if (meetingWhere.error) where.fail(meetingWhere.error);
  }
  const order = orderBy('sections', sort, where);
  const [rows, total] = await pageAndCount<SectionRow>(
    c, where, SECTION_COLUMNS, `FROM sections WHERE ${where.sql()}`, `ORDER BY ${order} ${limitOffset(pg)}`, where.binds,
  );
  const res = await renderSections(c, rows);
  endPaginate(c, pg, res.length, total);
  return json(v0 && filtered ? [res] : res);
}

export function registerCourses(app: App): void {
  // v1

  app.beforeNamespace('/v1/courses', async (c) => {
    for (const p of MEETING_PARAMS) renameParam(c, `meetings.${p}`, p);
    await fixSem(c);
    fixExpand(c);
  });

  app.get('/v1/courses/sections/:section_id', async (c) => {
    const ids = rubySplit(c.route.section_id.toUpperCase(), ',');
    for (const id of ids) {
      if (!isFullSectionId(id)) throw new Halt(400, badUrlError(`Invalid section_id ${id}`, BETA_DOCS));
    }
    return json(await renderSections(c, await findSections(c, semesterParam(c), ids)));
  });

  app.get('/v1/courses/sections', (c) => sectionList(c, false));

  app.get('/v1/courses/semesters', allSemesters);

  app.get('/v1/courses/departments', allDepts);

  app.get('/v1/courses/list', async (c) =>
    json((await listSem(c)).map((r) => ({ course_id: r.course_id, name: r.name }))),
  );

  app.get('/v1/courses/:course_id/sections/:section_id', (c) => courseSectionsByNumber(c, BETA_DOCS));

  app.get('/v1/courses/:course_id/sections', async (c) => {
    const courseId = c.route.course_id.toUpperCase();
    const res = await sectionsForCourse(c, semesterParam(c), courseId, true);
    if (res.length === 0) {
      throw new Halt(
        404,
        toJson({
          error_code: 404,
          message: `Course with course_id ${courseId} not found!`,
          available_courses: 'https://api.umd.io/v1/courses',
          docs: BETA_DOCS,
        }),
      );
    }
    return json(res);
  });

  // find_courses_v1. sections is the course's section ids, or the full
  // sections with expand=true.
  app.get('/v1/courses/:course_id', async (c) => {
    const ids = rubySplit(c.route.course_id.toUpperCase(), ',');
    validateCourseIds(ids);
    const semester = semesterParam(c);
    const where = new Where();
    if (semester === 'most_recent') {
      where.add('semester = (SELECT max(c2.semester) FROM courses c2 WHERE c2.course_id = courses.course_id)');
    } else {
      semesterWhere(semester, where);
    }
    where.add('course_id IN (SELECT value FROM json_each(?))', JSON.stringify(ids));
    const rows = await all<CourseRow>(
      c, where, `SELECT ${COURSE_COLUMNS} FROM courses WHERE ${where.sql()} ORDER BY course_id`, where.binds,
    );
    if (rows.length === 0) throw notFoundCourses(ids);
    const res = rows.map(courseV1);
    const sections = await sectionsForCourses(
      c, rows.map((r) => [r.course_id, String(r.semester)]), c.params.truthy('expand'),
    );
    rows.forEach((r, i) => (res[i].sections = sections.get(key(r.course_id, String(r.semester))) ?? []));
    return json(res);
  });

  app.get('/v1/courses', async (c) => {
    const pg = beginPaginate(c);
    upperParam(c, 'dept_id');
    const sort = parseSorting(c, 'course_id');

    const params = ['semester', 'credits', 'dept_id', 'grading_method', 'core', 'gen_ed'];
    const mostRecent = c.params.get('semester') === 'most_recent';
    const where = parseQueryV1(c, 'courses', mostRecent ? params.filter((p) => p !== 'semester') : params);
    if (mostRecent) {
      // The Ruby used (course_id, semester) IN (SELECT course_id, MAX(semester)
      // ... GROUP BY course_id), which reads every course. This form gives the
      // same rows and lets SQLite stop at the end of the page.
      where.add('semester = (SELECT max(c2.semester) FROM courses c2 WHERE c2.course_id = courses.course_id)');
    }
    const order = orderBy('courses', sort, where);
    const [rows, total] = await pageAndCount<CourseRow>(
      c, where, COURSE_COLUMNS, `FROM courses WHERE ${where.sql()}`, `ORDER BY ${order} ${limitOffset(pg)}`, where.binds,
    );
    const res = rows.map(courseV1);
    endPaginate(c, pg, res.length, total);

    const expand = c.params.truthy('expand');
    const sections = await sectionsForCourses(
      c, rows.map((r) => [r.course_id, String(r.semester)]), expand,
    );
    rows.forEach((r, i) => (res[i].sections = sections.get(key(r.course_id, String(r.semester))) ?? []));
    return json(res);
  });

  // v0

  app.before('/v0/courses*', async (c) => {
    for (const p of MEETING_PARAMS) renameParam(c, `meetings.${p}`, p);
    await fixSem(c);
    await checkSemester(c, semesterParam(c));
    renameParam(c, 'section_id', 'section_id_str');
    fixExpand(c);
  });

  app.get('/v0/courses/sections/:section_id', async (c) => {
    const ids = rubySplit(c.route.section_id.toUpperCase(), ',');
    for (const id of ids) {
      if (!isFullSectionId(id)) throw new Halt(400, badUrlError(`Invalid section_id ${id}`, V0_DOCS));
    }
    const res = await renderSections(c, await findSections(c, semesterParam(c), ids));
    return json(res.length === 1 ? res[0] : res);
  });

  app.get('/v0/courses/sections', (c) => sectionList(c, true));

  app.get('/v0/courses/semesters', allSemesters);

  app.get('/v0/courses/departments', allDepts);

  app.get('/v0/courses/list', async (c) =>
    json((await listSem(c)).map((r) => ({ course_id: r.course_id, dept_id: r.dept_id, name: r.name }))),
  );

  app.get('/v0/courses/:course_id/sections/:section_id', (c) => courseSectionsByNumber(c, V0_DOCS));

  app.get('/v0/courses/:course_id/sections', async (c) => {
    const courseId = c.route.course_id.toUpperCase();
    const res = await sectionsForCourse(c, semesterParam(c), courseId, true);
    if (res.length === 0) {
      throw new Halt(
        404,
        toJson({
          error_code: 404,
          message: `Course with course_id ${courseId} not found!`,
          available_courses: 'https://api.umd.io/v0/courses',
          docs: V0_DOCS,
        }),
      );
    }
    return json(res);
  });

  // find_courses. A single id returns the object rather than an array.
  app.get('/v0/courses/:course_id', async (c) => {
    const ids = rubySplit(c.route.course_id.toUpperCase(), ',');
    validateCourseIds(ids);
    const semester = semesterParam(c);
    const where = new Where();
    semesterWhere(semester, where);
    where.add('course_id IN (SELECT value FROM json_each(?))', JSON.stringify(ids));
    const rows = await all<CourseRow>(
      c, where, `SELECT ${COURSE_COLUMNS} FROM courses WHERE ${where.sql()} ORDER BY course_id`, where.binds,
    );
    if (rows.length === 0) throw notFoundCourses(ids);
    const courses = rows.map(courseV0);
    const sections = await sectionsForCourses(c, rows.map((r) => [r.course_id, semester]), c.params.truthy('expand'));
    rows.forEach((r, i) => (courses[i].sections = sections.get(key(r.course_id, semester)) ?? []));
    return json(ids.length === 1 ? courses[0] : courses);
  });

  app.get('/v0/courses', async (c) => {
    const pg = beginPaginate(c);
    upperParam(c, 'dept_id');
    const sort = parseSorting(c, 'course_id');
    const where = parseQueryV0(c, 'courses', [
      'semester', 'course_id', 'credits', 'dept_id', 'grading_method', 'core', 'gen_ed', 'name',
    ]);
    const order = orderBy('courses', sort, where);
    const [rows, total] = await pageAndCount<CourseRow>(
      c, where, COURSE_COLUMNS, `FROM courses WHERE ${where.sql()}`, `ORDER BY ${order} ${limitOffset(pg)}`, where.binds,
    );
    const res = rows.map(courseV0);
    endPaginate(c, pg, res.length, total);
    const semester = semesterParam(c);
    const sections = await sectionsForCourses(c, rows.map((r) => [r.course_id, semester]), c.params.truthy('expand'));
    rows.forEach((r, i) => (res[i].sections = sections.get(key(r.course_id, semester)) ?? []));
    return json(res);
  });
}
