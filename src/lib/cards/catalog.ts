import { z } from 'zod';
import { getJson, NotLoggedInError, RateLimitedError, type FetchLike } from '../api/client';
import type { WikiMasterDB } from '../db/db';
import { RARITIES, raritySchema, type Card, type Rarity } from '../db/schemas';
import { parseFriendOwners, recordFriendOwners } from '../friends/friends';

/**
 * Recherche dans le catalogue du site : GET /api/cards?page=…&q=…&rarity=…&sort=name|rarity[&wishlist=1].
 * Réponse : { cards: [...], searchHasMore: boolean, ownedCardIds?: [...] } ; chaque entrée est la carte,
 * à plat ou sous `card` (lecture du legacy, mapGlobalCard).
 */
const catalogCardSchema = z.object({
  id: z.string().min(1),
  wikipedia_title: z.string().min(1),
  rarity: raritySchema,
  image_url: z.string().nullish(),
  hide_image: z.boolean().nullish(),
  wikipedia_url: z.string().nullish(),
  category: z.string().nullish(),
  atk: z.number().nullish(),
  def: z.number().nullish(),
});

/** Ordre des raretés du sélecteur du site : de la plus rare à la plus commune. */
export const SITE_RARITY_ORDER: readonly Rarity[] = [...RARITIES].reverse();

export type CatalogQuery = {
  /** Texte cherché ; vide = pas de paramètre q. */
  query: string;
  rarities: readonly Rarity[];
  /** Seulement la liste de souhaits du joueur. */
  wishlist: boolean;
  /** Pages numérotées à partir de 0. */
  page: number;
  /** Tri du site ; par nom sans précision (recherche des familles). */
  sort?: 'name' | 'rarity';
};

/** Tri par nom par défaut ; rarity= une fois par rareté, wishlist=1 seulement si le filtre est actif. */
export function catalogPath({ query, rarities, wishlist, page, sort = 'name' }: CatalogQuery): string {
  const params = new URLSearchParams({ page: String(Math.max(0, Math.trunc(page))) });
  const q = query.trim();
  if (q) params.set('q', q);
  for (const rarity of SITE_RARITY_ORDER) if (rarities.includes(rarity)) params.append('rarity', rarity);
  params.set('sort', sort);
  if (wishlist) params.set('wishlist', '1');
  return `/api/cards?${params}`;
}

/** Cartes d'une réponse ; les entrées inattendues sont ignorées. hasMore vient de searchHasMore (comme le legacy). */
export function parseCatalogPage(json: unknown, now: number): { cards: Card[]; hasMore: boolean } {
  const body = json as { cards?: unknown; searchHasMore?: unknown } | null;
  const cards: Card[] = [];
  for (const item of Array.isArray(body?.cards) ? body.cards : []) {
    const raw = (item ?? {}) as { card_id?: unknown; card?: unknown };
    const parsed = catalogCardSchema.safeParse(raw.card && typeof raw.card === 'object' ? raw.card : raw);
    if (!parsed.success) continue;
    const c = parsed.data;
    cards.push({
      card_id: typeof raw.card_id === 'string' && raw.card_id ? raw.card_id : c.id,
      name: c.wikipedia_title,
      rarity: c.rarity,
      image_url: c.image_url || null,
      hide_image: c.hide_image ?? false,
      wikipedia_url: c.wikipedia_url ?? null,
      category: c.category ?? null,
      atk: c.atk ?? null,
      def: c.def ?? null,
      updated_at: now,
    });
  }
  return { cards, hasMore: body?.searchHasMore === true };
}

export type CatalogResult = {
  card: Pick<Card, 'card_id' | 'name' | 'rarity' | 'image_url' | 'hide_image'>;
  /** Exemplaires possédés d'après la collection de l'extension. */
  copies: number;
  in_family: boolean;
};

/**
 * Lit une page du catalogue et enregistre ses cartes dans cards (catalogue local, possédées ou non),
 * pour qu'elles puissent rejoindre une famille. La possession vient de copies.
 */
export async function searchCatalog(
  db: WikiMasterDB,
  query: CatalogQuery,
  { familyId = null, fetchImpl, now = Date.now() }: { familyId?: string | null; fetchImpl?: FetchLike; now?: number } = {},
): Promise<{ results: CatalogResult[]; hasMore: boolean; page: number }> {
  const { cards, hasMore } = parseCatalogPage(await getJson(catalogPath(query), fetchImpl), now);
  if (cards.length) await db.cards.bulkPut(cards);
  const ids = cards.map((c) => c.card_id);
  const [copies, family] = await Promise.all([
    ids.length ? db.copies.where('card_id').anyOf(ids).toArray() : [],
    familyId ? db.families.get(familyId) : undefined,
  ]);
  const counts = new Map<string, number>();
  for (const copy of copies) counts.set(copy.card_id, (counts.get(copy.card_id) ?? 0) + 1);
  const inFamily = new Set(family?.card_ids ?? []);
  return {
    page: query.page,
    hasMore,
    results: cards.map(({ card_id, name, rarity, image_url, hide_image }) => ({
      card: { card_id, name, rarity, image_url, hide_image },
      copies: counts.get(card_id) ?? 0,
      in_family: inFamily.has(card_id),
    })),
  };
}

/**
 * Liste de souhaits complète : GET /api/cards?page=…&sort=rarity&wishlist=1, pages lues tant que searchHasMore.
 * En plus des cartes, la réponse donne total, rarityCounts, ownedCardIds et wishlistCardIds ; le reste
 * friendOwners (amis qui possèdent les cartes) va dans friend_cards ;
 * le reste (friendPendingOfferKeys, summary, q_score…) est ignoré.
 */
export function wishlistPath(page: number): string {
  return catalogPath({ query: '', rarities: [], wishlist: true, page, sort: 'rarity' });
}

const idListSchema = z.array(z.unknown()).catch([]);
const ids = (value: unknown): string[] =>
  idListSchema.parse(value).filter((id): id is string => typeof id === 'string' && id.length > 0);

export type WishlistCard = Pick<Card, 'card_id' | 'name' | 'rarity' | 'image_url' | 'hide_image'>;

export type WishlistPage = {
  page: number;
  cards: WishlistCard[];
  hasMore: boolean;
  /** Nombre de cartes de la liste annoncé par le site ; null si absent. */
  total: number | null;
  /** Répartition par rareté annoncée par le site (raretés inconnues ignorées). */
  rarityCounts: Partial<Record<Rarity, number>>;
  /** Cartes de la liste déjà possédées, selon le site. */
  ownedCardIds: string[];
  /** Ids de la liste donnés à part par le site (contrôle des cartes lues). */
  wishlistCardIds: string[];
};

/** Lecture tolérante d'une page de la liste de souhaits ; cards contient aussi les fiches à enregistrer. */
export function parseWishlistPage(json: unknown, page: number, now: number): WishlistPage & { records: Card[] } {
  const { cards, hasMore } = parseCatalogPage(json, now);
  const body = (json ?? {}) as { total?: unknown; rarityCounts?: unknown; ownedCardIds?: unknown; wishlistCardIds?: unknown };
  const total = typeof body.total === 'number' && Number.isFinite(body.total) && body.total >= 0 ? Math.trunc(body.total) : null;
  const rarityCounts: Partial<Record<Rarity, number>> = {};
  if (body.rarityCounts && typeof body.rarityCounts === 'object') {
    for (const [key, value] of Object.entries(body.rarityCounts)) {
      const rarity = raritySchema.safeParse(key);
      if (rarity.success && typeof value === 'number' && Number.isFinite(value) && value >= 0) rarityCounts[rarity.data] = value;
    }
  }
  return {
    page,
    hasMore,
    total,
    rarityCounts,
    ownedCardIds: ids(body.ownedCardIds),
    wishlistCardIds: ids(body.wishlistCardIds),
    cards: cards.map(({ card_id, name, rarity, image_url, hide_image }) => ({ card_id, name, rarity, image_url, hide_image })),
    records: cards,
  };
}

/**
 * Issue de la lecture d'une page, transmise telle quelle au script de contenu (le message ne garde que le texte
 * des erreurs) : la limite du site et l'absence de session sont des réponses, pas des erreurs.
 */
export type WishlistPageOutcome =
  | { status: 'ok'; page: WishlistPage }
  | { status: 'rate-limited'; retryAfterMs: number }
  | { status: 'not-logged-in' };

/** Lit une page de la liste de souhaits (service worker, cookies du site) et enregistre ses cartes dans cards. */
export async function readWishlistPage(
  db: WikiMasterDB,
  page: number,
  { fetchImpl, now = Date.now() }: { fetchImpl?: FetchLike; now?: number } = {},
): Promise<WishlistPageOutcome> {
  let json: unknown;
  try {
    json = await getJson(wishlistPath(page), fetchImpl);
  } catch (err) {
    if (err instanceof RateLimitedError) return { status: 'rate-limited', retryAfterMs: err.retryAfterMs };
    if (err instanceof NotLoggedInError) return { status: 'not-logged-in' };
    throw err;
  }
  const { records, ...parsed } = parseWishlistPage(json, page, now);
  if (records.length) await db.cards.bulkPut(records);
  const owners = parseFriendOwners(json);
  if (owners) await recordFriendOwners(db, records.map((c) => c.card_id), owners);
  return { status: 'ok', page: parsed };
}
