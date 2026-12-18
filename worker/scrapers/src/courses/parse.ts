// Parsers for Testudo's schedule of classes pages, ported from
// app/scrapers/courses_scraper.rb and sections_scraper.rb. The output has to
// match the rows the Ruby scrapers wrote, so the Ruby quirks are kept and
// marked where they look like bugs.

import * as cheerio from 'cheerio';
import type { CheerioAPI, Cheerio } from 'cheerio';
import type { AnyNode } from 'domhandler';
import { S, splitComma, strip, toI } from '../ruby.ts';

export interface Relationships {
  prereqs: string | null;
  coreqs: string | null;
  restrictions: string | null;
  credit_granted_for: string | null;
  also_offered_as: string | null;
  formerly: string | null;
  additional_info: string | null;
}

export interface Course {
  course_id: string;
  semester: number;
  name: string;
  dept_id: string;
  department: string;
  credits: string;
  description: string;
  grading_method: string[];
  gen_ed: string;
  core: string[];
  relationships: Relationships;
}

export interface Meeting {
  days: string;
  room: string;
  building: string;
  classtype: string;
  start_time: string;
  end_time: string;
  start_seconds: number;
  end_seconds: number;
}

export interface Section {
  section_id_str: string;
  course_id: string;
  semester: number;
  number: string;
  seats: string;
  open_seats: string;
  waitlist: string;
  instructors: string[];
  meetings: Meeting[];
}

/** Department codes listed on https://app.testudo.umd.edu/soc/{semester} */
export function parseDepartmentList(html: string): string[] {
  const $ = cheerio.load(html);
  return $('span.prefix-abbrev')
    .map((_, e) => $(e).text())
    .get();
}

export function parseDepartmentPage(html: string, semester: number, deptId: string): Course[] {
  const $ = cheerio.load(html);
  const department = strip($('span.course-prefix-name').text());
  const courses: Course[] = [];

  $('div.course').each((_, el) => {
    const course = $(el);
    const course_id = course.find('div.course-id').text();
    if (course_id.length > 8) return;

    const { description, relationships } = parseRelationships($, course);
    const grading = course.find('span.grading-method abbr').first();

    courses.push({
      course_id,
      semester,
      name: course.find('span.course-title').text(),
      dept_id: deptId,
      department,
      credits: course.find('span.course-min-credits').first().text(),
      grading_method: grading.length ? (grading.attr('title') ?? '').split(', ') : [],
      // The Ruby used String#delete('CORE:'), which removes every C, O, R, E
      // and colon, not the prefix. Kept so stored values match.
      core: splitComma(
        course
          .find('div.core-codes-group')
          .text()
          .replace(new RegExp(S, 'g'), '')
          .replace(/[CORE:]/g, ''),
      ),
      gen_ed: strip(
        course
          .find('div.gen-ed-codes-group')
          .text()
          .split('GenEd:')
          .join('')
          .replace(new RegExp(`${S}+`, 'g'), ' '),
      ),
      description,
      relationships,
    });
  });

  return courses;
}

/** Removes every literal occurrence of `needle`, like Ruby's gsub with a string. */
function removeAll(text: string, needle: string): string {
  return text.split(needle).join('');
}

function extract(text: string, re: RegExp): [string, string | null] {
  const m = re.exec(text);
  if (!m) return [text, null];
  return [removeAll(text, m[0]), m[1] ?? null];
}

// Courses have an approved-course-texts container (relationships in the first
// div, description in the last) and a course-texts container where
// relationships can be mixed into the description. Relationships are pulled
// out of the text by regex; what's left becomes the description, or
// additional_info when the approved container supplied the description.
function parseRelationships(
  $: CheerioAPI,
  course: Cheerio<AnyNode>,
): { description: string; relationships: Relationships } {
  const approved = course.find('div.approved-course-texts-container');
  const other = course.find('div.course-texts-container');
  const approvedDivs = approved.children('div');
  const otherDivs = other.children('div');

  let text =
    approvedDivs.length > 1
      ? strip(approved.children('div:first-child').text()) + strip(otherDivs.text())
      : strip(otherDivs.text());

  let prereqs, coreqs, restrictions, credit_granted_for, also_offered_as, formerly, additional_info;
  [text, prereqs] = extract(text, /Prerequisite: ([^.]+\.)/);
  [text, coreqs] = extract(text, /Corequisite: ([^.]+\.)/);
  // The alternation binds loosely: "Restricted to" matches on its own, gets
  // removed, and leaves restrictions null. Kept from the Ruby.
  [text, restrictions] = extract(text, /(?:Restricted to)|(?:Restriction:) ([^.]+\.)/);
  [text, credit_granted_for] = extract(
    text,
    /Credit (?:(?:only )|(?:will be ))?granted for(?: one of the following)?:? ([^.]+\.)/,
  );
  [text, also_offered_as] = extract(text, /Also offered as:? ([^.]+\.)/);
  [text, formerly] = extract(text, /Formerly:? ([^.]+\.)/);
  [text, additional_info] = extract(text, /Additional information: ([^.]+\.)/);

  let description: string | null = null;
  if (approvedDivs.length > 0) {
    description = strip(approved.children('div:last-child').text()).replace(/\t|\r\n/g, '');
    const info = additional_info ? `${additional_info} ${text}` : text;
    additional_info = strip(info) === '' ? null : strip(info);
  } else if (otherDivs.length > 0) {
    description = strip(text) === '' ? null : strip(text).replace(/\t|\r|\n/g, '');
  }

  return {
    description: description ?? '',
    relationships: {
      prereqs,
      coreqs,
      restrictions,
      credit_granted_for,
      also_offered_as,
      formerly,
      additional_info,
    },
  };
}

/** Sections page: https://app.testudo.umd.edu/soc/{semester}/sections?courseIds=A,B,C */
export function parseSectionsPage(html: string, semester: number): Section[] {
  const $ = cheerio.load(html);
  const sections: Section[] = [];

  $('div.course-sections').each((_, cel) => {
    const course_id = $(cel).attr('id') ?? '';

    $(cel)
      .find('div.section')
      .each((_, sel) => {
        const section = $(sel);

        const instructors = [
          ...new Set(
            section
              .find('span.section-instructors .section-instructor')
              .map((_, p) => strip($(p).text()))
              .get()
              .filter((p) => p !== 'Instructor: TBA')
              .map((p) => p.replace(/\t|\r\n/g, '').replace(/ +/g, ' ')),
          ),
        ];

        const meetings: Meeting[] = section
          .find('div.class-days-container div.row')
          .map((_, mel) => {
            const m = $(mel);
            const start_time = m.find('span.class-start-time').text();
            const end_time = m.find('span.class-end-time').text();
            return {
              days: m.find('span.section-days').text(),
              room: m.find('span.class-room').text(),
              building: m.find('span.building-code').text(),
              classtype: m.find('span.class-type').text(),
              start_time,
              end_time,
              start_seconds: timeToSeconds(start_time),
              end_seconds: timeToSeconds(end_time),
            };
          })
          .get();

        const number = section.find('span.section-id').text().replace(new RegExp(S, 'g'), '');
        // Most sections no longer have a waitlist-count element; the droplet
        // was patched to store "0" for those. Where it's there, the count
        // (labeled Waitlist or Holdfile) now sits between lines of
        // indentation, which the Ruby stored as is; it's stripped here.
        const waitlist = section.find('span.waitlist-count').first();

        sections.push({
          section_id_str: `${course_id}-${number}`,
          course_id,
          semester,
          number,
          seats: section.find('span.total-seats-count').text(),
          open_seats: section.find('span.open-seats-count').text(),
          waitlist: waitlist.length ? strip(waitlist.text()) : '0',
          instructors,
          meetings,
        });
      });
  });

  return sections;
}

/** time_to_int from courses_helpers.rb: "1:00pm" -> 46800; unparseable -> to_i. */
export function timeToSeconds(time: string): number {
  if (time.length === 2) time += toI(time) >= 12 ? 'pm' : 'am';
  // Ruby's DateTime.parse ignores an am/pm that runs into more text, which
  // matters for a few rows where several times got concatenated.
  // Without minutes, DateTime.parse takes "1pm" as a time but "1" as a day.
  const m =
    /(\d{1,2}):(\d{2})\s*(?:(am|pm)(?![a-z\d]))?/i.exec(time) ?? /(\d{1,2})()\s*(am|pm)(?![a-z\d])/i.exec(time);
  if (!m) return toI(time);
  let h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  const ampm = m[3]?.toLowerCase();
  if (ampm === 'pm' && h < 12) h += 12;
  if (ampm === 'am' && h === 12) h = 0;
  return h * 3600 + min * 60;
}
