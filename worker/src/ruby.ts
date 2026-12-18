// Helpers that reproduce Ruby, Rack and Sinatra behavior the old app relied on.

// A query parameter value as the Ruby code saw it in request.params. Rack
// gives strings, or nil for a key with no "="; the app later stores integers
// (page, per_page) and booleans (expand) back into the hash.
export type ParamValue = string | null | bigint | number | boolean;

// request.params: an insertion-ordered hash. Assigning an existing key keeps
// its position; a new key goes at the end.
export class Params {
  readonly map = new Map<string, ParamValue>();

  has(k: string): boolean {
    return this.map.has(k);
  }
  get(k: string): ParamValue | undefined {
    return this.map.get(k);
  }
  set(k: string, v: ParamValue): void {
    this.map.set(k, v);
  }
  delete(k: string): void {
    this.map.delete(k);
  }
  // Ruby truthiness of request.params[k]: nil and false are falsy, and a
  // missing key reads as nil.
  truthy(k: string): boolean {
    const v = this.map.get(k);
    return v !== undefined && v !== null && v !== false;
  }
  // request.params.map { |k, v| "#{k}=#{v}" }.join('&')
  toLinkQuery(): string {
    return [...this.map].map(([k, v]) => `${k}=${rubyToS(v)}`).join('&');
  }
}

export function rubyToS(v: ParamValue | undefined): string {
  if (v === null || v === undefined) return '';
  return String(v);
}

function decodeComponent(s: string): string {
  const plus = s.replaceAll('+', ' ');
  try {
    return decodeURIComponent(plus);
  } catch {
    return plus;
  }
}

// Rack's query parser: pairs split on & or ; (and spaces after them), "+"
// and %XX decoded, a later duplicate key replaces the value but keeps the
// first position, and a pair with no "=" has a nil value.
export function parseQuery(qs: string): Params {
  const params = new Params();
  for (const pair of qs.split(/[&;] */)) {
    if (pair === '') continue;
    const eq = pair.indexOf('=');
    const k = decodeComponent(eq < 0 ? pair : pair.slice(0, eq));
    if (k === '') continue;
    params.set(k, eq < 0 ? null : decodeComponent(pair.slice(eq + 1)));
  }
  return params;
}

// String#to_i: leading whitespace, an optional sign, then digits (with single
// underscores between them). Anything else gives 0.
export function rubyToI(v: ParamValue | undefined): bigint {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return BigInt(Math.trunc(v));
  if (typeof v !== 'string') return 0n;
  const m = /^[\t\n\v\f\r ]*([+-]?)(\d+(?:_\d+)*)/.exec(v);
  if (!m) return 0n;
  const n = BigInt(m[2].replaceAll('_', ''));
  return m[1] === '-' ? -n : n;
}

// String#is_number? in the app: true if Kernel#Float accepts the string.
export function rubyIsNumber(s: string): boolean {
  const t = s.trim();
  if (/^[+-]?0[xX][0-9a-fA-F]+(?:_[0-9a-fA-F]+)*$/.test(t)) return true;
  return /^[+-]?\d+(?:_\d+)*(?:\.\d+(?:_\d+)*)?(?:[eE][+-]?\d+(?:_\d+)*)?$/.test(t);
}

// String#split with a string separator: trailing empty strings are dropped,
// and an empty string gives [].
export function rubySplit(s: string, sep: string): string[] {
  const parts = s.split(sep);
  while (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

// Ruby's /\s/
export const RUBY_SPACE = /[ \t\r\n\f\v]/g;

// Rack::Utils.escape_html
export function escapeHtml(s: string): string {
  return s.replace(/[&<>'"/]/g, (c) => {
    switch (c) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case "'": return '&#x27;';
      case '"': return '&quot;';
      default: return '&#x2F;';
    }
  });
}
