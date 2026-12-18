// Undergraduate majors from the admissions site's program list. The Ruby
// scraper read the old majors page; the list moved to admissions.umd.edu,
// whose page fills it in from a GraphQL request. That request carries a
// read-only token embedded in the page's script, which we read each run so a
// rotated token doesn't break the scrape.
//
// The new list has one entry per major where the old page listed each
// specialization separately ("Biological Sciences: Microbiology"), so those
// rows go away. Names and colleges write "and" where the site writes "&",
// as the old page did, so the ids of majors that didn't change stay the same.

import type { Db, Stmt, Value } from './db.ts';
import { fetchJson, fetchText } from './http.ts';
import { planReplace } from './tables.ts';

const SITE = 'https://admissions.umd.edu';

const QUERY = `{
  programsEntries(orderBy: "title") {
    ... on programs_default_Entry {
      title
      link: commonLink
      types: categoryProgramTypeMultiple { title }
      colleges: categoryProgramCollegesSchoolsMultiple { title }
      availability: programsAvailability(label: true)
      availabilityKey: programsAvailability(label: false)
    }
  }
}`;

export interface Program {
  title: string;
  link: string | null;
  types: { title: string }[];
  colleges: { title: string }[];
  availability: string | null;
  availabilityKey: string | null;
}

const and = (s: string) => s.replace(/\s*&\s*/g, ' and ').trim();

export function majorRows(programs: Program[]): Record<string, Value>[] {
  return programs
    .filter((p) => p.types.some((t) => t.title === 'Major'))
    .map((p) => {
      const name = and(p.title);
      // "College of Arts & Humanities (ARHU)" -> "College of Arts and Humanities"
      let college: string | null = p.colleges.map((c) => and(c.title).replace(/\s*\([A-Z]+\)$/, '')).join('; ') || null;
      if (college && p.availabilityKey && p.availabilityKey !== 'all' && p.availability) {
        college += ` (${p.availability} location only)`;
      }
      return { major_id: name.toUpperCase().replace(/[^A-Z0-9]/g, ''), name, college, url: p.link || null };
    });
}

/** The bearer token the program list page sends with its GraphQL request. */
async function token(): Promise<string> {
  const script = await fetchText(`${SITE}/programs.js`);
  const m = script.match(/Bearer ([\w-]+)/);
  if (!m) throw new Error(`${SITE}/programs.js no longer has a GraphQL token`);
  return m[1];
}

export async function planMajors(db: Db): Promise<Stmt[]> {
  const res = await fetchJson<{ data?: { programsEntries: Program[] }; errors?: unknown }>(`${SITE}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${await token()}` },
    body: JSON.stringify({ query: QUERY }),
  });
  if (!res.data) throw new Error(`GraphQL error: ${JSON.stringify(res.errors)}`);
  return planReplace(db, 'majors', majorRows(res.data.programsEntries), { pid: true });
}
