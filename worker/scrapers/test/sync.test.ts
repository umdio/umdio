// Runs the sync against a throwaway local D1 built from the Worker's migration.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyUnits } from '../src/apply.ts';
import { localDb, stmt, type Db } from '../src/db.ts';
import type { Course, Meeting, Section } from '../src/courses/parse.ts';
import { planSemester } from '../src/courses/sync.ts';

const CONFIG = resolve(import.meta.dirname, '../../wrangler.toml');
const MIGRATION = resolve(import.meta.dirname, '../../migrations/0001_init.sql');
const SEM = 202701;

let dir: string;
let db: Db;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'umdio-scrapers-'));
  db = await localDb(CONFIG, dir);
  const sql = readFileSync(MIGRATION, 'utf8')
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('--'))
    .join('\n');
  await db.batch(
    sql
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => stmt(s)),
  );
}, 30_000);

afterEach(async () => {
  await db.close();
  rmSync(dir, { recursive: true, force: true });
});

function course(id: string, name: string): Course {
  return {
    course_id: id,
    semester: SEM,
    name,
    dept_id: id.slice(0, 4),
    department: 'Computer Science',
    credits: '3',
    description: '',
    grading_method: ['Regular'],
    gen_ed: '',
    core: [],
    relationships: {
      prereqs: null,
      coreqs: null,
      restrictions: null,
      credit_granted_for: null,
      also_offered_as: null,
      formerly: null,
      additional_info: null,
    },
  };
}

function meeting(days: string, room: string): Meeting {
  return { days, room, building: 'IRB', classtype: '', start_time: '1:00pm', end_time: '1:50pm', start_seconds: 46800, end_seconds: 49800 };
}

function section(courseId: string, number: string, open: string, meetings: Meeting[], instructors: string[]): Section {
  return {
    section_id_str: `${courseId}-${number}`,
    course_id: courseId,
    semester: SEM,
    number,
    seats: '30',
    open_seats: open,
    waitlist: '0',
    instructors,
    meetings,
  };
}

async function sync(courses: Course[], sections: Section[], budget = Infinity, batchSize?: number) {
  const units = await planSemester(db, SEM, courses, sections);
  return applyUnits(db, units, budget, batchSize);
}

async function state() {
  return {
    courses: await db.all('SELECT course_id, name FROM courses ORDER BY course_id'),
    sections: await db.all(
      `SELECT s.section_id_str, s.open_seats,
         (SELECT group_concat(days || ' ' || room, ', ') FROM (SELECT days, room FROM meetings WHERE section_key = s.section_id ORDER BY meeting_key)) AS meetings,
         (SELECT group_concat(name, ', ') FROM (SELECT p.name FROM professors_sections ps JOIN professors p USING (professor_id) WHERE ps.section_id = s.section_id ORDER BY p.name)) AS instructors
       FROM sections s ORDER BY section_id_str`,
    ),
    counts: await db.all('SELECT name, n FROM table_counts ORDER BY name'),
    orphanMeetings: await db.all('SELECT count(*) AS n FROM meetings WHERE section_key NOT IN (SELECT section_id FROM sections)'),
  };
}

const before = {
  courses: [course('CMSC131', 'Object-Oriented Programming I'), course('CMSC132', 'OOP II'), course('CMSC999', 'Cancelled')],
  sections: [
    section('CMSC131', '0101', '10', [meeting('MWF', '0324')], ['Nora Burkhauser', 'Pedram Sadeghian']),
    section('CMSC131', '0102', '5', [meeting('MWF', '0324')], ['Nora Burkhauser']),
    section('CMSC132', '0101', '0', [meeting('TuTh', '1115')], ['Larry Herman']),
  ],
};

const after = {
  courses: [
    course('CMSC131', 'Object-Oriented Programming I'),
    course('CMSC132', 'Object-Oriented Programming II'),
    course('CMSC216', 'Introduction to Computer Systems'),
  ],
  sections: [
    section('CMSC131', '0101', '7', [meeting('MWF', '0324'), meeting('TuTh', '2118')], ['Nora Burkhauser', 'Fawzi Emad']),
    section('CMSC132', '0101', '0', [meeting('TuTh', '1115')], ['Larry Herman']),
    section('CMSC216', '0101', '20', [meeting('MW', '1200')], ['Fawzi Emad']),
  ],
};

describe('planSemester and applyUnits', () => {
  it('makes D1 match the scrape', async () => {
    await sync(before.courses, before.sections);
    await sync(after.courses, after.sections);

    expect(await state()).toEqual({
      courses: [
        { course_id: 'CMSC131', name: 'Object-Oriented Programming I' },
        { course_id: 'CMSC132', name: 'Object-Oriented Programming II' },
        { course_id: 'CMSC216', name: 'Introduction to Computer Systems' },
      ],
      sections: [
        { section_id_str: 'CMSC131-0101', open_seats: '7', meetings: 'MWF 0324, TuTh 2118', instructors: 'Fawzi Emad, Nora Burkhauser' },
        { section_id_str: 'CMSC132-0101', open_seats: '0', meetings: 'TuTh 1115', instructors: 'Larry Herman' },
        { section_id_str: 'CMSC216-0101', open_seats: '20', meetings: 'MW 1200', instructors: 'Fawzi Emad' },
      ],
      counts: [
        { name: 'courses', n: 3 },
        // Professors who stop teaching stay; their history is in older semesters.
        { name: 'professors', n: 4 },
        { name: 'sections', n: 3 },
      ],
      orphanMeetings: [{ n: 0 }],
    });
  });

  it('writes nothing when nothing changed', async () => {
    await sync(after.courses, after.sections);
    const result = await sync(after.courses, after.sections);
    expect(result.rowsWritten).toBe(0);
    expect(await planSemester(db, SEM, after.courses, after.sections)).toEqual([]);
  });

  it('leaves the rest for the next run when it reaches the write budget', async () => {
    await sync(before.courses, before.sections);
    const first = await sync(after.courses, after.sections, 1, 1);
    expect(first.skipped).not.toEqual({});

    let runs = 0;
    while ((await planSemester(db, SEM, after.courses, after.sections)).length) {
      await sync(after.courses, after.sections, 1, 1);
      expect(++runs).toBeLessThan(20);
    }

    const resumed = await state();
    await db.batch([stmt('DELETE FROM meetings'), stmt('DELETE FROM professors_sections'), stmt('DELETE FROM sections'), stmt('DELETE FROM courses')]);
    await sync(before.courses, before.sections);
    await sync(after.courses, after.sections);
    expect(resumed).toEqual(await state());
  });
});
