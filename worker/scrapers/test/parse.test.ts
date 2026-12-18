// Fixtures are real Testudo pages from December 2026, cut down to a few
// courses. The expected course values are the rows the Ruby scraper wrote for
// the same courses (from the 2026-12-17 database dump).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDepartmentPage, parseSectionsPage, timeToSeconds } from '../src/courses/parse.ts';

const fixture = (name: string) => readFileSync(resolve(import.meta.dirname, 'fixtures', name), 'utf8');

describe('parseDepartmentPage', () => {
  const aaas = parseDepartmentPage(fixture('dept-AAAS-202701.html'), 202701, 'AAAS');
  const agst = parseDepartmentPage(fixture('dept-AGST-202701.html'), 202701, 'AGST');

  it('parses a course', () => {
    expect(aaas.find((c) => c.course_id === 'AAAS100')).toEqual({
      course_id: 'AAAS100',
      semester: 202701,
      name: 'Introduction to African American and Africana Studies',
      dept_id: 'AAAS',
      department: 'African American and Africana Studies',
      credits: '3',
      description:
        'Significant aspects of the history of African Americans with particular emphasis on the evolution and development of black communities from slavery to the present. Interdisciplinary introduction to social, political, legal and economic roots of contemporary problems faced by blacks in the United States with applications to the lives of other racial and ethnic minorities in the Americas and in other societies.',
      grading_method: ['Regular', 'Pass-Fail', 'Audit'],
      gen_ed: 'DSHS, DVUP',
      core: [],
      relationships: {
        prereqs: null,
        coreqs: null,
        restrictions: null,
        credit_granted_for: 'AASP100 or AAAS100.',
        also_offered_as: null,
        formerly: 'AASP100.',
        additional_info: null,
      },
    });
  });

  it('pulls restrictions and additional information out of the course text', () => {
    expect(agst.find((c) => c.course_id === 'AGST275')?.relationships).toMatchInlineSnapshot(`
      {
        "additional_info": "This course is not a substitute for CHEM231.",
        "also_offered_as": null,
        "coreqs": null,
        "credit_granted_for": "AGST275 or PLSC275.",
        "formerly": "PLSC275.",
        "prereqs": "Minimum grade of C- in CHEM131 and CHEM132; and minimum grade of C- in (PLSC110 and PLSC11) or (PLSC112 and PLSC113) or (BSCI160 and BSCI180 or BSCI161) or (BSCI170 and BSCI180 or BSCI171).",
        "restrictions": "Must not have completed CHEM104 or CHEM105; and must be in a major within the AGNR-College of Agriculture and Natural Resources; or permission of instructor.",
      }
    `);
  });

  it('stores an empty description when the course has none', () => {
    expect(agst.find((c) => c.course_id === 'AGST389')?.description).toBe('');
  });
});

describe('parseSectionsPage', () => {
  const sections = parseSectionsPage(fixture('sections-202701.html'), 202701);
  const byId = (id: string) => sections.find((s) => s.section_id_str === id);

  it('parses a section with several instructors and a waitlist count', () => {
    expect(byId('AAAS211-0101')).toEqual({
      section_id_str: 'AAAS211-0101',
      course_id: 'AAAS211',
      semester: 202701,
      number: '0101',
      seats: '120',
      open_seats: '0',
      waitlist: '1',
      instructors: ['Jason Nichols', 'Shane Walsh'],
      meetings: [
        {
          days: 'W',
          room: '2102',
          building: 'SHM',
          classtype: '',
          start_time: '3:00pm',
          end_time: '5:30pm',
          start_seconds: 54000,
          end_seconds: 63000,
        },
      ],
    });
  });

  it('reads a missing waitlist count as "0" and drops TBA instructors', () => {
    const s = byId('AGNR388-0101');
    expect(s?.waitlist).toBe('0');
    expect(s?.instructors).toEqual([]);
    expect(s?.meetings).toEqual([
      { days: '', room: '', building: '', classtype: '', start_time: '', end_time: '', start_seconds: 0, end_seconds: 0 },
    ]);
  });

  it('keeps an online meeting next to an in-person one', () => {
    expect(byId('AAAS100-0301')?.meetings.map((m) => [m.days, m.building, m.room])).toEqual([
      ['MW', 'TLF', '1103'],
      ['F', '', 'ONLINE'],
    ]);
  });
});

describe('timeToSeconds', () => {
  it.each([
    ['10:00am', 36000],
    ['12:00pm', 43200],
    ['12:30am', 1800],
    ['5:30pm', 63000],
    ['', 0],
    ['1pm', 46800],
    // Ruby added am or pm to a bare two-digit hour.
    ['12', 43200],
    ['11', 39600],
    // A few stored rows have several times run together; Ruby's DateTime.parse
    // ignored the pm there.
    ['5:30pm5:30pm2:00pm', 19800],
  ])('%j is %i', (time, seconds) => {
    expect(timeToSeconds(time)).toBe(seconds);
  });
});
