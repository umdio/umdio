// JSON output that matches what the Ruby app printed.
//
// Two value types need care: JSON already stored as text in D1, which is
// copied in as-is, and floats, which Ruby prints differently from JS (39.0
// rather than 39) after Postgres 11 has rounded them to 15 significant digits.

export class RawJson {
  constructor(readonly text: string | null) {}
}

export class RubyFloat {
  constructor(readonly value: number | null) {}
}

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | RawJson
  | RubyFloat
  | JsonValue[]
  | { [k: string]: JsonValue };

// Float#to_s. Floats read from Postgres 11 went through its %.15g output
// first, so by default the value is rounded to 15 significant digits.
export function rubyFloatToS(n: number, fromPostgres = true): string {
  const v = fromPostgres ? Number(n.toPrecision(15)) : n;
  if (!Number.isFinite(v)) return v > 0 ? 'Infinity' : v < 0 ? '-Infinity' : 'NaN';
  const abs = Math.abs(v);
  if (v !== 0 && (abs < 1e-4 || abs >= 1e16)) {
    const [mant, exp] = v.toExponential().split('e');
    const m = mant.includes('.') ? mant : `${mant}.0`;
    const sign = exp[0] === '-' ? '-' : '+';
    const digits = exp.replace(/^[+-]/, '').padStart(2, '0');
    return `${m}e${sign}${digits}`;
  }
  if (Number.isInteger(v)) return `${v === 0 && Object.is(v, -0) ? '-0' : v}.0`;
  return String(v);
}

export function toJson(v: JsonValue): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'string':
      return JSON.stringify(v);
    case 'number':
      return String(v);
    case 'boolean':
      return v ? 'true' : 'false';
  }
  if (v instanceof RawJson) return v.text ?? 'null';
  if (v instanceof RubyFloat) return v.value === null ? 'null' : rubyFloatToS(v.value);
  if (Array.isArray(v)) {
    let out = '[';
    for (let i = 0; i < v.length; i++) {
      if (i > 0) out += ',';
      out += toJson(v[i]);
    }
    return out + ']';
  }
  let out = '{';
  let first = true;
  for (const k in v) {
    if (!first) out += ',';
    first = false;
    out += JSON.stringify(k) + ':' + toJson(v[k]);
  }
  return out + '}';
}
