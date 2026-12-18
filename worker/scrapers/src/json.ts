// JSON columns are stored as compact JSON with object keys in Postgres jsonb
// order (shorter keys first, then bytewise), the same text the initial import
// writes. The Worker returns that text as-is, and the scraper compares it
// byte for byte to decide whether a row changed.

function order(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(order);
  if (v !== null && typeof v === 'object') {
    const keys = Object.keys(v).sort((a, b) => {
      const ab = Buffer.from(a);
      const bb = Buffer.from(b);
      return ab.length - bb.length || Buffer.compare(ab, bb);
    });
    return Object.fromEntries(keys.map((k) => [k, order((v as Record<string, unknown>)[k])]));
  }
  return v;
}

export function jsonbText(v: unknown): string {
  return JSON.stringify(order(v));
}
