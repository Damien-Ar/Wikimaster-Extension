/** Origine du site ; les appels partent du service worker avec les cookies de session du site. */
export const SITE_ORIGIN = 'https://www.wiki-masters.com';

export class NotLoggedInError extends Error {
  constructor() {
    super('Non connecté à WikiMasters : ouvre le site et connecte-toi.');
    this.name = 'NotLoggedInError';
  }
}

/** 429, ou 403 { code: 'automation_limit' } : le site demande de ralentir. */
export class RateLimitedError extends Error {
  constructor(
    public readonly status: number,
    public readonly retryAfterMs: number,
  ) {
    super(`Limite du site atteinte (HTTP ${status}), réessayer dans ${Math.round(retryAfterMs / 1000)} s.`);
    this.name = 'RateLimitedError';
  }
}

export class HttpError extends Error {
  constructor(public readonly status: number) {
    super(`Erreur du site (HTTP ${status}).`);
    this.name = 'HttpError';
  }
}

/** Attente par défaut quand le site limite sans Retry-After (règle de l'ancienne extension). */
export const RATE_LIMIT_WAIT_MS = 2 * 60 * 1000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** GET JSON sur l'API du site, avec les cookies de session. */
export async function getJson(path: string, fetchImpl: FetchLike = fetch): Promise<unknown> {
  const response = await fetchImpl(`${SITE_ORIGIN}${path}`, {
    method: 'GET',
    credentials: 'include',
    headers: { accept: 'application/json' },
  });

  if (response.ok) return response.json();
  if (response.status === 401) throw new NotLoggedInError();

  if (response.status === 429 || response.status === 403) {
    const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
    if (response.status === 429 || body?.code === 'automation_limit') {
      const retryAfter = Number(response.headers.get('retry-after'));
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : RATE_LIMIT_WAIT_MS;
      throw new RateLimitedError(response.status, waitMs);
    }
  }

  throw new HttpError(response.status);
}
