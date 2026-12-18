// The places where the Worker answers differently from the droplet on
// purpose: droplet bugs that the Worker fixes. Every response still has to
// match the droplet's status, headers, JSON keys and value types. Values are
// compared everywhere except at the places listed here.
//
// Add an entry here when the Worker fixes another droplet bug, so the next
// maintainers can see every way the new API differs from the old one.

export interface Difference {
  id: string;
  // What the droplet does, and what the Worker does instead.
  description: string;
  // Which responses it applies to, matched against the request path.
  path: RegExp;
  // Headers whose values aren't compared. They must still be present.
  headers?: string[];
  // JSON locations whose values aren't compared, written as paths from the
  // body's root, with [*] for any list index: '$[*].sections'. Keys and
  // types inside them are still compared.
  json?: string[];
}

export const DIFFERENCES: Difference[] = [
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
    id: 'whole-table-loads-time-out',
    description:
      'On the droplet, /v0/courses/sections and /v1/professors?name=... without course_id or semester return 502. ' +
      'The app loads every meeting, or every section, into Ruby to build the query, and nginx gives up first. The ' +
      'Worker answers them. Their cases are recorded from the local copy of the droplet, which has the memory to ' +
      'answer, and are never sent to api.umd.io.',
    path: /^\/v0\/courses\/sections\?|^\/v1\/professors\?name=/,
  },
];

export function differencesFor(path: string): Difference[] {
  return DIFFERENCES.filter((d) => d.path.test(path));
}
