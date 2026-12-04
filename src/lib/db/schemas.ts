import { z } from 'zod';

/** Raretés connues du jeu, de la plus commune à la plus rare. */
export const RARITIES = ['C', 'PC', 'R', 'SR', 'UR', 'L'] as const;
export const raritySchema = z.enum(RARITIES);
export type Rarity = z.infer<typeof raritySchema>;

/** Horodatage en millisecondes depuis l'epoch (Date.now()). */
const timestamp = z.number().int().nonnegative();
const id = z.string().min(1);

/** Un exemplaire possédé. Une ligne par copie. */
export const copySchema = z.object({
  copy_id: id,
  card_id: id,
  rarity: raritySchema,
  shiny: z.boolean(),
  /** Exemplaire mis en favori sur le site. */
  starred: z.boolean(),
  /** Date d'obtention (obtained_at côté site). */
  added_at: timestamp,
  tags: z.array(z.string().min(1)),
  /** Nom et image de la carte, gardés pour nos propres écrans. */
  name: z.string(),
  image_url: z.string(),
});
export type Copy = z.infer<typeof copySchema>;

/**
 * Prix de la dernière semaine pour une carte dans une rareté,
 * issu de /api/marketplace/cards/{uuid}/price-history (by_rarity[r].weekly).
 */
export const priceSchema = z.object({
  card_id: id,
  rarity: raritySchema,
  avg: z.number().nonnegative(),
  min: z.number().nonnegative(),
  max: z.number().nonnegative(),
  count: z.number().int().nonnegative(),
  updated_at: timestamp,
});
export type Price = z.infer<typeof priceSchema>;

/**
 * Une mise en vente de l'utilisateur. Mettre une carte en vente la retire de la collection ;
 * si elle ne se vend pas, elle revient avec un nouveau copy_id.
 * Le statut reste une chaîne libre tant que les valeurs de l'API ne sont pas figées
 * (vues jusqu'ici : 'active', 'settled_sold').
 */
export const listingSchema = z.object({
  listing_id: id,
  card_id: id,
  rarity: raritySchema,
  price: z.number().nonnegative(),
  status: z.string().min(1),
  listed_at: timestamp,
  closed_at: timestamp.nullable(),
});
export type Listing = z.infer<typeof listingSchema>;
