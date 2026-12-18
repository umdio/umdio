// The places where the Worker answers differently from the droplet on
// purpose: droplet bugs that the Worker fixes, and a few known differences
// that come from the move off Postgres. Every response still has to match the
// droplet's status, headers, JSON keys and value types. Values are compared
// everywhere except at the places listed here.
//
// Add an entry here when the Worker fixes another droplet bug or knowingly
// answers differently, so the next maintainers can see every way the new API
// differs from the old one.

export interface Difference {
  id: string;
  // What the droplet does, and what the Worker does instead.
  description: string;
  // Which requests it applies to, matched against the request path and
  // query. An entry without a path describes a fix that no case reaches.
  path?: RegExp;
  method?: 'GET' | 'HEAD' | 'OPTIONS' | 'POST';
  // Only applies when the droplet's recorded status is one of these.
  dropletStatus?: number[];
  // Headers whose values aren't compared. If the droplet sends one, the
  // Worker must send it too, and the Worker may send one the droplet doesn't.
  headers?: string[];
  // JSON locations whose values aren't compared, written as paths from the
  // body's root, with [*] for any list index: '$[*].sections'. Keys and
  // types inside them are still compared.
  json?: string[];
  // Compare Link, X-Next-Page and X-Prev-Page after decoding them.
  decodeUrls?: boolean;
  // What the Worker returns instead of what the droplet returns. A header
  // set to null must not be sent. When the status differs from the
  // droplet's and no body is given, the body isn't compared.
  response?: {
    status?: number;
    headers?: Record<string, string | null>;
    body?: string;
  };
}

const JSON_HEADERS = {
  'content-type': 'application/json',
  'cache-control': 'public, max-age=86400',
  'x-content-type-options': 'nosniff',
};

// The Worker's headers on a 400 or 404. See errors-not-cached.
const ERROR_HEADERS = { ...JSON_HEADERS, 'cache-control': 'no-store' };

const MALFORMED = '{"error_code":400,"message":"Malformed parameters"}';

export const DIFFERENCES: Difference[] = [
  {
    id: 'cors-on-errors',
    description:
      'nginx on the droplet adds the CORS headers with add_header but without `always`, so they are only sent on ' +
      'GET responses with a 2xx or 3xx status. Browsers then cannot read error bodies. The Worker sends them on ' +
      'every response.',
    path: /./,
    response: {
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET',
        'access-control-allow-headers': 'DNT,User-Agent,X-Requested-With,If-Modified-Since,Cache-Control,Content-Type,Range',
        'access-control-expose-headers': 'Content-Length,Content-Range',
      },
    },
  },
  {
    id: 'spec-cors-header-twice',
    description:
      'On the droplet, /v1/spec.yaml sends Access-Control-Allow-Origin twice, once from the app and once from ' +
      'nginx, and browsers reject "*, *". The Worker sends it once.',
    path: /^\/v1\/spec\.yaml$/,
    response: { headers: { 'access-control-allow-origin': '*' } },
  },
  {
    id: 'course-sections-always-empty',
    description:
      'On the droplet, /v1/courses/{ids} always returns "sections": []. find_courses_v1 reads the semester with a ' +
      'string key from a hash with symbol keys, gets nil, and looks up sections with no semester. The Worker returns ' +
      "the course's sections: their IDs, or the full sections with expand=sections.",
    path: /^\/v1\/courses\/(?!sections|semesters|departments|list)[^/?]+(\?|$)/,
    json: ['$[*].sections'],
  },
  {
    id: 'total-count-is-table-size',
    description:
      'On the droplet, X-Total-Count is the number of rows in the whole table (courses, sections or professors), ' +
      'whatever the filters. The Worker returns the number of rows that match the query.',
    path: /^\/v[01]\/(courses|courses\/sections|professors)(\?|$)/,
    headers: ['x-total-count'],
  },
  {
    id: 'total-count-prev-link-past-end',
    description:
      'Follows from total-count-is-table-size. When the requested page is past the last result, the droplet points ' +
      'the previous-page link at the last page of the whole table. The Worker points it at the last page of the results.',
    path: /^\/v1\/courses\/sections\?semester=202308&course_id=CMSC131&page=50$/,
    headers: ['link', 'x-prev-page'],
  },
  {
    id: 'next-link-on-full-last-page',
    description:
      'The droplet sends a next-page link whenever a page is full, including a full last page. The Worker sends it ' +
      'only when rows remain after this page.',
    path: /^\/v1\/courses\/sections\?semester=202308&course_id=CMSC141&per_page=6$/,
    response: { headers: { link: null, 'x-next-page': null } },
  },
  {
    id: 'pagination-on-unfiltered-lists',
    description:
      'On the droplet, /v1/professors, /v1/courses/sections and /v0/courses/sections with no filters return a page ' +
      'without pagination headers, because the code returns before setting them. The Worker sends X-Total-Count and ' +
      'the page links on every paginated list.',
    path: /^\/v1\/professors(\?(page|per_page)=[^&]*(&(page|per_page)=[^&]*)?)?$/,
    headers: ['x-total-count', 'link', 'x-next-page', 'x-prev-page'],
  },
  {
    id: 'pagination-urls-encoded',
    description:
      'The droplet builds pagination links from the decoded query, so a value containing &, # or a space gives a ' +
      'broken link. The Worker URL-encodes every key and value, so | and , also appear as %7C and %2C. The links ' +
      'are compared after decoding.',
    path: /[?&][^=]*=[^&]*(\||%7C|,)/i,
    decodeUrls: true,
  },
  {
    id: 'neq-means-equal',
    description:
      'On the droplet, v1 `field=value|neq` and v0 `field!=value` return rows equal to the value: Sequel.~ wraps the ' +
      '!= condition and negates it back to equality. openapi.yaml documents neq as not-equal, and the Worker ' +
      'returns rows not equal to the value.',
    path: /%7Cneq|\|neq|!=/i,
    json: ['$'],
    headers: ['link', 'x-next-page'],
  },
  {
    id: 'malformed-parameters-500',
    description:
      'On the droplet, these requests reach Postgres, which raises, and the app returns a 500 debug page: an unknown ' +
      'sort column, `sort=` (which sorts by a pid column sections does not have), a non-integer value for an integer ' +
      'column such as a | semester on routes that compare it as an integer, a page number past bigint, and a filter ' +
      'with nothing after the | (a NoMethodError in Ruby). The Worker returns a 400.',
    path: /sort=bogus|\/sections\?.*sort=($|&)|^\/v1\/courses\/CMSC131\?semester=202308%7Ceq$|^\/v0\/courses\?dept_id=CMSC&semester=202308%7Ceq$|credits=3%7C&/,
    response: { status: 400, headers: ERROR_HEADERS, body: MALFORMED },
  },
  {
    id: 'v0-most-recent-500',
    description:
      'v0 never supported semester=most_recent. On the droplet it gets past check_semester and fails on the ' +
      'integer cast in Postgres with a 500. The Worker also lets it past the semester check, then returns a 400 ' +
      'for a non-integer semester, like any other malformed parameter.',
    path: /^\/v0\/.*semester=most_recent/,
    response: { status: 400, headers: ERROR_HEADERS, body: MALFORMED },
  },
  {
    id: 'waitlist-whitespace',
    description:
      'Testudo pads section waitlist counts with newlines and indentation, and the Ruby scraper stored them as they ' +
      'were, so the droplet can return "\\n          \\n   1\\n   ". The TypeScript scraper strips the whitespace and ' +
      'stores "1". Sections with no count are "0" on both. Rows loaded from the dump keep the padding until the ' +
      'scraper rewrites them, so this only shows against scraped data.',
    path: /\/courses\/|expand=sections/,
    json: ['$[*].waitlist', '$[*][*].waitlist', '$[*].sections[*].waitlist'],
  },
  {
    id: 'v0-professors-department-filter',
    description:
      'On the droplet, v0 /professors?departments= or dept_id= filters sections on a dept_id column that does not ' +
      "exist, so it always returns a 500. The Worker filters on the first four characters of the section's course_id.",
    path: /^\/v0\/professors\?(.*&)?(departments|dept_id)=/,
    response: { status: 200, headers: JSON_HEADERS },
    headers: ['x-total-count', 'link', 'x-next-page'],
  },
  {
    id: 'errors-not-cached',
    description:
      'The droplet sends the route\'s usual Cache-Control on 400 and 404 responses, so clients and proxies kept an ' +
      'error such as "We don\'t have data for this semester!" for a day, past the scrape that loaded the data. The ' +
      'Worker sends Cache-Control: no-store on every 400 and 404.',
    path: /./,
    dropletStatus: [400, 404],
    response: { headers: { 'cache-control': 'no-store' } },
  },
  {
    id: 'cors-preflight',
    description:
      'The droplet answers OPTIONS with a 404, so browsers fail the CORS preflight they send before a cross-origin ' +
      'GET with a header like Cache-Control, and those requests never worked. The Worker answers OPTIONS with a 204, ' +
      'the CORS headers and Access-Control-Max-Age: 86400, and no body.',
    method: 'OPTIONS',
    path: /./,
    response: {
      status: 204,
      headers: {
        ...JSON_HEADERS,
        'content-type': null,
        'access-control-max-age': '86400',
        'x-cascade': null,
        'x-frame-options': null,
        'x-xss-protection': null,
      },
      body: '',
    },
  },
  {
    id: 'sinatra-404-page',
    description:
      "The droplet answers methods other than GET, HEAD and OPTIONS with Sinatra's development-mode HTML 404 page. " +
      'The Worker returns the same JSON 404 as for an unknown path.',
    method: 'POST',
    path: /./,
    response: {
      headers: { ...ERROR_HEADERS, 'x-cascade': null, 'x-frame-options': null, 'x-xss-protection': null },
      body: '{"error_code":404,"message":"We couldn\'t find what you\'re looking for. Please see the docs for more information.","docs":"https://beta.umd.io/"}',
    },
  },
  {
    id: 'whole-table-loads-time-out',
    description:
      'On the droplet, /v0/courses/sections and /v1/professors?name=... without course_id or semester return 502. ' +
      'The app loads every meeting, or every section, into Ruby to build the query, and nginx gives up first. The ' +
      'Worker answers them. Their cases are recorded from the local copy of the droplet, which has the memory to ' +
      'answer, and are never sent to api.umd.io.',
    path: /^\/v0\/courses\/sections\?|^\/v1\/professors\?name=/,
  },
  {
    id: 'error-500-debug-page',
    description:
      "When a query fails, the droplet returns Sinatra's debug page with a Ruby backtrace. The Worker returns " +
      '{"error_code":500,"message":"Something went wrong on our end."} with Cache-Control: no-store and logs the ' +
      'error. After the fixes above, no case gets a 500 from the Worker.',
  },
  {
    id: 'null-list-500',
    description:
      'On the droplet, a course with a null gen_ed or a bus route with null paths gives a 500. The Worker renders ' +
      'them as []. No row in the current data has either.',
  },
  {
    id: 'text-sort-collation',
    description:
      'A known difference, not a fix. Postgres on the droplet sorts text in en_US order, which ignores case, spaces ' +
      "and punctuation. The Worker sorts text columns such as name with SQLite's NOCASE collation, which ignores case " +
      'only, so values that differ in spaces or punctuation ("African-American" and "African Civilization") can come ' +
      'out in the other order. course_id, section_id and dept_id hold only uppercase letters and digits, and sort ' +
      'the same on both. No case sorts on a value where the two orders differ.',
  },
];

export function differencesFor(method: string, path: string, dropletStatus?: number): Difference[] {
  return DIFFERENCES.filter(
    (d) =>
      d.path?.test(path) &&
      (!d.method || d.method === method) &&
      (!d.dropletStatus || dropletStatus === undefined || d.dropletStatus.includes(dropletStatus)),
  );
}
