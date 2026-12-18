const RETRIES = 3;

export async function fetchText(url: string, init?: RequestInit): Promise<string> {
  return new TextDecoder().decode(await fetchBytes(url, init));
}

export async function fetchBytes(url: string, init: RequestInit = {}): Promise<Uint8Array> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        headers: { 'user-agent': 'umdio-scraper (+https://github.com/umdio/umdio)', ...init.headers },
      });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      if (attempt >= RETRIES) throw new Error(`${init.method ?? 'GET'} ${url} failed: ${(err as Error).message}`);
      console.warn(`${init.method ?? 'GET'} ${url} failed (${(err as Error).message}), retrying`);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  return JSON.parse(await fetchText(url, init)) as T;
}

/** Runs fn over items with at most `limit` in flight, preserving order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  let failed = false;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length && !failed) {
        const i = next++;
        try {
          out[i] = await fn(items[i], i);
        } catch (err) {
          failed = true;
          throw err;
        }
      }
    }),
  );
  return out;
}
