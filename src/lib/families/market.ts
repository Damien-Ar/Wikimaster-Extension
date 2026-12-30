import { z } from 'zod';
import { getJson, type FetchLike } from '../api/client';
import type { WikiMasterDB } from '../db/db';
import { raritySchema, type Rarity } from '../db/schemas';
import { recordAuctions } from '../market/auctions';

/**
 * Recherche des cartes manquantes d'une famille sur le marché (mode Marché de l'ancienne extension) :
 * GET /api/marketplace?page=…&limit=50&sort=recent&q=…, puis tri des enchères par card_id.
 * Les requêtes texte peuvent être larges : seul le card_id décide qu'une enchère correspond à une carte.
 */

export const MARKET_PAGE_SIZE = 50;
/** Pages lues au plus par requête (legacy : MAX_MARKET_PAGES_PER_CARD). */
export const MARKET_MAX_PAGES = 3;
/** Espacement entre deux requêtes, comme les pages de la collection. */
export const MARKET_GAP_MIN_MS = 1000;
export const MARKET_GAP_MAX_MS = 2000;

/** Mots trop courants pour servir de recherche (liste du legacy). */
const STOPWORDS = new Set([
  'avec', 'dans', 'pour', 'sans', 'sous', 'chez', 'entre', 'vers', 'plus', 'moins', 'ainsi', 'comme', 'dont',
  'leur', 'leurs', 'cette', 'celui', 'celle', 'ceux', 'elles', 'elle', 'groupe', 'type', 'genre', 'forme',
  'personne', 'personnes', 'article', 'the', 'and', 'from', 'with',
]);

/** Sans accents ni ponctuation, en minuscules. */
export function foldText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLocaleLowerCase('fr')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Mots utiles d'un titre : 4 lettres ou plus, ni nombre ni mot courant. */
export function titleTokens(title: string): string[] {
  return [...new Set(foldText(title).split(' '))].filter((t) => t.length >= 4 && !/^\d+$/.test(t) && !STOPWORDS.has(t));
}

/** Titre sans le qualificatif Wikipédia final entre parenthèses : « Mercure (planète) » → « Mercure ». */
export function mainTitle(title: string): string {
  return title.replace(/\s*[([{][^)\]}]*[)\]}]\s*$/, '').replace(/[,:;!?]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export type MarketQuery = { query: string; card_ids: string[] };

/**
 * Requêtes qui couvrent toutes les cartes : on prend à chaque tour le mot partagé par le plus de cartes
 * pas encore couvertes (au moins deux ; à égalité le plus long) ; les cartes restantes sont cherchées par leur titre principal.
 */
export function planMarketQueries(cards: readonly { card_id: string; name: string }[]): MarketQuery[] {
  const tokensOf = new Map(cards.map((c) => [c.card_id, titleTokens(c.name)]));
  const uncovered = new Set(cards.map((c) => c.card_id));
  const plan: MarketQuery[] = [];
  for (;;) {
    const coverage = new Map<string, string[]>();
    for (const id of uncovered) for (const token of tokensOf.get(id) ?? []) coverage.set(token, [...(coverage.get(token) ?? []), id]);
    let best: [string, string[]] | null = null;
    for (const entry of coverage) {
      // À couverture égale, le mot le plus long (plus distinctif, moins de résultats parasites).
      const better =
        !best ||
        entry[1].length > best[1].length ||
        (entry[1].length === best[1].length && (entry[0].length > best[0].length || (entry[0].length === best[0].length && entry[0] < best[0])));
      if (better) best = entry;
    }
    if (!best || best[1].length < 2) break;
    plan.push({ query: best[0], card_ids: best[1] });
    for (const id of best[1]) uncovered.delete(id);
  }
  const byQuery = new Map<string, string[]>();
  for (const card of cards) {
    if (!uncovered.has(card.card_id)) continue;
    const query = mainTitle(card.name) || card.name.trim();
    if (query.length < 2) continue;
    byQuery.set(query, [...(byQuery.get(query) ?? []), card.card_id]);
  }
  for (const [query, card_ids] of byQuery) plan.push({ query, card_ids });
  return plan;
}

/** Requêtes pour une seule carte : titre principal, titre complet, puis son mot le plus long (legacy). */
export function cardMarketQueries(name: string): string[] {
  const longest = [...titleTokens(name)].sort((a, b) => b.length - a.length)[0];
  const queries = [mainTitle(name), name.replace(/\s+/g, ' ').trim(), longest ?? ''];
  const seen = new Set<string>();
  return queries.filter((q) => {
    const key = foldText(q);
    if (key.length < 2 || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function marketSearchPath(query: string, page: number): string {
  const params = new URLSearchParams({ page: String(page), limit: String(MARKET_PAGE_SIZE), sort: 'recent', q: query });
  return `/api/marketplace?${params}`;
}

const offerSchema = z.object({
  id: z.string().min(1),
  card_id: z.string().min(1).nullish(),
  status: z.string().nullish(),
  snapshot_rarity: raritySchema.nullish(),
  is_shiny: z.boolean().nullish(),
  effective_bid: z.coerce.number().nullish(),
  current_bid: z.coerce.number().nullish(),
  listing_base_amount: z.coerce.number().nullish(),
  base_amount: z.coerce.number().nullish(),
  end_at: z.string().nullish(),
  seller: z.object({ username: z.string().nullish() }).nullish(),
  current_bidder: z.object({ id: z.string().nullish() }).nullish().catch(null),
  card: z.object({ id: z.string().min(1), rarity: raritySchema, is_shiny: z.boolean().nullish() }),
});

/** Une enchère en cours pour une carte. */
export type MarketOffer = {
  auction_id: string;
  card_id: string;
  /** Rareté de l'exemplaire vendu. */
  rarity: Rarity;
  shiny: boolean;
  /** Enchère actuelle, sinon prix de départ (ordre du legacy) ; null si inconnu. */
  price: number | null;
  end_at: string | null;
  seller: string | null;
  /** Id du meilleur enchérisseur ; null si personne n'a misé. */
  bidder_id: string | null;
};

const finite = (...values: (number | null | undefined)[]) => values.find((v): v is number => typeof v === 'number' && Number.isFinite(v)) ?? null;

/** Enchères actives d'une réponse du marché ; hasMore comme le legacy (hasMore, sinon page pleine). */
export function parseMarketOffers(json: unknown): { offers: MarketOffer[]; hasMore: boolean } {
  const body = json as { auctions?: unknown; hasMore?: unknown } | null;
  const raw = Array.isArray(body?.auctions) ? body.auctions : [];
  const offers: MarketOffer[] = [];
  for (const item of raw) {
    const parsed = offerSchema.safeParse(item);
    if (!parsed.success) continue;
    const a = parsed.data;
    if (a.status && a.status !== 'active') continue;
    offers.push({
      auction_id: a.id,
      card_id: a.card_id ?? a.card.id,
      rarity: a.snapshot_rarity ?? a.card.rarity,
      shiny: Boolean(a.is_shiny ?? a.card.is_shiny),
      price: finite(a.effective_bid, a.current_bid, a.listing_base_amount, a.base_amount),
      end_at: a.end_at ?? null,
      seller: a.seller?.username ?? null,
      bidder_id: a.current_bidder?.id ?? null,
    });
  }
  const hasMore = typeof body?.hasMore === 'boolean' ? body.hasMore : raw.length >= MARKET_PAGE_SIZE;
  return { offers, hasMore };
}

/**
 * Participation du joueur à une enchère : « leading » s'il est le meilleur enchérisseur, « outbid » s'il a misé
 * (liste « Mes enchères ») et a été dépassé, « bid » s'il a misé mais que son id est inconnu ; null sinon.
 */
export type OfferStatus = 'leading' | 'outbid' | 'bid' | null;

export function offerStatus(
  offer: Pick<MarketOffer, 'auction_id' | 'bidder_id'>,
  userId: string | null,
  myBidIds: ReadonlySet<string>,
): OfferStatus {
  if (userId && offer.bidder_id === userId) return 'leading';
  if (!myBidIds.has(offer.auction_id)) return null;
  return userId ? 'outbid' : 'bid';
}

/** Lit une page du marché ; ses cartes rejoignent cards (comme une liste du marché vue sur le site). */
export async function searchMarket(
  db: WikiMasterDB,
  query: string,
  page: number,
  { fetchImpl, now = Date.now() }: { fetchImpl?: FetchLike; now?: number } = {},
): Promise<{ offers: MarketOffer[]; hasMore: boolean }> {
  const json = await getJson(marketSearchPath(query, page), fetchImpl);
  await recordAuctions(db, json, { inspect: false, now });
  return parseMarketOffers(json);
}

/**
 * Annonce repliée : prix actuel strictement au-dessus du maximum. Restent visibles celles où le joueur participe
 * et celles dont le prix n'est pas connu.
 */
export function isTooExpensive(offer: Pick<MarketOffer, 'price'>, maxPrice: number | null, status: OfferStatus): boolean {
  return maxPrice !== null && status === null && offer.price !== null && offer.price > maxPrice;
}
