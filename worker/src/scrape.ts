// Starts the scrape workflow on GitHub Actions from the Worker's cron triggers.
// The scrape itself is too much work for a Worker on the free plan, and
// GitHub's own schedule starts hours late and turns itself off after 60 days
// without activity in the repository.
//
// The Worker signs in as the umdio-scraper GitHub App, which is installed on
// this repository and can only run Actions. GITHUB_APP_ID and
// GITHUB_APP_PRIVATE_KEY (PKCS#8 PEM) are secrets; without them the cron does
// nothing.

const REPO = 'umdio/umdio';
const WORKFLOW = 'scrape.yml';

export interface ScrapeEnv {
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
}

// Which scrapers each cron in wrangler.toml starts.
const SCRAPERS: Record<string, string[]> = {
  '17 1 * * *': ['courses', 'bus'],
  '17 2 * * MON': ['majors'],
};

export async function startScrapes(cron: string, env: ScrapeEnv): Promise<void> {
  const scrapers = SCRAPERS[cron];
  if (!scrapers) throw new Error(`no scrapers for cron ${cron}`);
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) {
    console.log('GITHUB_APP_ID or GITHUB_APP_PRIVATE_KEY is not set, not starting', scrapers);
    return;
  }
  const token = await installationToken(env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY);
  for (const scraper of scrapers) {
    await github(`/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, token, {
      method: 'POST',
      body: JSON.stringify({ ref: 'master', inputs: { scraper } }),
    });
    console.log(`started the ${scraper} scrape`);
  }
}

async function installationToken(appId: string, privateKey: string): Promise<string> {
  const jwt = await appJwt(appId, privateKey);
  const { id } = await github<{ id: number }>(`/repos/${REPO}/installation`, jwt);
  const { token } = await github<{ token: string }>(`/app/installations/${id}/access_tokens`, jwt, {
    method: 'POST',
  });
  return token;
}

// https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app
async function appJwt(appId: string, pem: string): Promise<string> {
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const now = Math.floor(Date.now() / 1000);
  // Backdated a minute for clock drift, as GitHub suggests.
  const body = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({ iat: now - 60, exp: now + 300, iss: appId })}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(body));
  return `${body}.${b64url(new Uint8Array(sig))}`;
}

function b64url(data: object | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new TextEncoder().encode(JSON.stringify(data));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function github<T = unknown>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'user-agent': 'umdio-worker',
      'x-github-api-version': '2022-11-28',
    },
  });
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${res.status} ${await res.text()}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}
