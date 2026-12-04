import { z } from 'zod';
import { getJson, type FetchLike } from '../api/client';
import { RARITIES, raritySchema, type Card, type Copy, type Rarity, type Tag } from '../db/schemas';

/**
 * Réponse de GET /api/my-collection?sort=…&page=…&stats=0|1 (pages numérotées à partir de 0).
 * Seuls les champs utilisés sont décrits ; les autres sont ignorés.
 */
const apiTagFields = z.object({ id: z.string().min(1), name: z.string(), color: z.string().nullish() });
/** Étiquette telle que le site la renvoie : à plat, ou imbriquée sous `tag`. */
const apiTagSchema = z.union([apiTagFields, z.object({ tag: apiTagFields }).transform((t) => t.tag)]);
export type ApiTag = z.infer<typeof apiTagSchema>;

export const collectionEntrySchema = z.object({
  /** Identifiant de l'exemplaire possédé. */
  id: z.string().min(1),
  card_id: z.string().min(1).optional(),
  is_shiny: z.boolean().optional().default(false),
  starred: z.boolean().optional().default(false),
  /** Nombre d'exemplaires regroupés dans l'entrée (1 en pratique avec sort=added). */
  count: z.number().int().positive().optional().default(1),
  /** Date d'obtention de l'exemplaire. */
  obtained_at: z.string(),
  tags: z.array(apiTagSchema).nullish(),
  card: z.object({
    id: z.string().min(1),
    wikipedia_title: z.string(),
    rarity: raritySchema,
    image_url: z.string().nullish(),
    hide_image: z.boolean().nullish(),
    wikipedia_url: z.string().nullish(),
    category: z.string().nullish(),
    atk: z.number().nullish(),
    def: z.number().nullish(),
  }),
});
export type CollectionEntry = z.infer<typeof collectionEntrySchema>;

export const collectionPageSchema = z.object({
  /** Entrées brutes ; chacune est validée à part pour qu'une ligne inattendue ne bloque pas la page. */
  collection: z.array(z.unknown()),
  /** null avec stats=0. */
  total: z.number().int().nonnegative().nullish(),
  /** Étiquettes du joueur (remplies avec stats=1). Validées une à une. */
  tagOptions: z.array(z.unknown()).nullish(),
});

export type CollectionSort = 'added' | 'rarity';

/**
 * stats=1 (sur la première page, comme l'ancienne extension) ajoute total, rarityCounts
 * et tagOptions, la liste complète des étiquettes du joueur.
 */
export function collectionPagePath(
  page: number,
  { sort = 'added', rarities = [], stats = page === 0 }: { sort?: CollectionSort; rarities?: readonly Rarity[]; stats?: boolean } = {},
): string {
  // Un paramètre rarity= par rareté ; aucun quand elles sont toutes demandées, comme le fait le site.
  const wanted = RARITIES.filter((r) => rarities.includes(r));
  const filter = wanted.length && wanted.length < RARITIES.length ? wanted.map((r) => `&rarity=${r}`).join('') : '';
  return `/api/my-collection?sort=${sort}${filter}&page=${page}&stats=${stats ? 1 : 0}`;
}

/** Convertit une entrée de l'API en ligne de la table copies. */
export function entryToCopy(entry: CollectionEntry): Copy {
  const addedAt = Date.parse(entry.obtained_at);
  return {
    copy_id: entry.id,
    card_id: entry.card_id ?? entry.card.id,
    rarity: entry.card.rarity,
    shiny: entry.is_shiny,
    starred: entry.starred,
    added_at: Number.isFinite(addedAt) ? addedAt : 0,
    tags: [...new Set((entry.tags ?? []).map((t) => t.id))],
  };
}

/** Extrait la carte d'une entrée pour la table cards. */
export function entryToCard(entry: CollectionEntry, now: number = Date.now()): Card {
  const { card } = entry;
  return {
    card_id: card.id,
    name: card.wikipedia_title,
    rarity: card.rarity,
    image_url: card.image_url || null,
    hide_image: card.hide_image ?? false,
    wikipedia_url: card.wikipedia_url ?? null,
    category: card.category ?? null,
    atk: card.atk ?? null,
    def: card.def ?? null,
    updated_at: now,
  };
}

function toTag(tag: ApiTag, now: number): Tag {
  return { tag_id: tag.id, name: tag.name.trim(), color: tag.color ?? null, updated_at: now };
}

export type ParsedCollectionPage = {
  /** Étiquettes distinctes vues sur la page (entrées et tagOptions). */
  tags: Tag[];
  copies: Copy[];
  /** Cartes distinctes de la page. */
  cards: Card[];
  /** Entrées ignorées car leur forme ne correspond pas au schéma. */
  rejected: { index: number; issues: string }[];
  /** Entrées avec count > 1 : une seule ligne est écrite, à traiter si le cas se présente. */
  grouped: number;
  total: number | null;
};

export function parseCollectionPage(json: unknown, now: number = Date.now()): ParsedCollectionPage {
  const page = collectionPageSchema.parse(json);
  const copies: Copy[] = [];
  const cards = new Map<string, Card>();
  const tags = new Map<string, Tag>();
  for (const raw of page.tagOptions ?? []) {
    const tag = apiTagSchema.safeParse(raw);
    if (tag.success) tags.set(tag.data.id, toTag(tag.data, now));
  }
  const rejected: ParsedCollectionPage['rejected'] = [];
  let grouped = 0;

  page.collection.forEach((raw, index) => {
    const result = collectionEntrySchema.safeParse(raw);
    if (result.success) {
      copies.push(entryToCopy(result.data));
      cards.set(result.data.card.id, entryToCard(result.data, now));
      for (const tag of result.data.tags ?? []) tags.set(tag.id, toTag(tag, now));
      if (result.data.count > 1) grouped += 1;
    }
    else rejected.push({ index, issues: z.prettifyError(result.error) });
  });

  return { tags: [...tags.values()], copies, cards: [...cards.values()], rejected, grouped, total: page.total ?? null };
}

export async function fetchCollectionPage(
  page: number,
  { sort = 'added', fetchImpl }: { sort?: CollectionSort; fetchImpl?: FetchLike } = {},
): Promise<ParsedCollectionPage> {
  return parseCollectionPage(await getJson(collectionPagePath(page, { sort }), fetchImpl));
}
