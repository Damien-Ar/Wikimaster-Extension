import { z } from 'zod';
import { getJson, type FetchLike } from '../api/client';
import type { WikiMasterDB } from '../db/db';
import { RARITIES, raritySchema, type Card, type Rarity } from '../db/schemas';

/**
 * Recherche dans le catalogue du site : GET /api/cards?page=…&q=…&rarity=…&sort=name[&wishlist=1].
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
};

/** Le site trie toujours par nom ; rarity= une fois par rareté, wishlist=1 seulement si le filtre est actif. */
export function catalogPath({ query, rarities, wishlist, page }: CatalogQuery): string {
  const params = new URLSearchParams({ page: String(Math.max(0, Math.trunc(page))) });
  const q = query.trim();
  if (q) params.set('q', q);
  for (const rarity of SITE_RARITY_ORDER) if (rarities.includes(rarity)) params.append('rarity', rarity);
  params.set('sort', 'name');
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
