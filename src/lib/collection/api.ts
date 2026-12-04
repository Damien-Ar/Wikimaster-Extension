import { z } from 'zod';
import { getJson, type FetchLike } from '../api/client';
import { raritySchema, type Card, type Copy } from '../db/schemas';

/**
 * Réponse de GET /api/my-collection?sort=…&page=…&stats=0 (pages numérotées à partir de 0).
 * Seuls les champs utilisés sont décrits ; les autres sont ignorés.
 */
const tagSchema = z.union([
  z.object({ name: z.string() }),
  z.object({ tag: z.object({ name: z.string() }) }).transform((t) => t.tag),
  z.string().transform((name) => ({ name })),
]);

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
  tags: z.array(tagSchema).nullish(),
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
});

export type CollectionSort = 'added' | 'rarity';

export function collectionPagePath(page: number, sort: CollectionSort = 'added'): string {
  return `/api/my-collection?sort=${sort}&page=${page}&stats=0`;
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
    tags: [...new Set((entry.tags ?? []).map((t) => t.name.trim()).filter(Boolean))],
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

export type ParsedCollectionPage = {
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
  const rejected: ParsedCollectionPage['rejected'] = [];
  let grouped = 0;

  page.collection.forEach((raw, index) => {
    const result = collectionEntrySchema.safeParse(raw);
    if (result.success) {
      copies.push(entryToCopy(result.data));
      cards.set(result.data.card.id, entryToCard(result.data, now));
      if (result.data.count > 1) grouped += 1;
    }
    else rejected.push({ index, issues: z.prettifyError(result.error) });
  });

  return { copies, cards: [...cards.values()], rejected, grouped, total: page.total ?? null };
}

export async function fetchCollectionPage(
  page: number,
  { sort = 'added', fetchImpl }: { sort?: CollectionSort; fetchImpl?: FetchLike } = {},
): Promise<ParsedCollectionPage> {
  return parseCollectionPage(await getJson(collectionPagePath(page, sort), fetchImpl));
}
