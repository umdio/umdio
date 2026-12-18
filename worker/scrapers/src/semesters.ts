/** current_and_next_semesters from courses_helpers.rb: the semesters the nightly scrape covers. */
export function currentAndNextSemesters(now = new Date()): number[] {
  const month = now.getUTCMonth() + 1;
  const y = now.getUTCFullYear();
  if (month <= 2) return [y * 100 + 1];
  if (month <= 5) return [y * 100 + 1, y * 100 + 5, y * 100 + 8];
  if (month <= 8) return [y * 100 + 5, y * 100 + 8];
  if (month <= 9) return [y * 100 + 8];
  return [y * 100 + 8, y * 100 + 12, (y + 1) * 100 + 1];
}

/** "2026" expands to its four terms; "202701" is taken as is. */
export function parseSemesterArgs(args: string[]): number[] {
  const semesters = args.flatMap((a) => {
    if (/^\d{6}$/.test(a)) return [Number(a)];
    if (/^\d{4}$/.test(a)) return ['01', '05', '08', '12'].map((t) => Number(a + t));
    throw new Error(`${a} is not a year or a semester like 202701`);
  });
  return [...new Set(semesters)];
}
