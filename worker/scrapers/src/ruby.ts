// Ruby string semantics the stored data depends on. JS's trim() and \s also
// match Unicode spaces such as U+00A0; Ruby's strip and \s only match ASCII
// whitespace (strip also removes NUL), and Testudo text contains U+00A0.

const WS = ' \\t\\n\\v\\f\\r';

/** Ruby String#strip */
export function strip(s: string): string {
  return s.replace(new RegExp(`^[${WS}\\0]+|[${WS}\\0]+$`, 'g'), '');
}

/** Ruby \s, for building regexes */
export const S = `[${WS}]`;

/** Ruby String#split(',') drops trailing empty fields, and "".split(',') is []. */
export function splitComma(s: string): string[] {
  const parts = s.split(',');
  while (parts.length && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

/** Ruby String#to_i: leading integer, else 0. */
export function toI(s: string): number {
  const m = /^[ \t\n\v\f\r]*([+-]?\d+)/.exec(s.replace(/_/g, ''));
  return m ? parseInt(m[1], 10) : 0;
}
