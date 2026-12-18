// Brings D1's courses, sections, meetings and instructor links for one
// semester in line with a scrape of Testudo, writing only what changed.

import { chunksFor, placeholders, stmt, type Db, type Stmt, type Value } from '../db.ts';
import { jsonbText } from '../json.ts';
import type { Course, Meeting, Section } from './parse.ts';

// Units are applied in this order, so if a run stops at the write budget the
// most useful changes are already in: seat counts before new sections, and
// deletes last.
export const KINDS = ['professor', 'course', 'section', 'new-section', 'section-details', 'delete'] as const;
export type Kind = (typeof KINDS)[number];

/** Statements that belong together, such as a new section with its meetings and instructor links. */
export interface Unit {
  kind: Kind;
  semester: number;
  stmts: Stmt[];
  /** Inserts or deletes rows in courses, sections or professors, so table_counts needs refreshing. */
  changesCounts: boolean;
}

interface CourseRow {
  course_id: string;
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

interface SectionRow {
  section_id: number;
  section_id_str: string;
  course_id: string;
  number: string | null;
  seats: string | null;
  open_seats: string | null;
  waitlist: string | null;
}

interface MeetingRow {
  section_key: number;
  days: string | null;
  room: string | null;
  building: string | null;
  classtype: string | null;
  start_time: string | null;
  end_time: string | null;
  start_seconds: number | null;
  end_seconds: number | null;
}

const COURSE_FIELDS = [
  'name',
  'dept_id',
  'department',
  'credits',
  'description',
  'grading_method',
  'gen_ed',
  'core',
  'relationships',
] as const;
const SECTION_FIELDS = ['number', 'seats', 'open_seats', 'waitlist'] as const;
const MEETING_FIELDS = [
  'days',
  'room',
  'building',
  'classtype',
  'start_time',
  'end_time',
  'start_seconds',
  'end_seconds',
] as const;

function courseValues(c: Course): Record<(typeof COURSE_FIELDS)[number], Value> {
  return {
    name: c.name,
    dept_id: c.dept_id,
    department: c.department,
    credits: c.credits,
    description: c.description,
    grading_method: jsonbText(c.grading_method),
    gen_ed: c.gen_ed,
    core: jsonbText(c.core),
    relationships: jsonbText(c.relationships),
  };
}

const sectionKey = (courseId: string, sectionIdStr: string) => `${courseId}|${sectionIdStr}`;

async function selectIn<T>(db: Db, sql: (ph: string) => string, fixed: Value[], ids: Value[]): Promise<T[]> {
  const out: T[] = [];
  for (const chunk of chunksFor(ids, 1, fixed.length)) {
    out.push(...(await db.all<T>(sql(placeholders(chunk.length)), [...fixed, ...chunk])));
  }
  return out;
}

function meetingStmt(sectionRef: { sql: string; params: Value[] }, m: Meeting): Stmt {
  return {
    sql: `INSERT INTO meetings (section_key, ${MEETING_FIELDS.join(', ')}) VALUES (${sectionRef.sql}, ${placeholders(MEETING_FIELDS.length)})`,
    params: [...sectionRef.params, ...MEETING_FIELDS.map((f) => m[f])],
  };
}

function linkStmt(sectionRef: { sql: string; params: Value[] }, name: string): Stmt {
  return {
    sql: `INSERT INTO professors_sections (professor_id, section_id) VALUES ((SELECT professor_id FROM professors WHERE name = ?), ${sectionRef.sql})`,
    params: [name, ...sectionRef.params],
  };
}

const sameMeetings = (a: MeetingRow[], b: Meeting[]) =>
  a.length === b.length && a.every((row, i) => MEETING_FIELDS.every((f) => row[f] === b[i][f]));

/**
 * Plans the writes for one semester. `courses` and `sections` must be a
 * complete scrape of the semester: anything in D1 that isn't in them gets
 * deleted.
 */
export async function planSemester(db: Db, semester: number, courses: Course[], sections: Section[]): Promise<Unit[]> {
  const units: Unit[] = [];

  // A course listed under two departments keeps its first listing, as the
  // Ruby's insert_ignore did; a repeated section keeps its last, as its upsert did.
  const scrapedCourses = new Map<string, Course>();
  for (const c of courses) if (!scrapedCourses.has(c.course_id)) scrapedCourses.set(c.course_id, c);
  const scrapedSections = new Map(sections.map((s) => [sectionKey(s.course_id, s.section_id_str), s]));

  // Courses
  const existingCourses = new Map(
    (
      await db.all<CourseRow>(
        `SELECT course_id, ${COURSE_FIELDS.join(', ')} FROM courses WHERE semester = ?`,
        [semester],
      )
    ).map((r) => [r.course_id, r]),
  );

  for (const [id, c] of scrapedCourses) {
    const values = courseValues(c);
    const row = existingCourses.get(id);
    if (!row) {
      units.push({
        kind: 'course',
        semester,
        changesCounts: true,
        stmts: [
          {
            sql: `INSERT INTO courses (course_id, semester, ${COURSE_FIELDS.join(', ')}) VALUES (?, ?, ${placeholders(COURSE_FIELDS.length)})`,
            params: [id, semester, ...COURSE_FIELDS.map((f) => values[f])],
          },
        ],
      });
      continue;
    }
    const changed = COURSE_FIELDS.filter((f) => row[f] !== values[f]);
    if (changed.length) {
      units.push({
        kind: 'course',
        semester,
        changesCounts: false,
        stmts: [
          {
            sql: `UPDATE courses SET ${changed.map((f) => `${f} = ?`).join(', ')} WHERE course_id = ? AND semester = ?`,
            params: [...changed.map((f) => values[f]), id, semester],
          },
        ],
      });
    }
  }

  // Sections, looked up through the course ids so the query can use the
  // sections (course_id, semester) index.
  const courseIds = [...new Set([...existingCourses.keys(), ...scrapedCourses.keys()])];
  const existingSections = new Map(
    (
      await selectIn<SectionRow>(
        db,
        (ph) =>
          `SELECT section_id, section_id_str, course_id, ${SECTION_FIELDS.join(', ')} FROM sections WHERE semester = ? AND course_id IN (${ph})`,
        [semester],
        courseIds,
      )
    ).map((r) => [sectionKey(r.course_id, r.section_id_str), r]),
  );

  const sectionIds = [...existingSections.values()].map((s) => s.section_id);
  const meetingsBySection = new Map<number, MeetingRow[]>();
  for (const m of await selectIn<MeetingRow>(
    db,
    (ph) =>
      `SELECT section_key, ${MEETING_FIELDS.join(', ')} FROM meetings WHERE section_key IN (${ph}) ORDER BY meeting_key`,
    [],
    sectionIds,
  )) {
    const list = meetingsBySection.get(m.section_key) ?? [];
    list.push(m);
    meetingsBySection.set(m.section_key, list);
  }
  const instructorsBySection = new Map<number, Set<string>>();
  for (const l of await selectIn<{ section_id: number; name: string }>(
    db,
    (ph) =>
      `SELECT ps.section_id, p.name FROM professors_sections ps JOIN professors p ON p.professor_id = ps.professor_id WHERE ps.section_id IN (${ph})`,
    [],
    sectionIds,
  )) {
    const set = instructorsBySection.get(l.section_id) ?? new Set();
    set.add(l.name);
    instructorsBySection.set(l.section_id, set);
  }

  // Professors who aren't in D1 yet
  const names = [...new Set([...scrapedSections.values()].flatMap((s) => s.instructors))];
  const knownNames = new Set(
    (await selectIn<{ name: string }>(db, (ph) => `SELECT name FROM professors WHERE name IN (${ph})`, [], names)).map(
      (r) => r.name,
    ),
  );
  for (const name of names) {
    if (!knownNames.has(name)) {
      // The same new name can come up in several semesters of one run.
      units.push({
        kind: 'professor',
        semester,
        changesCounts: true,
        stmts: [stmt('INSERT INTO professors (name) SELECT ? WHERE NOT EXISTS (SELECT 1 FROM professors WHERE name = ?)', name, name)],
      });
    }
  }

  for (const [key, s] of scrapedSections) {
    const row = existingSections.get(key);

    if (!row) {
      const ref = {
        sql: '(SELECT section_id FROM sections WHERE section_id_str = ? AND course_id = ? AND semester = ?)',
        params: [s.section_id_str, s.course_id, semester],
      };
      units.push({
        kind: 'new-section',
        semester,
        changesCounts: true,
        stmts: [
          {
            sql: `INSERT INTO sections (section_id_str, course_id, semester, ${SECTION_FIELDS.join(', ')}) VALUES (?, ?, ?, ${placeholders(SECTION_FIELDS.length)})`,
            params: [s.section_id_str, s.course_id, semester, ...SECTION_FIELDS.map((f) => s[f])],
          },
          ...s.meetings.map((m) => meetingStmt(ref, m)),
          ...s.instructors.map((n) => linkStmt(ref, n)),
        ],
      });
      continue;
    }

    const changed = SECTION_FIELDS.filter((f) => row[f] !== s[f]);
    if (changed.length) {
      units.push({
        kind: 'section',
        semester,
        changesCounts: false,
        stmts: [
          {
            sql: `UPDATE sections SET ${changed.map((f) => `${f} = ?`).join(', ')} WHERE section_id = ?`,
            params: [...changed.map((f) => s[f]), row.section_id],
          },
        ],
      });
    }

    const ref = { sql: '?', params: [row.section_id] };
    const details: Stmt[] = [];
    // Meetings have no natural key, so a section whose meetings changed gets
    // all of them replaced.
    if (!sameMeetings(meetingsBySection.get(row.section_id) ?? [], s.meetings)) {
      details.push(stmt('DELETE FROM meetings WHERE section_key = ?', row.section_id));
      details.push(...s.meetings.map((m) => meetingStmt(ref, m)));
    }
    const current = instructorsBySection.get(row.section_id) ?? new Set<string>();
    const wanted = new Set(s.instructors);
    for (const name of current) {
      if (!wanted.has(name)) {
        details.push(
          stmt(
            'DELETE FROM professors_sections WHERE section_id = ? AND professor_id = (SELECT professor_id FROM professors WHERE name = ?)',
            row.section_id,
            name,
          ),
        );
      }
    }
    for (const name of wanted) if (!current.has(name)) details.push(linkStmt(ref, name));
    if (details.length) units.push({ kind: 'section-details', semester, changesCounts: false, stmts: details });
  }

  // Deletes: sections, then courses, that Testudo no longer lists.
  for (const [key, row] of existingSections) {
    if (scrapedSections.has(key)) continue;
    units.push({
      kind: 'delete',
      semester,
      changesCounts: true,
      stmts: [
        stmt('DELETE FROM meetings WHERE section_key = ?', row.section_id),
        stmt('DELETE FROM professors_sections WHERE section_id = ?', row.section_id),
        stmt('DELETE FROM sections WHERE section_id = ?', row.section_id),
      ],
    });
  }
  for (const id of existingCourses.keys()) {
    if (scrapedCourses.has(id)) continue;
    units.push({
      kind: 'delete',
      semester,
      changesCounts: true,
      stmts: [stmt('DELETE FROM courses WHERE course_id = ? AND semester = ?', id, semester)],
    });
  }

  return units;
}

export const REFRESH_COUNTS = stmt(
  `INSERT OR REPLACE INTO table_counts (name, n) VALUES ('courses', (SELECT count(*) FROM courses)), ('sections', (SELECT count(*) FROM sections)), ('professors', (SELECT count(*) FROM professors))`,
);
