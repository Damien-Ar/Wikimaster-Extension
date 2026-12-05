import { z } from 'zod';
import { raritySchema, type Card } from '../db/schemas';

const rowSchema = z.object({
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

/** Ligne Supabase de la table cards (seule ou dans un tableau PostgREST) → carte du catalogue local. */
export function cardFromSupabaseRow(row: unknown, now: number): Card | null {
  const parsed = rowSchema.safeParse(Array.isArray(row) ? row[0] : row);
  if (!parsed.success) return null;
  const c = parsed.data;
  return {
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
}
