import { SITE_ORIGIN } from '../api/client';
import { listingIdFromResponse } from './siteListing';

/**
 * Mise en vente d'une carte sur le marché, reprise de l'ancienne extension (bridge/marketplace.js).
 * Tourne dans la page du site (script de contenu) : les requêtes partent avec l'origine et les cookies du site.
 */

export type ListingRequest = {
  card_id: string;
  /** Titre de la carte, pour retrouver ses exemplaires par la recherche du site. */
  name: string;
  /** Exemplaires connus de l'extension. */
  copies: { copy_id: string; starred: boolean }[];
  amount: number;
  durationMinutes: number;
  /** L'utilisateur a confirmé la vente d'un exemplaire en favori. */
  allowStarred?: boolean;
  /** Exemplaire à vendre (après la confirmation du favori). */
  copy_id?: string | null;
};

export type ListingOutcome =
  | { kind: 'listed'; copy_id: string; listing_id: string | null; stale: string[] }
  /** Le seul exemplaire disponible est en favori : demander confirmation. */
  | { kind: 'needs-starred'; copy_id: string; stale: string[] }
  | { kind: 'not-owned'; message: string }
  | { kind: 'already-listed'; message: string }
  /** Le site refuse : nombre maximal d'enchères actives atteint. */
  | { kind: 'auction-limit'; limit: number | null; message: string }
  | { kind: 'error'; message: string; ownershipError: boolean; stale: string[] };

export type ListingProgress = 'resolving-id' | 'refreshing-id' | 'submitting';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const MAX_SEARCH_PAGES = 200;

class SaleError extends Error {
  constructor(
    message: string,
    public readonly code: 'NOT_OWNED' | 'ALREADY_LISTED' | 'LOOKUP_FAILED',
  ) {
    super(message);
  }
}

const isOwnershipError = (json: unknown) => {
  const body = json as { error?: unknown; message?: unknown } | null;
  const message = String(body?.error ?? body?.message ?? '').toLocaleLowerCase('fr');
  return message.includes('vous ne possédez pas cette carte') || message.includes('vous ne possedez pas cette carte');
};

/** « Limite de 5 enchères actives atteinte… » : renvoie la limite et le message du site. */
export function auctionLimit(message: unknown): { limit: number | null; message: string } | null {
  if (typeof message !== 'string') return null;
  const match = message.match(/limite de (\d+)\s+ench[eè]res/i);
  if (!match) return null;
  return { limit: Number(match[1]), message };
}

export async function createListing(
  request: ListingRequest,
  { fetchImpl = fetch, onProgress }: { fetchImpl?: Fetch; onProgress?: (state: ListingProgress) => void } = {},
): Promise<ListingOutcome> {
  const { card_id, name, amount, durationMinutes, allowStarred = false } = request;
  if (!(amount > 0) || !(durationMinutes > 0)) {
    return { kind: 'error', message: 'Prix ou durée invalide.', ownershipError: false, stale: [] };
  }

  const get = async (path: string) => {
    const res = await fetchImpl(`${SITE_ORIGIN}${path}`, { credentials: 'include', headers: { accept: '*/*' } });
    if (!res.ok) throw new SaleError(`Recherche copie : HTTP ${res.status}`, 'LOOKUP_FAILED');
    return res.json() as Promise<unknown>;
  };

  /** Ventes en cours du joueur : un exemplaire cité dedans est déjà en vente. */
  let mineText: string | null = null;
  const loadMine = async () => {
    try {
      mineText = JSON.stringify(await get('/api/marketplace/mine'));
    } catch {
      mineText = null;
    }
  };
  const isListed = (copyId: string) => mineText?.includes(copyId) ?? false;

  /** Exemplaires de la carte selon la recherche du site (toutes les pages). */
  async function searchCopies(): Promise<{ copy_id: string; starred: boolean }[]> {
    const found: { copy_id: string; starred: boolean }[] = [];
    let totalPages = 1;
    for (let page = 0; page < Math.min(totalPages, MAX_SEARCH_PAGES); page++) {
      const json = (await get(
        `/api/my-collection?sort=rarity&q=${encodeURIComponent(name.trim())}&page=${page}&stats=${page === 0 ? 1 : 0}`,
      )) as { collection?: { id?: string; card_id?: string; starred?: boolean; card?: { id?: string } }[]; total?: number };
      const rows = Array.isArray(json?.collection) ? json.collection : [];
      for (const row of rows) {
        if ((row.card_id ?? row.card?.id) === card_id && row.id) found.push({ copy_id: row.id, starred: row.starred === true });
      }
      if (page === 0) {
        const total = Number(json?.total);
        totalPages = Number.isFinite(total) && total > 0 && rows.length > 0 ? Math.max(1, Math.ceil(total / rows.length)) : 1;
      }
    }
    if (!found.length) throw new SaleError('Tu ne possèdes plus cette carte.', 'NOT_OWNED');
    return found;
  }

  /** Premier exemplaire disponible, non favori d'abord. */
  function pick(candidates: { copy_id: string; starred: boolean }[], excluded: Set<string>) {
    const eligible = candidates
      .filter((c) => !excluded.has(c.copy_id))
      .sort((a, b) => Number(a.starred) - Number(b.starred));
    if (!eligible.length) {
      if (candidates.some((c) => excluded.has(c.copy_id) && isListed(c.copy_id))) {
        throw new SaleError('Toutes tes copies de cette carte sont déjà en vente.', 'ALREADY_LISTED');
      }
      throw new SaleError('Tu ne possèdes plus cette carte.', 'NOT_OWNED');
    }
    const available = mineText === null ? eligible[0] : eligible.find((c) => !isListed(c.copy_id));
    if (!available) throw new SaleError('Toutes tes copies de cette carte sont déjà en vente.', 'ALREADY_LISTED');
    return available;
  }

  async function resolveFromSite(excluded: Set<string>, refreshMine: boolean) {
    if (refreshMine) await loadMine();
    return pick(await searchCopies(), excluded);
  }

  const submit = async (copyId: string) => {
    onProgress?.('submitting');
    const res = await fetchImpl(`${SITE_ORIGIN}/api/marketplace`, {
      method: 'POST',
      credentials: 'include',
      headers: { accept: '*/*', 'content-type': 'application/json' },
      body: JSON.stringify({ card_id: copyId, base_amount: amount, duration_minutes: durationMinutes }),
    });
    const json = (await res.json().catch(() => null)) as unknown;
    return { res, json };
  };

  const stale: string[] = [];
  let copy: { copy_id: string; starred: boolean } | null = null;
  try {
    await loadMine();

    // Exemplaire demandé (confirmation du favori) ou premier exemplaire connu encore disponible.
    const known = request.copy_id
      ? request.copies.filter((c) => c.copy_id === request.copy_id)
      : request.copies;
    for (const candidate of [...known].sort((a, b) => Number(a.starred) - Number(b.starred))) {
      if (isListed(candidate.copy_id)) stale.push(candidate.copy_id);
      else {
        copy = candidate;
        break;
      }
    }
    if (!copy) {
      onProgress?.('resolving-id');
      copy = await resolveFromSite(new Set(stale), false);
    }
    if (copy.starred && !allowStarred) return { kind: 'needs-starred', copy_id: copy.copy_id, stale };

    let { res, json } = await submit(copy.copy_id);

    // Identifiant périmé (exemplaire vendu, échangé…) : on cherche un autre exemplaire et on réessaie une fois.
    if (!res.ok && isOwnershipError(json)) {
      stale.push(copy.copy_id);
      onProgress?.('refreshing-id');
      copy = await resolveFromSite(new Set(stale), true);
      if (copy.starred && !allowStarred) return { kind: 'needs-starred', copy_id: copy.copy_id, stale };
      ({ res, json } = await submit(copy.copy_id));
    }

    if (!res.ok) {
      const body = json as { error?: unknown; message?: unknown } | null;
      const limit = auctionLimit(body?.error ?? body?.message);
      if (limit) return { kind: 'auction-limit', limit: limit.limit, message: limit.message };
      return {
        kind: 'error',
        message: String(body?.error ?? body?.message ?? `HTTP ${res.status}`),
        ownershipError: isOwnershipError(json),
        stale: isOwnershipError(json) ? [...stale, copy.copy_id] : stale,
      };
    }

    return { kind: 'listed', copy_id: copy.copy_id, listing_id: listingIdFromResponse(json), stale };
  } catch (err) {
    if (err instanceof SaleError && err.code === 'NOT_OWNED') return { kind: 'not-owned', message: err.message };
    if (err instanceof SaleError && err.code === 'ALREADY_LISTED') return { kind: 'already-listed', message: err.message };
    return { kind: 'error', message: err instanceof Error ? err.message : String(err), ownershipError: false, stale };
  }
}
