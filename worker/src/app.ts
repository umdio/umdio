// Request handling in the shape of the Sinatra app: global and path-scoped
// before filters, then the first route that matches, in the order the Ruby
// app registered them.

import { escapeHtml, Params, parseQuery } from './ruby.ts';
import { JsonValue, toJson } from './json.ts';

export interface Env {
  DB: D1Database;
}

// Sinatra's halt: stops the request with this status and body.
export class Halt {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {}
}

// An error the Ruby app hit as an exception (usually a Postgres error), which
// it answered with a 500 and a plain-text backtrace.
export class ServerError extends Error {}

export interface Ctx {
  env: Env;
  db: D1Database;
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
      db: env.DB,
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
    let body: string;
    try {
      if (method !== 'GET' && method !== 'HEAD') return notFoundPage(c, method);
      body = await this.dispatch(c);
    } catch (e) {
      if (e instanceof Halt) {
        c.status = e.status;
        body = e.body;
      } else {
        return serverError(e, req);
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

// nginx adds these to 2xx and 3xx responses.
const CORS: [string, string][] = [
  ['Access-Control-Allow-Origin', '*'],
  ['Access-Control-Allow-Methods', 'GET'],
  ['Access-Control-Allow-Headers', 'DNT,User-Agent,X-Requested-With,If-Modified-Since,Cache-Control,Content-Type,Range'],
  ['Access-Control-Expose-Headers', 'Content-Length,Content-Range'],
];

function respond(c: Ctx, body: string | null): Response {
  const h = new Headers();
  h.set('Content-Type', c.contentType);
  h.set('Cache-Control', c.cacheControl);
  for (const [k, v] of c.headers) h.append(k, v);
  h.set('X-Content-Type-Options', 'nosniff');
  if (c.status >= 200 && c.status < 400) for (const [k, v] of CORS) h.append(k, v);
  return new Response(body, { status: c.status, headers: h });
}

// Sinatra's show_exceptions page: plain text for curl, HTML for anything
// else. The Ruby backtrace isn't reproduced.
function serverError(e: unknown, req: Request): Response {
  const name = e instanceof ServerError ? 'Sequel::DatabaseError' : 'Error';
  const msg = `${name}: ${e instanceof Error ? e.message : String(e)}`;
  if ((req.headers.get('user-agent') ?? '').includes('curl')) {
    return new Response(`${msg}\n`, { status: 500, headers: { 'Content-Type': 'text/plain' } });
  }
  const html = `<!DOCTYPE html>\n<html>\n<head><title>${escapeHtml(name)}</title></head>\n<body><h1>${escapeHtml(msg)}</h1></body>\n</html>\n`;
  return new Response(html, { status: 500, headers: { 'Content-Type': 'text/html' } });
}

// Sinatra's development-mode 404 page, which the app returns for any method
// other than GET and HEAD.
function notFoundPage(c: Ctx, method: string): Response {
  const body = `<!DOCTYPE html>
<html>
<head>
  <style type="text/css">
  body { text-align:center;font-family:helvetica,arial;font-size:22px;
    color:#888;margin:20px}
  #c {margin:0 auto;width:500px;text-align:left}
  </style>
</head>
<body>
  <h2>Sinatra doesn’t know this ditty.</h2>
  <img src='${c.baseUrl}/__sinatra__/404.png'>
  <div id="c">
    Try this:
    <pre># in server.rb
class UMDIO
  ${method.toLowerCase()} ${escapeHtml(`'${c.path}'`)} do
    ${escapeHtml('"Hello World"')}
  end
end
</pre>
  </div>
</body>
</html>
`;
  return new Response(body, {
    status: 404,
    headers: {
      'Content-Type': 'text/html;charset=utf-8',
      'Cache-Control': c.cacheControl,
      'X-Cascade': 'pass',
      'X-XSS-Protection': '1; mode=block',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
    },
  });
}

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
