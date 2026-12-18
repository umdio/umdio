// Parity cases: each one is requested from the droplet and from the Worker,
// and the responses are compared.
//
// `status` is what the droplet returns. `record` reports a case whose droplet
// status differs, so a case that no longer reaches the code it was written
// for gets noticed.
//
// Most cases use semester 202308, because the nightly scrape only rewrites
// the current and next semesters. The cases copied from the access logs use
// the semesters those clients send (202608, 202612, 202701), so they match
// only when the droplet recording and the Worker's data come from the same
// night.
//
// Where the Worker fixes a droplet bug on purpose, the values that change are
// listed in differences.ts.

export interface Case {
  name: string;
  path: string;
  status: number;
  method?: 'GET' | 'HEAD' | 'OPTIONS' | 'POST';
  headers?: Record<string, string>;
  // 'shape' only checks that both bodies are JSON objects with the same
  // top-level keys. Used for routes that proxy the live Umo feed.
  compare?: 'exact' | 'shape';
  // The droplet returns 502 for this request, because the app loads a whole
  // table into Ruby to answer it. It is recorded from the local copy of the
  // droplet, and run.ts never sends it to api.umd.io.
  localOnly?: boolean;
}

const STABLE = '202308';

export const CASES: Case[] = [
  // Root and index routes
  { name: 'root', path: '/', status: 200 },
  { name: 'root-head', path: '/', status: 200, method: 'HEAD' },
  { name: 'root-options', path: '/v1/courses', status: 404, method: 'OPTIONS' },
  { name: 'root-post', path: '/v1/courses', status: 404, method: 'POST' },
  { name: 'root-cors-origin', path: '/v1/courses/semesters', status: 200, headers: { Origin: 'https://example.com' } },
  { name: 'v0-index', path: '/v0', status: 200 },
  { name: 'v1-index', path: '/v1', status: 200 },
  { name: 'v1-spec', path: '/v1/spec.yaml', status: 200 },
  { name: 'unknown-path', path: '/v1/nope', status: 404 },
  { name: 'unknown-path-v2', path: '/v2/courses', status: 404 },
  { name: 'unknown-path-root', path: '/robots.txt', status: 404 },

  // /v1/courses/{id}: the most requested route
  { name: 'v1-course-real', path: '/v1/courses/CMSC216?semester=202608', status: 200 },
  { name: 'v1-course-real-2', path: '/v1/courses/PSYC123?semester=202608', status: 200 },
  { name: 'v1-course-letter-suffix', path: '/v1/courses/ENES102H?semester=202608', status: 200 },
  { name: 'v1-course-stable', path: `/v1/courses/CMSC131?semester=${STABLE}`, status: 200 },
  { name: 'v1-course-lowercase', path: `/v1/courses/cmsc131?semester=${STABLE}`, status: 200 },
  { name: 'v1-course-oldest-semester', path: '/v1/courses/CMSC131?semester=201708', status: 200 },
  { name: 'v1-course-default-semester', path: '/v1/courses/CMSC131', status: 200 },
  { name: 'v1-course-most-recent', path: '/v1/courses/CMSC131?semester=most_recent', status: 200 },
  { name: 'v1-course-most-recent-multi', path: '/v1/courses/CMSC131,CMSC132,ENGL101?semester=most_recent', status: 200 },
  { name: 'v1-course-multi', path: `/v1/courses/CMSC131,CMSC132,MATH140?semester=${STABLE}`, status: 200 },
  { name: 'v1-course-multi-encoded-comma', path: `/v1/courses/CMSC131%2CCMSC132?semester=${STABLE}`, status: 200 },
  { name: 'v1-course-multi-some-missing', path: `/v1/courses/CMSC131,CMSC999?semester=${STABLE}`, status: 200 },
  { name: 'v1-course-multi-none-found', path: `/v1/courses/CMSC998,CMSC999?semester=${STABLE}`, status: 404 },
  {
    name: 'v1-course-multi-20-default-semester',
    path: '/v1/courses/CMSC131,CMSC132,CMSC216,CMSC250,CMSC330,CMSC351,MATH140,MATH141,MATH240,MATH241,STAT400,PSYC100,PSYC123,ENGL101,ECON200,ECON201,BSCI170,CHEM131,PHYS161,EDHD201',
    status: 200,
  },
  { name: 'v1-course-expand', path: `/v1/courses/CMSC131?semester=${STABLE}&expand=sections`, status: 200 },
  { name: 'v1-course-not-found', path: `/v1/courses/CMSC999?semester=${STABLE}`, status: 404 },
  { name: 'v1-course-not-offered-that-semester', path: '/v1/courses/EDHD201?semester=201708', status: 404 },
  { name: 'v1-course-bad-id', path: `/v1/courses/CMSC13?semester=${STABLE}`, status: 400 },
  { name: 'v1-course-bad-id-in-list', path: `/v1/courses/CMSC131,NOPE?semester=${STABLE}`, status: 400 },
  { name: 'v1-course-semester-no-data', path: '/v1/courses/CMSC131?semester=202705', status: 400 },
  { name: 'v1-course-semester-short', path: '/v1/courses/CMSC131?semester=2023', status: 400 },
  { name: 'v1-course-semester-letters', path: '/v1/courses/CMSC131?semester=fall23', status: 400 },
  { name: 'v1-course-semester-empty', path: '/v1/courses/CMSC131?semester=', status: 400 },
  { name: 'v1-course-semester-pipe', path: `/v1/courses/CMSC131?semester=${STABLE}%7Ceq`, status: 500 },

  // /v1/courses/{id}/sections/{n}: second most requested
  { name: 'v1-course-section-real', path: '/v1/courses/CMSC216/sections/0204?semester=202608', status: 200 },
  { name: 'v1-course-section-real-2', path: '/v1/courses/STAT400/sections/0211?semester=202608', status: 200 },
  { name: 'v1-course-section-stable', path: `/v1/courses/CMSC131/sections/0101?semester=${STABLE}`, status: 200 },
  { name: 'v1-course-section-multi', path: `/v1/courses/CMSC131/sections/0101,0102,0103?semester=${STABLE}`, status: 200 },
  { name: 'v1-course-section-lowercase', path: `/v1/courses/cmsc131/sections/0101?semester=${STABLE}`, status: 200 },
  { name: 'v1-course-section-default-semester', path: '/v1/courses/CMSC131/sections/0101', status: 200 },
  { name: 'v1-course-section-not-found', path: `/v1/courses/CMSC131/sections/9999?semester=${STABLE}`, status: 404 },
  { name: 'v1-course-section-bad-number', path: `/v1/courses/CMSC131/sections/01?semester=${STABLE}`, status: 400 },
  { name: 'v1-course-section-bad-course', path: `/v1/courses/CMSC13/sections/0101?semester=${STABLE}`, status: 400 },
  { name: 'v1-course-section-semester-no-data', path: '/v1/courses/CMSC131/sections/0101?semester=202705', status: 400 },

  // /v1/courses/{id}/sections
  { name: 'v1-course-sections', path: `/v1/courses/CMSC131/sections?semester=${STABLE}`, status: 200 },
  { name: 'v1-course-sections-default-semester', path: '/v1/courses/CMSC131/sections', status: 200 },
  { name: 'v1-course-sections-not-found', path: `/v1/courses/CMSC999/sections?semester=${STABLE}`, status: 404 },
  { name: 'v1-course-sections-ignores-per-page', path: `/v1/courses/CMSC131/sections?semester=${STABLE}&per_page=1`, status: 200 },

  // /v1/courses/sections: search, nearly always by course_id
  { name: 'v1-sections-by-course-real', path: '/v1/courses/sections?semester=202701&course_id=CMSC216', status: 200 },
  { name: 'v1-sections-by-course-real-2', path: '/v1/courses/sections?semester=202612&course_id=BSCI170', status: 200 },
  { name: 'v1-sections-by-course-per-page-100', path: `/v1/courses/sections?course_id=MATH140&per_page=100&semester=${STABLE}`, status: 200 },
  { name: 'v1-sections-by-course-stable', path: `/v1/courses/sections?semester=${STABLE}&course_id=CMSC131`, status: 200 },
  { name: 'v1-sections-by-course-page-2', path: `/v1/courses/sections?semester=${STABLE}&course_id=MATH140&per_page=10&page=2`, status: 200 },
  { name: 'v1-sections-by-course-past-end', path: `/v1/courses/sections?semester=${STABLE}&course_id=CMSC131&page=50`, status: 200 },
  { name: 'v1-sections-by-course-default-semester', path: '/v1/courses/sections?course_id=CMSC131', status: 200 },
  { name: 'v1-sections-by-course-lowercase', path: `/v1/courses/sections?semester=${STABLE}&course_id=cmsc131`, status: 200 },
  { name: 'v1-sections-by-course-none', path: `/v1/courses/sections?semester=${STABLE}&course_id=CMSC999`, status: 200 },
  { name: 'v1-sections-by-course-empty', path: `/v1/courses/sections?semester=${STABLE}&course_id=`, status: 200 },
  { name: 'v1-sections-semester-pipe-eq', path: `/v1/courses/sections?semester=${STABLE}%7Ceq&course_id=CMSC131&per_page=100`, status: 200 },
  { name: 'v1-sections-semester-pipe-eq-first', path: `/v1/courses/sections?course_id=CMSC131&semester=${STABLE}%7Ceq&per_page=100`, status: 200 },
  { name: 'v1-sections-semester-pipe-raw', path: `/v1/courses/sections?semester=${STABLE}|eq&course_id=CMSC131`, status: 200 },
  { name: 'v1-sections-semester-pipe-lt', path: `/v1/courses/sections?semester=${STABLE}%7Clt&course_id=CMSC131`, status: 200 },
  { name: 'v1-sections-semester-pipe-bad-op', path: `/v1/courses/sections?semester=${STABLE}%7Cxx&course_id=CMSC131`, status: 400 },
  { name: 'v1-sections-semester-no-data', path: '/v1/courses/sections?semester=202705&course_id=STAT430', status: 400 },
  { name: 'v1-sections-no-course', path: `/v1/courses/sections?page=1&per_page=25&semester=${STABLE}`, status: 200 },
  { name: 'v1-sections-no-params', path: '/v1/courses/sections', status: 200 },
  { name: 'v1-sections-seats-gt', path: `/v1/courses/sections?semester=${STABLE}&course_id=MATH140&open_seats=5%7Cgt`, status: 200 },
  { name: 'v1-sections-seats-leq', path: `/v1/courses/sections?semester=${STABLE}&course_id=MATH140&seats=30%7Cleq`, status: 200 },
  { name: 'v1-sections-seats-neq', path: `/v1/courses/sections?semester=${STABLE}&course_id=MATH140&seats=30%7Cneq&per_page=5`, status: 200 },
  { name: 'v1-sections-full-last-page', path: `/v1/courses/sections?semester=${STABLE}&course_id=CMSC141&per_page=6`, status: 200 },
  { name: 'v1-courses-filter-empty-op', path: `/v1/courses?credits=3%7C&dept_id=CMSC&semester=${STABLE}`, status: 500 },
  { name: 'v1-sections-meeting-filter-ignored', path: `/v1/courses/sections?semester=${STABLE}&course_id=CMSC131&days=MWF`, status: 200 },
  { name: 'v1-sections-meeting-dot-filter-ignored', path: `/v1/courses/sections?semester=${STABLE}&course_id=CMSC131&meetings.building=IRB`, status: 200 },
  { name: 'v1-sections-unknown-param', path: `/v1/courses/sections?semester=${STABLE}&course_id=CMSC131&foo=bar`, status: 200 },
  { name: 'v1-sections-sort-desc', path: `/v1/courses/sections?semester=${STABLE}&course_id=MATH140&sort=-section_id`, status: 200 },
  { name: 'v1-sections-sort-multi', path: `/v1/courses/sections?semester=${STABLE}&course_id=MATH140&sort=open_seats,-number`, status: 200 },
  { name: 'v1-sections-sort-bad-column', path: `/v1/courses/sections?semester=${STABLE}&course_id=MATH140&sort=bogus`, status: 500 },
  { name: 'v1-sections-sort-empty', path: `/v1/courses/sections?semester=${STABLE}&course_id=MATH140&sort=`, status: 500 },
  { name: 'v1-sections-repeated-param', path: `/v1/courses/sections?semester=${STABLE}&course_id=CMSC131&course_id=CMSC132`, status: 200 },
  { name: 'v1-sections-expand-ignored', path: `/v1/courses/sections?semester=${STABLE}&course_id=CMSC131&expand=sections`, status: 200 },

  // Pagination clamping, on a cheap filtered query
  { name: 'page-per-page-0', path: `/v1/courses/sections?semester=${STABLE}&course_id=MATH140&per_page=0`, status: 200 },
  { name: 'page-per-page-1000', path: `/v1/courses/sections?semester=${STABLE}&course_id=MATH140&per_page=1000`, status: 200 },
  { name: 'page-per-page-letters', path: `/v1/courses/sections?semester=${STABLE}&course_id=MATH140&per_page=abc`, status: 200 },
  { name: 'page-0', path: `/v1/courses/sections?semester=${STABLE}&course_id=MATH140&per_page=5&page=0`, status: 200 },
  { name: 'page-negative', path: `/v1/courses/sections?semester=${STABLE}&course_id=MATH140&per_page=5&page=-3`, status: 200 },
  { name: 'page-exact-end', path: `/v1/courses/sections?semester=${STABLE}&course_id=CMSC131&per_page=1&page=3`, status: 200 },

  // /v1/courses/sections/{id}
  { name: 'v1-section-id', path: `/v1/courses/sections/CMSC131-0101?semester=${STABLE}`, status: 200 },
  { name: 'v1-section-id-default-semester', path: '/v1/courses/sections/BIOE689N-0101', status: 200 },
  { name: 'v1-section-id-real', path: '/v1/courses/sections/BIOE689N-0101?semester=202608', status: 200 },
  {
    name: 'v1-section-id-multi-encoded',
    path: '/v1/courses/sections/ENME737-0101%2CENME737-RE01%2CENME737-ER01%2CENME743-0101%2CENME744-DE01%2CENME744-0101%2CENME753-0101%2CENME808Q-0101%2CENME808X-0101%2CENME808X-ME01?semester=202608',
    status: 200,
  },
  { name: 'v1-section-id-multi', path: `/v1/courses/sections/CMSC131-0101,CMSC131-0102,CMSC132-0101?semester=${STABLE}`, status: 200 },
  { name: 'v1-section-id-lowercase', path: `/v1/courses/sections/cmsc131-0101?semester=${STABLE}`, status: 200 },
  { name: 'v1-section-id-not-found', path: `/v1/courses/sections/CMSC131-9999?semester=${STABLE}`, status: 200 },
  { name: 'v1-section-id-bad', path: `/v1/courses/sections/CMSC131?semester=${STABLE}`, status: 400 },
  { name: 'v1-section-id-bad-in-list', path: `/v1/courses/sections/CMSC131-0101,CMSC131-01?semester=${STABLE}`, status: 400 },

  // /v1/courses: paginated list
  { name: 'v1-courses-dept-real', path: '/v1/courses?dept_id=BIOE&semester=202608&per_page=100', status: 200 },
  { name: 'v1-courses-dept-real-page', path: '/v1/courses?dept_id=ENME&semester=202608&per_page=100&page=1', status: 200 },
  { name: 'v1-courses-dept-stable', path: `/v1/courses?dept_id=CMSC&semester=${STABLE}&per_page=100`, status: 200 },
  { name: 'v1-courses-dept-page-2', path: `/v1/courses?dept_id=CMSC&semester=${STABLE}&per_page=30&page=2`, status: 200 },
  { name: 'v1-courses-dept-lowercase', path: `/v1/courses?dept_id=cmsc&semester=${STABLE}&per_page=5`, status: 200 },
  { name: 'v1-courses-dept-none', path: `/v1/courses?dept_id=ZZZZ&semester=${STABLE}`, status: 200 },
  { name: 'v1-courses-dept-semester-no-data', path: '/v1/courses?semester=202808&dept_id=EDHD&page=1&per_page=100', status: 400 },
  { name: 'v1-courses-no-params', path: '/v1/courses', status: 200 },
  { name: 'v1-courses-per-page-5', path: '/v1/courses?per_page=5', status: 200 },
  { name: 'v1-courses-page-semester', path: `/v1/courses?page=3&per_page=100&semester=${STABLE}`, status: 200 },
  { name: 'v1-courses-page-default-semester', path: '/v1/courses?page=2&per_page=100', status: 200 },
  { name: 'v1-courses-expand', path: `/v1/courses?dept_id=CMSC&semester=${STABLE}&per_page=3&expand=sections`, status: 200 },
  { name: 'v1-courses-expand-other-value', path: `/v1/courses?dept_id=CMSC&semester=${STABLE}&per_page=3&expand=yes`, status: 200 },
  { name: 'v1-courses-most-recent', path: '/v1/courses?semester=most_recent&dept_id=CMSC&per_page=10', status: 200 },
  { name: 'v1-courses-most-recent-page-2', path: '/v1/courses?semester=most_recent&dept_id=CMSC&per_page=10&page=2', status: 200 },
  { name: 'v1-courses-gen-ed', path: `/v1/courses?gen_ed=DSHS&semester=${STABLE}&per_page=10`, status: 200 },
  { name: 'v1-courses-gen-ed-neq', path: `/v1/courses?gen_ed=DSHS%7Cneq&dept_id=PSYC&semester=${STABLE}&per_page=10`, status: 200 },
  { name: 'v1-courses-gen-ed-real', path: '/v1/courses?gen_ed=DSNL&page=1&per_page=100', status: 200 },
  { name: 'v1-courses-credits', path: `/v1/courses?credits=4&dept_id=CMSC&semester=${STABLE}`, status: 200 },
  { name: 'v1-courses-credits-gt', path: `/v1/courses?credits=3%7Cgt&dept_id=CMSC&semester=${STABLE}`, status: 200 },
  { name: 'v1-courses-credits-neq', path: `/v1/courses?credits=3%7Cneq&dept_id=CMSC&semester=${STABLE}&per_page=10`, status: 200 },
  { name: 'v1-courses-credits-bad-op', path: `/v1/courses?credits=3%7Cfoo&dept_id=CMSC&semester=${STABLE}`, status: 400 },
  // Spans several semesters, so it sorts on semester too: rows tied on course_id come back in no fixed order.
  { name: 'v1-courses-semester-geq', path: `/v1/courses?semester=202608%7Cgeq&dept_id=CMSC&per_page=10&sort=course_id,semester`, status: 200 },
  { name: 'v1-courses-semester-lt', path: `/v1/courses?semester=201801%7Clt&dept_id=CMSC&per_page=10`, status: 200 },
  { name: 'v1-courses-sort-desc', path: `/v1/courses?dept_id=CMSC&semester=${STABLE}&per_page=10&sort=-course_id`, status: 200 },
  { name: 'v1-courses-sort-multi', path: `/v1/courses?dept_id=CMSC&semester=${STABLE}&per_page=10&sort=credits,-name`, status: 200 },
  { name: 'v1-courses-sort-empty', path: `/v1/courses?dept_id=CMSC&semester=${STABLE}&per_page=10&sort=`, status: 200 },
  { name: 'v1-courses-sort-bad-column', path: `/v1/courses?dept_id=CMSC&semester=${STABLE}&sort=bogus`, status: 500 },
  // Sinatra's error page is text/plain when the User-Agent mentions curl, HTML otherwise.
  { name: 'v1-courses-sort-bad-column-curl', path: `/v1/courses?dept_id=CMSC&semester=${STABLE}&sort=bogus`, status: 500, headers: { 'User-Agent': 'curl/8.7.1' } },
  { name: 'v1-courses-course-id-not-a-filter', path: `/v1/courses?course_id=CMSC131&semester=${STABLE}&per_page=3`, status: 200 },

  // /v1/courses listing routes
  { name: 'v1-semesters', path: '/v1/courses/semesters', status: 200 },
  { name: 'v1-departments', path: '/v1/courses/departments', status: 200 },
  { name: 'v1-list-semester', path: `/v1/courses/list?semester=${STABLE}`, status: 200 },
  { name: 'v1-list-real', path: '/v1/courses/list?semester=202608', status: 200 },
  { name: 'v1-list-default-semester', path: '/v1/courses/list', status: 200 },
  { name: 'v1-list-semester-no-data', path: '/v1/courses/list?semester=202705', status: 400 },

  // v0 courses
  { name: 'v0-courses-dept-real', path: '/v0/courses?dept_id=XPER&semester=202608&page=1&per_page=100', status: 200 },
  { name: 'v0-courses-dept-stable', path: `/v0/courses?dept_id=CMSC&semester=${STABLE}&page=1&per_page=100`, status: 200 },
  { name: 'v0-courses-dept-page-2', path: `/v0/courses?dept_id=cmsc&semester=${STABLE}&page=2&per_page=30`, status: 200 },
  { name: 'v0-courses-semester-no-data', path: '/v0/courses?dept_id=XPER&semester=202708&page=1&per_page=100', status: 400 },
  { name: 'v0-courses-no-params', path: '/v0/courses', status: 200 },
  { name: 'v0-courses-expand', path: `/v0/courses?expand=sections&page=2&semester=${STABLE}`, status: 200 },
  { name: 'v0-courses-course-id', path: `/v0/courses?course_id=CMSC131&semester=${STABLE}`, status: 200 },
  { name: 'v0-courses-name', path: `/v0/courses?name=Object-Oriented%20Programming%20I&semester=${STABLE}`, status: 200 },
  { name: 'v0-courses-credits-lt-key', path: `/v0/courses?dept_id=CMSC&semester=${STABLE}&credits<3`, status: 200 },
  { name: 'v0-courses-credits-geq-key', path: `/v0/courses?dept_id=CMSC&semester=${STABLE}&credits>=4`, status: 200 },
  { name: 'v0-courses-credits-neq-key', path: `/v0/courses?dept_id=CMSC&semester=${STABLE}&credits!=3`, status: 200 },
  { name: 'v0-courses-malformed', path: `/v0/courses?dept_id=CMSC&semester=${STABLE}&credits`, status: 400 },
  { name: 'v0-courses-semester-pipe', path: `/v0/courses?dept_id=CMSC&semester=${STABLE}%7Ceq`, status: 500 },
  { name: 'v0-courses-sort', path: `/v0/courses?dept_id=CMSC&semester=${STABLE}&sort=-course_id&per_page=5`, status: 200 },
  { name: 'v0-course', path: `/v0/courses/CMSC131?semester=${STABLE}`, status: 200 },
  { name: 'v0-course-default-semester', path: '/v0/courses/CMSC131', status: 200 },
  { name: 'v0-course-multi', path: `/v0/courses/CMSC131,CMSC132?semester=${STABLE}`, status: 200 },
  { name: 'v0-course-expand', path: `/v0/courses/CMSC131?semester=${STABLE}&expand=sections`, status: 200 },
  { name: 'v0-course-not-found', path: `/v0/courses/CMSC999?semester=${STABLE}`, status: 404 },
  { name: 'v0-course-bad-id', path: `/v0/courses/CMSC1?semester=${STABLE}`, status: 400 },
  { name: 'v0-course-most-recent', path: '/v0/courses/CMSC131?semester=most_recent', status: 500 },
  { name: 'v0-course-section', path: `/v0/courses/CMSC131/sections/0101?semester=${STABLE}`, status: 200 },
  { name: 'v0-course-section-multi', path: `/v0/courses/CMSC131/sections/0101,0102?semester=${STABLE}`, status: 200 },
  { name: 'v0-course-section-not-found', path: `/v0/courses/CMSC131/sections/9999?semester=${STABLE}`, status: 404 },
  { name: 'v0-course-section-bad-number', path: `/v0/courses/CMSC131/sections/1?semester=${STABLE}`, status: 400 },
  { name: 'v0-course-sections', path: `/v0/courses/CMSC131/sections?semester=${STABLE}`, status: 200 },
  { name: 'v0-course-sections-not-found', path: `/v0/courses/CMSC999/sections?semester=${STABLE}`, status: 404 },
  { name: 'v0-section-id-real', path: '/v0/courses/sections/ENCO099-0101', status: 200 },
  {
    name: 'v0-section-id-multi-real',
    path: '/v0/courses/sections/BMIN210-0101,BMIN210-0201,BMIN305-0101,BMIN345-0101,BMIN355-0101,BMIN355-0201,BMIN375-0101,BMIN395-0101,BMIN395-0201',
    status: 200,
  },
  { name: 'v0-section-id-stable', path: `/v0/courses/sections/CMSC131-0101?semester=${STABLE}`, status: 200 },
  { name: 'v0-section-id-multi-stable', path: `/v0/courses/sections/CMSC131-0101,CMSC131-0102?semester=${STABLE}`, status: 200 },
  { name: 'v0-section-id-not-found', path: `/v0/courses/sections/CMSC131-9999?semester=${STABLE}`, status: 200 },
  { name: 'v0-section-id-bad', path: `/v0/courses/sections/CMSC131?semester=${STABLE}`, status: 400 },
  { name: 'v0-sections-malformed', path: '/v0/courses/sections?start_time&gt', status: 400 },
  { name: 'v0-sections-by-course', path: `/v0/courses/sections?course_id=CMSC131&semester=${STABLE}`, status: 200, localOnly: true },
  { name: 'v0-sections-by-course-paged', path: `/v0/courses/sections?course_id=MATH140&semester=${STABLE}&per_page=5&page=2`, status: 200, localOnly: true },
  { name: 'v0-sections-by-section-id', path: `/v0/courses/sections?section_id=CMSC131-0101&semester=${STABLE}`, status: 200, localOnly: true },
  { name: 'v0-sections-seats-key', path: `/v0/courses/sections?course_id=MATH140&semester=${STABLE}&seats>=28`, status: 200, localOnly: true },
  { name: 'v0-sections-meeting-filter', path: `/v0/courses/sections?course_id=CMSC131&semester=${STABLE}&days=MWF`, status: 200, localOnly: true },
  { name: 'v0-sections-meeting-dot-filter', path: `/v0/courses/sections?course_id=CMSC131&semester=${STABLE}&meetings.building=IRB`, status: 200, localOnly: true },
  { name: 'v0-sections-none', path: `/v0/courses/sections?course_id=CMSC999&semester=${STABLE}`, status: 200, localOnly: true },
  { name: 'v0-sections-default-semester', path: '/v0/courses/sections?course_id=CMSC131', status: 200, localOnly: true },
  { name: 'v0-semesters', path: '/v0/courses/semesters', status: 200 },
  { name: 'v0-departments', path: '/v0/courses/departments', status: 200 },
  { name: 'v0-list', path: `/v0/courses/list?semester=${STABLE}`, status: 200 },
  { name: 'v0-list-default-semester', path: '/v0/courses/list', status: 200 },
  { name: 'v0-list-semester-no-data', path: '/v0/courses/list?semester=202705', status: 400 },

  // Professors
  { name: 'v1-professors-by-course-real', path: '/v1/professors?course_id=CMSC216', status: 200 },
  { name: 'v1-professors-by-course-lowercase', path: '/v1/professors?course_id=cmsc131', status: 200 },
  { name: 'v1-professors-by-course-alias', path: '/v1/professors?course=CMSC131', status: 200 },
  { name: 'v1-professors-by-courses-alias', path: '/v1/professors?courses=CMSC131', status: 200 },
  { name: 'v1-professors-by-course-none', path: '/v1/professors?course_id=WGSS898', status: 404 },
  { name: 'v1-professors-by-course-semester', path: `/v1/professors?course_id=CMSC131&semester=${STABLE}`, status: 200 },
  { name: 'v1-professors-by-course-name', path: '/v1/professors?course_id=CMSC131&name=Nelson%20Padua-Perez', status: 200 },
  { name: 'v1-professors-by-semester-paged', path: '/v1/professors?semester=202608&per_page=100&page=1', status: 200 },
  { name: 'v1-professors-no-params', path: '/v1/professors', status: 200 },
  { name: 'v1-professors-by-name', path: '/v1/professors?name=Nelson%20Padua-Perez', status: 200, localOnly: true },
  { name: 'v1-professors-by-name-none', path: '/v1/professors?name=Nobody%20Here', status: 404, localOnly: true },
  { name: 'v1-professors-paged', path: '/v1/professors?per_page=100&page=2', status: 200 },
  { name: 'v1-professors-per-page-1', path: '/v1/professors?per_page=1', status: 200 },
  { name: 'v1-professors-sort-desc', path: '/v1/professors?course_id=CMSC131&sort=-name', status: 200 },
  { name: 'v0-professors-by-name', path: '/v0/professors?name=Nelson%20Padua-Perez&semester=202308', status: 200 },
  { name: 'v0-professors-by-name-none', path: '/v0/professors?name=Jason%20Filippou', status: 404 },
  { name: 'v0-professors-by-course', path: `/v0/professors?courses=CMSC131&semester=${STABLE}`, status: 200 },
  { name: 'v0-professors-semester', path: '/v0/professors?semester=201801', status: 200 },
  { name: 'v0-professors-departments', path: `/v0/professors?departments=ENGL&semester=${STABLE}`, status: 500 },
  { name: 'v0-professors-semester-no-data', path: '/v0/professors?semester=202705', status: 400 },

  // Map
  { name: 'v1-map', path: '/v1/map', status: 200 },
  { name: 'v1-map-buildings', path: '/v1/map/buildings', status: 200 },
  { name: 'v1-map-building', path: '/v1/map/buildings/D106', status: 200 },
  { name: 'v1-map-building-by-code', path: '/v1/map/buildings/AVW', status: 200 },
  { name: 'v1-map-building-lowercase', path: '/v1/map/buildings/avw', status: 200 },
  { name: 'v1-map-building-multi', path: '/v1/map/buildings/AVW,429,163', status: 200 },
  { name: 'v1-map-building-not-found', path: '/v1/map/buildings/ZZZZ', status: 404 },
  { name: 'v1-map-building-bad-id', path: '/v1/map/buildings/AB', status: 400 },
  { name: 'v0-map', path: '/v0/map', status: 200 },
  { name: 'v0-map-buildings', path: '/v0/map/buildings', status: 200 },
  { name: 'v0-map-building', path: '/v0/map/buildings/AVW', status: 200 },
  { name: 'v0-map-building-not-found', path: '/v0/map/buildings/ZZZZ', status: 404 },
  { name: 'v2-map-wildcard', path: '/v2/map', status: 200 },
  { name: 'v9-map-wildcard-buildings', path: '/v9/map/buildings/AVW', status: 200 },

  // Majors
  { name: 'v1-majors', path: '/v1/majors', status: 200 },
  { name: 'v1-majors-list', path: '/v1/majors/list', status: 200 },
  { name: 'v0-majors', path: '/v0/majors', status: 200 },

  // Bus: stored routes, stops and schedules
  { name: 'v1-bus', path: '/v1/bus', status: 200 },
  { name: 'v1-bus-routes', path: '/v1/bus/routes', status: 200 },
  { name: 'v1-bus-route', path: '/v1/bus/routes/104', status: 200 },
  { name: 'v1-bus-route-multi', path: '/v1/bus/routes/104,109', status: 200 },
  { name: 'v1-bus-route-bad', path: '/v1/bus/routes/999', status: 400 },
  { name: 'v1-bus-route-schedules', path: '/v1/bus/routes/118/schedules', status: 200 },
  { name: 'v1-bus-route-schedules-bad', path: '/v1/bus/routes/999/schedules', status: 400 },
  { name: 'v1-bus-stops', path: '/v1/bus/stops', status: 200 },
  { name: 'v1-bus-stop', path: '/v1/bus/stops/stamsu_d', status: 200 },
  { name: 'v1-bus-stop-bad', path: '/v1/bus/stops/nope', status: 400 },
  { name: 'v0-bus', path: '/v0/bus', status: 200 },
  { name: 'v0-bus-routes', path: '/v0/bus/routes', status: 200 },
  { name: 'v0-bus-route', path: '/v0/bus/routes/109', status: 200 },
  { name: 'v0-bus-route-multi', path: '/v0/bus/routes/109,115', status: 200 },
  { name: 'v0-bus-route-bad', path: '/v0/bus/routes/999', status: 400 },
  { name: 'v0-bus-route-schedules', path: '/v0/bus/routes/118/schedules', status: 200 },
  { name: 'v0-bus-stops', path: '/v0/bus/stops', status: 200 },
  { name: 'v0-bus-stop', path: '/v0/bus/stops/stamsu_d', status: 200 },
  { name: 'v0-bus-stop-bad', path: '/v0/bus/stops/nope', status: 400 },

  // Bus: live Umo feed
  { name: 'v1-bus-arrivals', path: '/v1/bus/routes/104/arrivals/regdrgar_d', status: 200, compare: 'shape' },
  { name: 'v1-bus-arrivals-bad-stop', path: '/v1/bus/routes/104/arrivals/nope', status: 400 },
  { name: 'v1-bus-arrivals-bad-route', path: '/v1/bus/routes/999/arrivals/regdrgar_d', status: 400 },
  { name: 'v1-bus-route-locations', path: '/v1/bus/routes/104/locations', status: 200, compare: 'shape' },
  { name: 'v1-bus-route-locations-bad', path: '/v1/bus/routes/999/locations', status: 400 },
  { name: 'v1-bus-locations', path: '/v1/bus/locations', status: 200, compare: 'shape' },
  { name: 'v0-bus-arrivals', path: '/v0/bus/routes/104/arrivals/regdrgar_d', status: 200, compare: 'shape' },
  { name: 'v0-bus-arrivals-bad-stop', path: '/v0/bus/routes/701/arrivals/greefaye', status: 400 },
  { name: 'v0-bus-route-locations', path: '/v0/bus/routes/104/locations', status: 200, compare: 'shape' },
  { name: 'v0-bus-locations', path: '/v0/bus/locations', status: 200, compare: 'shape' },
];
