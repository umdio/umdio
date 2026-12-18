// The to_v0/to_v1 methods of the Course, Section and Professor models, with
// the associations loaded in batches rather than one query per row.

import { Ctx, ServerError } from './app.ts';
import { JsonValue, RawJson } from './json.ts';
import { RUBY_SPACE, rubySplit } from './ruby.ts';

export interface CourseRow {
  course_id: string | null;
  semester: number | null;
  name: string | null;
  dept_id: string | null;
  department: string | null;
  credits: string | null;
  description: string | null;
  grading_method: string | null;
  gen_ed: string | null;
  core: string | null;
  relationships: string | null;
}

export const COURSE_COLUMNS =
  'course_id, semester, name, dept_id, department, credits, description, grading_method, gen_ed, core, relationships';

export interface SectionRow {
  section_id: number;
  section_id_str: string | null;
  course_id: string | null;
  semester: number | null;
  number: string | null;
  seats: string | null;
  open_seats: string | null;
  waitlist: string | null;
}

export const SECTION_COLUMNS = 'section_id, section_id_str, course_id, semester, number, seats, open_seats, waitlist';

// Integer#to_s on a column that may be nil.
export function intToS(n: number | null): string {
  return n === null ? '' : String(n);
}

function genEdOrFail(row: CourseRow): string {
  // gen_ed.gsub on nil raised NoMethodError.
  if (row.gen_ed === null) throw new ServerError("NoMethodError: undefined method `gsub' for nil:NilClass");
  return row.gen_ed.replace(RUBY_SPACE, '');
}

function courseBase(row: CourseRow, genEd: JsonValue): { [k: string]: JsonValue } {
  return {
    course_id: row.course_id,
    semester: intToS(row.semester),
    name: row.name,
    dept_id: row.dept_id,
    department: row.department,
    credits: row.credits,
    description: row.description,
    grading_method: new RawJson(row.grading_method),
    gen_ed: genEd,
    core: new RawJson(row.core),
    relationships: new RawJson(row.relationships),
  };
}

export function courseV1(row: CourseRow): { [k: string]: JsonValue } {
  const ge = rubySplit(genEdOrFail(row), 'or').map((s) =>
    rubySplit(s, ',').map((s2) => {
      const m = /^(.{4})\(iftakenwith(.*)\)$/m.exec(s2);
      return m ? `${m[1]}|${m[2]}` : s2;
    }),
  );
  return courseBase(row, ge);
}

export function courseV0(row: CourseRow): { [k: string]: JsonValue } {
  return courseBase(row, rubySplit(genEdOrFail(row).replaceAll('iftakenwith', 'fkwh'), ','));
}

interface MeetingRow {
  section_key: number;
  days: string | null;
  room: string | null;
  building: string | null;
  classtype: string | null;
  start_time: string | null;
  end_time: string | null;
}

// Section#to_v1 and Section#to_v0, which print the same thing. Meetings come
// in meeting_key order and instructors in professor_id order.
export async function renderSections(c: Ctx, rows: SectionRow[]): Promise<JsonValue[]> {
  if (rows.length === 0) return [];
  const ids = JSON.stringify(rows.map((r) => r.section_id));
  let meetingRows: MeetingRow[];
  let profRows: { section_id: number; name: string | null }[];
  try {
    const [m, p] = await c.db.batch([
      c.db
        .prepare(
          'SELECT section_key, days, room, building, classtype, start_time, end_time FROM meetings ' +
            'WHERE section_key IN (SELECT value FROM json_each(?)) ORDER BY meeting_key',
        )
        .bind(ids),
      c.db
        .prepare(
          'SELECT ps.section_id, p.name FROM professors_sections ps JOIN professors p ON p.professor_id = ps.professor_id ' +
            'WHERE ps.section_id IN (SELECT value FROM json_each(?)) ORDER BY ps.section_id, ps.professor_id',
        )
        .bind(ids),
    ]);
    meetingRows = m.results as unknown as MeetingRow[];
    profRows = p.results as unknown as { section_id: number; name: string | null }[];
  } catch (e) {
    throw new ServerError(e instanceof Error ? e.message : String(e));
  }

  const meetings = new Map<number, JsonValue[]>();
  for (const m of meetingRows) {
    let list = meetings.get(m.section_key);
    if (!list) meetings.set(m.section_key, (list = []));
    list.push({
      days: m.days,
      room: m.room,
      building: m.building,
      classtype: m.classtype,
      start_time: m.start_time,
      end_time: m.end_time,
    });
  }
  const instructors = new Map<number, JsonValue[]>();
  for (const p of profRows) {
    let list = instructors.get(p.section_id);
    if (!list) instructors.set(p.section_id, (list = []));
    list.push(p.name);
  }

  return rows.map((s) => ({
    course: s.course_id,
    section_id: s.section_id_str,
    semester: intToS(s.semester),
    number: s.number,
    seats: s.seats,
    meetings: meetings.get(s.section_id) ?? [],
    open_seats: s.open_seats,
    waitlist: s.waitlist,
    instructors: instructors.get(s.section_id) ?? [],
  }));
}
