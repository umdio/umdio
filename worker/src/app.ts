// Request handling in the shape of the Sinatra app: global and path-scoped
// before filters, then the first route that matches, in the order the Ruby
// app registered them.

import { Db, DbEnv, turso } from './db.ts';
import type { ScrapeEnv } from './scrape.ts';
import { Params, parseQuery } from './ruby.ts';
import { JsonValue, toJson } from './json.ts';

export type Env = DbEnv & ScrapeEnv;

// Sinatra's halt: stops the request with this status and body.
export class Halt {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {}
}

// A failure that isn't the client's fault. It's logged and answered with a
// 500.
export class ServerError extends Error {}

export interface Ctx {
  env: Env;
  db: Db;
  req: Request;
  // The path as sent, not decoded.
  path: string;
  // request.params
  params: Params;
  // Route captures, decoded, as Sinatra's params[:name].
  route: Record<string, string>;
  // scheme://host, as Sinatra's base_url.
  baseUrl: string;
  status: number;
  contentType: string;
  cacheControl: string;
  headers: Map<string, string>;
}

export type Handler = (c: Ctx) => Promise<string>;
export type Filter = (c: Ctx) => Promise<void>;

interface Route {
  re: RegExp;
  names: string[];
  handler: Handler;
}

interface FilterEntry {
  re: RegExp;
  fn: Filter;
}

// Compiles a Sinatra path pattern. ":name" matches one path segment and "*"
// matches anything, including slashes (non-greedy, as Mustermann does).
function compile(pattern: string, suffix = ''): { re: RegExp; names: string[] } {
  const names: string[] = [];
  let src = '';
  for (const tok of pattern.split(/(:[a-z_]+|\*)/)) {
    if (tok === '') continue;
    if (tok === '*') {
      names.push('splat');
      src += '(.*?)';
    } else if (tok.startsWith(':')) {
      names.push(tok.slice(1));
      src += '([^/?#]+)';
    } else {
      src += tok.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return { re: new RegExp(`^${src}${suffix}$`), names };
}

export class App {
  private routes: Route[] = [];
  private filters: FilterEntry[] = [];

  get(pattern: string, handler: Handler): void {
    this.routes.push({ ...compile(pattern), handler });
  }

  // A before filter on a path pattern.
  before(pattern: string, fn: Filter): void {
    this.filters.push({ re: compile(pattern).re, fn });
  }

  // A before filter with no path inside a Sinatra::Namespace, which applies
  // to the namespace path and anything under it.
  beforeNamespace(prefix: string, fn: Filter): void {
    this.filters.push({ re: compile(prefix, '(?:/.*)?').re, fn });
  }

  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const rawPath = req.url.slice(url.origin.length).split('?')[0].split('#')[0] || '/';
    const qs = url.search.startsWith('?') ? url.search.slice(1) : '';
    const c: Ctx = {
      env,
      db: turso(env),
      req,
      path: rawPath,
      params: parseQuery(qs),
      route: {},
      baseUrl: `${url.protocol}//${req.headers.get('host') ?? url.host}`,
      status: 200,
      contentType: 'application/json',
      cacheControl: 'public, max-age=86400',
      headers: new Map(),
    };

    const method = req.method.toUpperCase();
    // CORS preflight. Browsers send one before a cross-origin GET with
    // headers such as Cache-Control, and need a 2xx answer.
    if (method === 'OPTIONS') {
      c.status = 204;
      c.headers.set('Access-Control-Max-Age', '86400');
      return respond(c, null);
    }
    let body: string;
    try {
      if (method !== 'GET' && method !== 'HEAD') throw new Halt(404, NOT_FOUND);
      body = await this.dispatch(c);
    } catch (e) {
      if (e instanceof Halt) {
        c.status = e.status;
        body = e.body;
      } else {
        console.error(e);
        c.status = 500;
        c.headers.clear();
        body = toJson({ error_code: 500, message: 'Something went wrong on our end.' });
      }
    }
    return respond(c, method === 'HEAD' ? null : body);
  }

  private async dispatch(c: Ctx): Promise<string> {
    for (const f of this.filters) {
      if (f.re.test(c.path)) await f.fn(c);
    }
    for (const r of this.routes) {
      const m = r.re.exec(c.path);
      if (!m) continue;
      c.route = {};
      r.names.forEach((n, i) => (c.route[n] = decodeParam(m[i + 1])));
      return r.handler(c);
    }
    throw new Error(`no route for ${c.path}`);
  }
}

function decodeParam(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

const CORS: [string, string][] = [
  ['Access-Control-Allow-Origin', '*'],
  ['Access-Control-Allow-Methods', 'GET'],
  ['Access-Control-Allow-Headers', 'DNT,User-Agent,X-Requested-With,If-Modified-Since,Cache-Control,Content-Type,Range'],
  ['Access-Control-Expose-Headers', 'Content-Length,Content-Range'],
];

function respond(c: Ctx, body: string | null): Response {
  const h = new Headers();
  if (c.status !== 204) h.set('Content-Type', c.contentType);
  // Errors can stop being errors after the next scrape, such as a semester
  // with no data yet, so clients shouldn't keep them.
  h.set('Cache-Control', c.status >= 400 ? 'no-store' : c.cacheControl);
  for (const [k, v] of c.headers) h.append(k, v);
  h.set('X-Content-Type-Options', 'nosniff');
  for (const [k, v] of CORS) if (!h.has(k)) h.set(k, v);
  return new Response(body, { status: c.status, headers: h });
}

export const NOT_FOUND = toJson({
  error_code: 404,
  message: "We couldn't find what you're looking for. Please see the docs for more information.",
  docs: 'https://beta.umd.io/',
});

export function json(v: JsonValue): string {
  return toJson(v);
}

// The JSON error bodies from errors.rb.
export function badUrlError(message: string, docs = 'https://docs.umd.io'): string {
  return toJson({ error_code: 400, message, docs });
}

export function notFoundError(message: string, docs = 'https://docs.umd.io'): string {
  return toJson({ error_code: 404, message, docs });
}
