// Reads a GTFS zip into rows keyed by column name.

import { strFromU8, unzipSync } from 'fflate';

export type Table = Record<string, string>[];

/** Parses CSV as GTFS writes it (RFC 4180: quoted fields may hold commas, quotes and newlines). */
export function parseCsv(text: string): Table {
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      record.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      record.push(field);
      records.push(record);
      field = '';
      record = [];
    } else field += ch;
  }
  if (field || record.length) {
    record.push(field);
    records.push(record);
  }
  const [header, ...rows] = records.filter((r) => r.length > 1 || r[0] !== '');
  const names = (header ?? []).map((h, i) => (i === 0 ? h.replace(/^﻿/, '') : h).trim());
  return rows.map((r) => Object.fromEntries(names.map((n, i) => [n, r[i] ?? ''])));
}

export function readGtfs(zip: Uint8Array): Record<string, Table> {
  const files = unzipSync(zip);
  const out: Record<string, Table> = {};
  for (const [name, data] of Object.entries(files)) {
    const base = name.split('/').pop()!;
    if (base.endsWith('.txt')) out[base.slice(0, -4)] = parseCsv(strFromU8(data));
  }
  return out;
}
