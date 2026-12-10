import { z } from 'zod';
import { HttpError, NotLoggedInError, RATE_LIMIT_WAIT_MS, SITE_ORIGIN, getJson, type FetchLike } from '../api/client';
import { raritySchema, type Rarity } from '../db/schemas';
import type { PriceRequest } from '../prices/queue';

/**
 * « Mes enchères » : enchères où le joueur a misé, reprise de l'ancienne extension
 * (features/my-bids-logic.js pour la logique, features/my-bids.js pour les requêtes).
 * Tourne dans la page du site (script de contenu) : les requêtes partent avec l'origine et les cookies du site.
 */

/** Liste des enchères du joueur, même URL que le legacy (fetchBids). Mes mises dans `bidding`, mes ventes dans `selling`. */
export const MY_BIDS_PATH = '/api/marketplace?page=1&limit=1&mine=1';
export const BALANCE_PATH = '/api/wikibidous';

/** Relecture de la liste, fenêtre ouverte : onglet visible / caché. */
export const REFRESH_VISIBLE_MS = 10_000;
export const REFRESH_HIDDEN_MS = 30_000;


/** Montant du site : nombre, ou chaîne numérique ; tout le reste vaut null. */
const amount = z
  .unknown()
  .optional()
  .transform((v) => (v === null || v === undefined || v === '' || typeof v === 'boolean' ? null : Number(v)))
  .transform((n) => (n !== null && Number.isFinite(n) ? n : null));

const bidSchema = z.object({
  id: z.string().min(1),
  status: z.string().nullish(),
  card_id: z.string().min(1).nullish().catch(null),
  snapshot_rarity: raritySchema.nullish().catch(null),
  current_bid: amount,
  effective_bid: amount,
  listing_base_amount: amount,
  base_amount: amount,
  current_bidder_id: z.string().nullish().catch(null),
  end_at: z.string().nullish().catch(null),
  /** Le joueur possède déjà cette carte (champ du site, absent du legacy). */
  owned: z.boolean().nullish().catch(null),
  card: z
    .object({
      id: z.string().min(1).nullish().catch(null),
      wikipedia_title: z.string().nullish(),
      rarity: raritySchema.nullish().catch(null),
      image_url: z.string().nullish().catch(null),
      hide_image: z.boolean().nullish().catch(null),
    })
    .nullish()
    .catch(null),
});

/** Une enchère où le joueur a misé, champs du site gardés tels quels (noms du legacy). */
export type MyBid = {
  id: string;
  status: string | null;
  /** Carte du catalogue (card_id, à défaut card.id). */
  card_id: string | null;
  name: string;
  /** Rareté de l'exemplaire vendu (snapshot_rarity, à défaut celle du catalogue) : clé du prix. */
  rarity: Rarity | null;
  image_url: string | null;
  current_bid: number | null;
  effective_bid: number | null;
  listing_base_amount: number | null;
  base_amount: number | null;
  current_bidder_id: string | null;
  end_at: string | null;
  /** Carte déjà possédée selon le site ; null si le champ manque. */
  owned: boolean | null;
};

/** Champs utiles aux calculs ; les tests passent des objets partiels, comme le legacy. */
type BidFields = Partial<Pick<MyBid, 'current_bid' | 'effective_bid' | 'listing_base_amount' | 'base_amount' | 'current_bidder_id' | 'end_at'>>;

const rawBidding = (json: unknown): unknown[] => {
  const bidding = (json as { bidding?: unknown } | null)?.bidding;
  return Array.isArray(bidding) ? bidding : [];
};

/**
 * Enchères en cours où le joueur a misé (`bidding` de la réponse mine=1). Comme le legacy : statut absent ou
 * `active` seulement ; une entrée invalide (sans id, mauvais type) est ignorée sans faire tomber les autres.
 */
export function extractBids(json: unknown): MyBid[] {
  const bids: MyBid[] = [];
  for (const item of rawBidding(json)) {
    const parsed = bidSchema.safeParse(item);
    if (!parsed.success) continue;
    const b = parsed.data;
    if (b.status && b.status !== 'active') continue;
    bids.push({
      id: b.id,
      status: b.status ?? null,
      card_id: b.card_id ?? b.card?.id ?? null,
      name: b.card?.wikipedia_title?.trim() || 'Carte',
      rarity: b.snapshot_rarity ?? b.card?.rarity ?? null,
      image_url: b.card?.hide_image ? null : b.card?.image_url || null,
      current_bid: b.current_bid ?? null,
      effective_bid: b.effective_bid ?? null,
      listing_base_amount: b.listing_base_amount ?? null,
      base_amount: b.base_amount ?? null,
      current_bidder_id: b.current_bidder_id ?? null,
      end_at: b.end_at ?? null,
      owned: b.owned ?? null,
    });
  }
  return bids;
}

// --- Mes ventes en cours (`selling` de la même réponse) ---

/**
 * Forme de `selling` SUPPOSÉE, non observée : la même enchère que `bidding` (le legacy, features/activity.js,
 * lit les deux tableaux avec la même fonction). Nombre de mises et pseudo du meneur : noms devinés, lus
 * seulement s'ils sont présents. À confirmer avec le journal des clés (sellingKeys).
 */
const optionalCount = z
  .unknown()
  .optional()
  .transform((v) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null));

const saleSchema = bidSchema.extend({
  bid_count: optionalCount,
  bids_count: optionalCount,
  /** Meneur, comme le legacy (current_bidder.username, à défaut display_name). */
  current_bidder: z
    .object({ username: z.string().nullish().catch(null), display_name: z.string().nullish().catch(null) })
    .nullish()
    .catch(null),
});

/** Une carte que le joueur a lui-même mise aux enchères. */
export type MySale = {
  id: string;
  status: string | null;
  card_id: string | null;
  name: string;
  rarity: Rarity | null;
  image_url: string | null;
  current_bid: number | null;
  effective_bid: number | null;
  listing_base_amount: number | null;
  base_amount: number | null;
  end_at: string | null;
  /** Nombre de mises (bid_count, à défaut bids_count) ; null si le site ne le donne pas. */
  bid_count: number | null;
  /** Pseudo du meneur ; null si absent. */
  leader: string | null;
};

const rawSelling = (json: unknown): unknown[] => {
  const selling = (json as { selling?: unknown } | null)?.selling;
  return Array.isArray(selling) ? selling : [];
};

/**
 * Ventes en cours du joueur (`selling` de la réponse mine=1), même tolérance que extractBids : statut absent
 * ou `active` seulement, entrée invalide ignorée seule. Triées par fin la plus proche (terminées en bas).
 */
export function extractSales(json: unknown, now: number): MySale[] {
  const sales: MySale[] = [];
  for (const item of rawSelling(json)) {
    const parsed = saleSchema.safeParse(item);
    if (!parsed.success) continue;
    const s = parsed.data;
    if (s.status && s.status !== 'active') continue;
    sales.push({
      id: s.id,
      status: s.status ?? null,
      card_id: s.card_id ?? s.card?.id ?? null,
      name: s.card?.wikipedia_title?.trim() || 'Carte',
      rarity: s.snapshot_rarity ?? s.card?.rarity ?? null,
      image_url: s.card?.hide_image ? null : s.card?.image_url || null,
      current_bid: s.current_bid ?? null,
      effective_bid: s.effective_bid ?? null,
      listing_base_amount: s.listing_base_amount ?? null,
      base_amount: s.base_amount ?? null,
      end_at: s.end_at ?? null,
      bid_count: s.bid_count ?? s.bids_count ?? null,
      leader: s.current_bidder?.username?.trim() || s.current_bidder?.display_name?.trim() || null,
    });
  }
  return sortBids(sales, now);
}

/** Noms des clés de la première entrée de `selling` (pour confirmer sa forme) ; null si vide ou absent. */
export function sellingKeys(json: unknown): string[] | null {
  const first = rawSelling(json)[0];
  return first && typeof first === 'object' && !Array.isArray(first) ? Object.keys(first).sort() : null;
}

/** Personne n'a misé sur la vente (current_bid absent, comme hasBid du legacy) : on affiche le prix de départ. */
export const hasNoBid = (sale: Pick<MySale, 'current_bid'>) => sale.current_bid == null;

/**
 * Réponse mine=1 présentée comme une liste du marché (`{ auctions }`) : les cartes de mes mises et de mes
 * ventes rejoignent `cards` (market:seen).
 */
export const bidsAsMarketResponse = (json: unknown) => ({ auctions: [...rawBidding(json), ...rawSelling(json)] });

/** Clés de prix des enchères (card_id + rareté de l'exemplaire vendu), sans doublon. */
export function bidPriceRequests(bids: readonly Pick<MyBid, 'card_id' | 'rarity'>[]): PriceRequest[] {
  const keys = new Map<string, PriceRequest>();
  for (const b of bids) if (b.card_id && b.rarity) keys.set(priceKey(b.card_id, b.rarity), { card_id: b.card_id, rarity: b.rarity });
  return [...keys.values()];
}

export const priceKey = (card_id: string, rarity: Rarity) => `${card_id}|${rarity}`;

/** Id du joueur : déplacé dans api/user (aussi utilisé par la liste de souhaits des familles). */
export { parseUserIdFromCookies } from '../api/user';

export type BidStatus = 'leading' | 'outbid' | 'unknown';

/** « En tête » si le meilleur enchérisseur est le joueur, « Dépassée » sinon ; inconnu sans id du joueur ou du meneur. */
export function bidStatus(bid: BidFields | null | undefined, userId: string | null): BidStatus {
  if (!userId || !bid?.current_bidder_id) return 'unknown';
  return bid.current_bidder_id === userId ? 'leading' : 'outbid';
}

/** Prix actuel : effective_bid, puis current_bid, listing_base_amount, base_amount (premier > 0). */
export function currentPrice(bid: BidFields | null | undefined): number {
  for (const value of [bid?.effective_bid, bid?.current_bid, bid?.listing_base_amount, bid?.base_amount]) {
    const number = Number(value);
    if (value !== null && value !== undefined && Number.isFinite(number) && number > 0) return number;
  }
  return 0;
}

/** Minimum du site : prix actuel + 10 % arrondi au supérieur, ou le prix de départ si personne n'a misé. */
export function nextBidAmount(bid: BidFields): number {
  const price = currentPrice(bid);
  if (bid.current_bid == null) return price;
  return Math.ceil((price * 11) / 10);
}

/** « Mise trop basse (minimum 1 100 wikibidous) » → 1100 ; null pour un autre message. */
export function parseMinimumFromError(message: unknown): number | null {
  const match = /minimum\s+(\d[\d\s  .,]*)\s*wikibidous/i.exec(String(message ?? ''));
  if (!match) return null;
  const minimum = Number(match[1]!.replace(/\D/g, ''));
  return Number.isInteger(minimum) && minimum > 0 ? minimum : null;
}

/** Minimum indiqué par le site lors d'un refus, valable tant que le prix actuel n'a pas bougé. */
export type MinimumHint = { price: number; amount: number };

/** Montant de la mise en un clic : le calcul du legacy, relevé au minimum du site s'il en a donné un pour ce prix. */
export function bidAmountFor(bid: BidFields, hint?: MinimumHint | null): number {
  const computed = nextBidAmount(bid);
  return hint && hint.price === currentPrice(bid) ? Math.max(computed, hint.amount) : computed;
}

export function remainingMs(bid: Pick<BidFields, 'end_at'> | null | undefined, now: number): number {
  const end = Date.parse(bid?.end_at ?? '');
  return Number.isFinite(end) ? end - now : 0;
}

export function formatRemaining(ms: number): string {
  if (!(ms > 0)) return 'Terminée';
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

/** Actives d'abord, fin la plus proche en premier ; terminées à la fin. Ne modifie pas la liste reçue. */
export function sortBids<T extends Pick<BidFields, 'end_at'>>(list: readonly T[], now: number): T[] {
  return [...list].sort((a, b) => {
    const remainingA = remainingMs(a, now);
    const remainingB = remainingMs(b, now);
    const endedA = remainingA <= 0;
    const endedB = remainingB <= 0;
    if (endedA !== endedB) return endedA ? 1 : -1;
    return remainingA - remainingB;
  });
}

/** Ligne après une mise acceptée : prix confirmé par le site (à défaut le montant misé), joueur en tête. */
export function applyBidResult<T extends BidFields>(bid: T, result: unknown, amount: number, userId: string | null): T {
  const confirmed = Number((result as { current_bid?: unknown } | null)?.current_bid);
  const price = Number.isFinite(confirmed) && confirmed > 0 ? confirmed : amount;
  return { ...bid, current_bid: price, effective_bid: price, current_bidder_id: userId || bid.current_bidder_id };
}

export type BidBlocker = 'pending' | 'ended' | 'leading' | 'balance';

/**
 * Raison qui désactive le bouton de mise (isBidDisabled du legacy, plus le solde) : mise en cours, enchère
 * terminée, joueur déjà en tête, solde connu insuffisant. null : on peut miser.
 */
export function bidBlocker(
  bid: BidFields,
  { now, userId, pending, balance, amount }: { now: number; userId: string | null; pending: boolean; balance: number | null; amount: number },
): BidBlocker | null {
  if (pending) return 'pending';
  if (remainingMs(bid, now) <= 0) return 'ended';
  if (bidStatus(bid, userId) === 'leading') return 'leading';
  if (balance !== null && amount > balance) return 'balance';
  return null;
}

export const hasActiveBids = (bids: readonly Pick<BidFields, 'end_at'>[], now: number) => bids.some((b) => remainingMs(b, now) > 0);

/** Pause après une limite du site (429, 403 automation_limit) : Retry-After, au moins 2 min. */
export const rateLimitPause = (retryAfterMs: number | null | undefined) => Math.max(retryAfterMs ?? 0, RATE_LIMIT_WAIT_MS);

/**
 * Délai avant la prochaine relecture automatique, fenêtre ouverte ; null : plus de relecture automatique
 * (session absente, ou liste lue sans mise ni vente active : le bouton « Actualiser » reste disponible).
 * - pause en cours (limite du site) : jusqu'à sa fin ;
 * - sinon 10 s après la dernière lecture si l'onglet est visible, 30 s s'il est caché (0 si déjà dépassé).
 */
export function nextRefreshDelay(state: {
  now: number;
  hidden: boolean;
  /** Dernière lecture (réussie ou non), ms epoch ; 0 si aucune. */
  lastReadAt: number;
  pausedUntil: number | null;
  /** Session expirée : on attend l'utilisateur. */
  stopped: boolean;
  /** Une liste a déjà été lue avec succès. */
  loaded: boolean;
  bids: readonly Pick<BidFields, 'end_at'>[];
  /** Mes ventes : une vente active suffit aussi à continuer les relectures. */
  sales?: readonly Pick<BidFields, 'end_at'>[];
}): number | null {
  const { now, hidden, lastReadAt, pausedUntil, stopped, loaded, bids, sales = [] } = state;
  if (stopped) return null;
  if (pausedUntil !== null && pausedUntil > now) return pausedUntil - now;
  if (loaded && !hasActiveBids(bids, now) && !hasActiveBids(sales, now)) return null;
  const period = hidden ? REFRESH_HIDDEN_MS : REFRESH_VISIBLE_MS;
  return Math.max(0, lastReadAt + period - now);
}

/** Solde de WikiBidous (`GET /api/wikibidous` → `{ balance }`), null si illisible. */
export function parseBalance(json: unknown): number | null {
  const value = (json as { balance?: unknown } | null)?.balance;
  if (value === null || value === undefined || value === '') return null;
  const balance = Number(value);
  return Number.isFinite(balance) ? balance : null;
}

// --- Requêtes (depuis la page, avec les cookies du site) ---

/** Session absente : 401, ou 403 qui n'est pas une limite du site (même lecture que le legacy). */
export class BidsSessionError extends Error {
  constructor() {
    super('Session expirée, reconnecte-toi à WikiMasters.');
    this.name = 'BidsSessionError';
  }
}

/** Mises et ventes du joueur, une seule requête. Lève RateLimitedError, BidsSessionError ou HttpError. */
export async function fetchMyBids(fetchImpl: FetchLike = fetch, now = Date.now()): Promise<{ bids: MyBid[]; sales: MySale[]; json: unknown }> {
  try {
    const json = await getJson(MY_BIDS_PATH, fetchImpl);
    return { bids: extractBids(json), sales: extractSales(json, now), json };
  } catch (err) {
    if (err instanceof NotLoggedInError || (err instanceof HttpError && err.status === 403)) throw new BidsSessionError();
    throw err;
  }
}

/** Solde du joueur ; null en cas d'échec (l'affichage garde l'ancien). */
export async function fetchBalance(fetchImpl: FetchLike = fetch): Promise<number | null> {
  try {
    return parseBalance(await getJson(BALANCE_PATH, fetchImpl));
  } catch {
    return null;
  }
}

export type BidOutcome =
  /** result : réponse du site (current_bid, bidder_balance…). */
  | { kind: 'placed'; result: unknown; balance: number | null }
  /** Refus du site ; minimum : celui qu'il indique dans son message, s'il y en a un. */
  | { kind: 'refused'; message: string; minimum: number | null }
  | { kind: 'rate-limited'; waitMs: number }
  | { kind: 'logged-out' }
  | { kind: 'error'; message: string };

/** Mise sur une enchère : POST /api/marketplace/{id}/bid `{ amount }`, même corps que le legacy. */
export async function placeBid(auctionId: string, amount: number, fetchImpl: FetchLike = fetch): Promise<BidOutcome> {
  let res: Response;
  try {
    res = await fetchImpl(`${SITE_ORIGIN}/api/marketplace/${encodeURIComponent(auctionId)}/bid`, {
      method: 'POST',
      credentials: 'include',
      headers: { accept: '*/*', 'content-type': 'application/json' },
      body: JSON.stringify({ amount }),
    });
  } catch {
    return { kind: 'error', message: 'Erreur réseau, réessaie.' };
  }
  const json = (await res.json().catch(() => null)) as { error?: unknown; message?: unknown; code?: unknown } | null;

  if (res.ok) return { kind: 'placed', result: json, balance: parseBalance({ balance: (json as { bidder_balance?: unknown } | null)?.bidder_balance }) };
  if (res.status === 429 || (res.status === 403 && json?.code === 'automation_limit')) {
    const retryAfter = Number(res.headers.get('retry-after'));
    return { kind: 'rate-limited', waitMs: rateLimitPause(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null) };
  }
  if (res.status === 401) return { kind: 'logged-out' };
  const message = String(json?.error ?? json?.message ?? `Mise refusée (HTTP ${res.status}).`);
  return { kind: 'refused', message, minimum: parseMinimumFromError(message) };
}

