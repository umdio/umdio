import { fetchText, mapLimit } from '../http.ts';
import { parseDepartmentList, parseDepartmentPage, parseSectionsPage, type Course, type Section } from './parse.ts';

const SOC = 'https://app.testudo.umd.edu/soc';
const CONCURRENCY = 4;
// Course ids per sections request, as in the Ruby scraper.
const SECTIONS_PER_REQUEST = 200;

/**
 * Scrapes every course and section Testudo lists for a semester. Throws
 * rather than returning a partial semester, since the sync deletes whatever
 * the scrape doesn't contain.
 */
export async function scrapeSemester(semester: number): Promise<{ courses: Course[]; sections: Section[] }> {
  const depts = parseDepartmentList(await fetchText(`${SOC}/${semester}`));
  if (!depts.length) throw new Error(`Testudo lists no departments for ${semester}`);

  let done = 0;
  const courses = (
    await mapLimit(depts, CONCURRENCY, async (dept) => {
      const found = parseDepartmentPage(await fetchText(`${SOC}/${semester}/${dept}`), semester, dept);
      // Testudo only lists departments that have courses that term, so an
      // empty page means the page didn't load properly.
      if (!found.length) throw new Error(`${semester} ${dept}: department page has no courses`);
      if (++done % 25 === 0 || done === depts.length) console.log(`${semester}: ${done}/${depts.length} departments`);
      return found;
    })
  ).flat();

  const ids = [...new Set(courses.map((c) => c.course_id))];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += SECTIONS_PER_REQUEST) chunks.push(ids.slice(i, i + SECTIONS_PER_REQUEST));

  done = 0;
  const sections = (
    await mapLimit(chunks, CONCURRENCY, async (chunk) => {
      const html = await fetchText(`${SOC}/${semester}/sections?courseIds=${chunk.join(',')}`);
      // Some courses have no sections, but a whole page of them with none
      // means the page didn't load properly.
      if (!html.includes('course-sections')) throw new Error(`${semester}: sections page for ${chunk[0]}.. has no sections`);
      const found = parseSectionsPage(html, semester);
      if (++done % 5 === 0 || done === chunks.length) console.log(`${semester}: ${done}/${chunks.length} section pages`);
      return found;
    })
  ).flat();

  console.log(`${semester}: ${courses.length} courses, ${sections.length} sections`);
  return { courses, sections };
}
