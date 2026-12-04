import { z } from 'zod';
import type { WikiMasterDB } from '../db/db';
import { raritySchema, type Card, type Copy, type Tag } from '../db/schemas';
import { enqueueCollectionCopies } from '../prices/queue';

/**
 * Réponse de POST /api/packs/open (ouverture d'un paquet sur le site).
 * cards[] : cartes du catalogue tirées (id = card_id), avec user_card_id = id du nouvel exemplaire.
 * owned_copies[] : exemplaires du joueur pour ces cartes (y compris d'anciens exemplaires).
 */
const packCardSchema = z.object({
  id: z.string().min(1),
  wikipedia_title: z.string(),
  rarity: raritySchema,
  image_url: z.string().nullish(),
  hide_image: z.boolean().nullish(),
  wikipedia_url: z.string().nullish(),
  category: z.string().nullish(),
  atk: z.number().nullish(),
  def: z.number().nullish(),
  user_card_id: z.string().min(1).nullish(),
});

/** Étiquette d'un exemplaire : forme exacte non observée (liste vide dans les trames vues). */
const copyTagSchema = z.union([
  z.object({ tag_id: z.string().min(1) }).transform((t) => ({ id: t.tag_id, tag: null })),
  z
    .object({ tag: z.object({ id: z.string().min(1), name: z.string(), color: z.string().nullish() }) })
    .transform((t) => ({ id: t.tag.id, tag: t.tag })),
  z.object({ id: z.string().min(1), name: z.string(), color: z.string().nullish() }).transform((t) => ({ id: t.id, tag: t })),
]);

const ownedCopySchema = z.object({
  id: z.string().min(1),
  card_id: z.string().min(1),
  starred: z.boolean().nullish(),
  is_shiny: z.boolean().nullish(),
  user_card_tags: z.array(z.unknown()).nullish(),
});

export const packOpeningSchema = z.object({
  cards: z.array(z.unknown()),
  owned_copies: z.array(z.unknown()).nullish(),
  packs_remaining: z.number().nullish(),
});

export type PackOpening = { cards: Card[]; copies: Copy[]; tags: Tag[] };

/** Convertit la réponse en lignes cards / copies / tags. Les entrées inattendues sont ignorées une à une. */
export function parsePackOpening(json: unknown, now: number): PackOpening {
  const body = packOpeningSchema.parse(json);
  const cards = new Map<string, Card>();
  const copies = new Map<string, Copy>();
  const tags = new Map<string, Tag>();

  const owned = new Map<string, z.infer<typeof ownedCopySchema>>();
  for (const raw of body.owned_copies ?? []) {
    const parsed = ownedCopySchema.safeParse(raw);
    if (parsed.success) owned.set(parsed.data.id, parsed.data);
  }

  const toCopy = (copyId: string, card: Card): Copy => {
    const info = owned.get(copyId);
    const tagIds: string[] = [];
    for (const raw of info?.user_card_tags ?? []) {
      const tag = copyTagSchema.safeParse(raw);
      if (!tag.success) continue;
      tagIds.push(tag.data.id);
      if (tag.data.tag) {
        tags.set(tag.data.id, { tag_id: tag.data.id, name: tag.data.tag.name.trim(), color: tag.data.tag.color ?? null, updated_at: now });
      }
    }
    return {
      copy_id: copyId,
      card_id: card.card_id,
      rarity: card.rarity,
      shiny: info?.is_shiny ?? false,
      starred: info?.starred ?? false,
      // Pas de date d'obtention dans la réponse : celle de l'ouverture.
      added_at: now,
      tags: [...new Set(tagIds)],
    };
  };

  for (const raw of body.cards) {
    const parsed = packCardSchema.safeParse(raw);
    if (!parsed.success) continue;
    const c = parsed.data;
    const card: Card = {
      card_id: c.id,
      name: c.wikipedia_title,
      rarity: c.rarity,
      image_url: c.image_url || null,
      hide_image: c.hide_image ?? false,
      wikipedia_url: c.wikipedia_url ?? null,
      category: c.category ?? null,
      atk: c.atk ?? null,
      def: c.def ?? null,
      updated_at: now,
    };
    cards.set(card.card_id, card);
    if (c.user_card_id) copies.set(c.user_card_id, toCopy(c.user_card_id, card));
  }

  // Anciens exemplaires des mêmes cartes cités dans owned_copies.
  for (const info of owned.values()) {
    const card = cards.get(info.card_id);
    if (card && !copies.has(info.id)) copies.set(info.id, toCopy(info.id, card));
  }

  return { cards: [...cards.values()], copies: [...copies.values()], tags: [...tags.values()] };
}

export type PackApplyResult = { added: number; updated: number; pricesQueued: number };

/**
 * Ajoute à la base les cartes et exemplaires d'un paquet ouvert. Idempotent : un exemplaire déjà connu
 * garde sa date d'ajout, seuls favori / brillante / étiquettes sont mis à jour.
 */
export async function applyPackOpening(db: WikiMasterDB, json: unknown, now: number = Date.now()): Promise<PackApplyResult> {
  const pack = parsePackOpening(json, now);
  let added = 0;
  await db.transaction('rw', db.cards, db.copies, db.tags, async () => {
    const existing = await db.copies.bulkGet(pack.copies.map((c) => c.copy_id));
    const rows = pack.copies.map((copy, i) => {
      const known = existing[i];
      if (!known) added += 1;
      return known ? { ...copy, added_at: known.added_at } : copy;
    });
    await db.tags.bulkPut(pack.tags);
    await db.cards.bulkPut(pack.cards);
    await db.copies.bulkPut(rows);
  });
  const pricesQueued = await enqueueCollectionCopies(db, pack.copies, now);
  return { added, updated: pack.copies.length - added, pricesQueued };
}

/** Ouverture de paquet : /api/packs/open sur le site (comme isPacksOpenApi du legacy). */
export function isPackOpening(url: string, origin: string): boolean {
  try {
    const parsed = new URL(url, origin);
    return parsed.origin === origin && parsed.pathname.replace(/\/$/, '') === '/api/packs/open';
  } catch {
    return false;
  }
}
