import { z } from 'zod';

/** Raretés connues du jeu, de la plus commune à la plus rare. */
export const RARITIES = ['C', 'PC', 'R', 'SR', 'UR', 'L'] as const;
export const raritySchema = z.enum(RARITIES);
export type Rarity = z.infer<typeof raritySchema>;

/** Horodatage en millisecondes depuis l'epoch (Date.now()). */
const timestamp = z.number().int().nonnegative();
const id = z.string().min(1);

/**
 * Une carte du jeu, possédée ou non (utile pour la page des familles).
 * Remplie à partir de l'objet `card` des réponses du site.
 */
export const cardSchema = z.object({
  card_id: id,
  /** wikipedia_title côté site. */
  name: z.string(),
  rarity: raritySchema,
  image_url: z.string().nullable(),
  /** Le site masque l'image de certaines cartes. */
  hide_image: z.boolean(),
  wikipedia_url: z.string().nullable(),
  category: z.string().nullable(),
  atk: z.number().nullable(),
  def: z.number().nullable(),
  updated_at: timestamp,
});
export type Card = z.infer<typeof cardSchema>;

/** Une étiquette du joueur sur le site. Son id servira à la relier aux familles. */
export const tagSchema = z.object({
  tag_id: id,
  name: z.string(),
  color: z.string().nullable(),
  updated_at: timestamp,
});
export type Tag = z.infer<typeof tagSchema>;

/** Un exemplaire possédé. Une ligne par copie ; le nom et l'image sont dans cards. */
export const copySchema = z.object({
  copy_id: id,
  card_id: id,
  rarity: raritySchema,
  shiny: z.boolean(),
  /** Exemplaire mis en favori sur le site. */
  starred: z.boolean(),
  /** Date d'obtention (obtained_at côté site). */
  added_at: timestamp,
  /** Ids des étiquettes (table tags). */
  tags: z.array(id),
});
export type Copy = z.infer<typeof copySchema>;

/**
 * Prix d'une carte dans une rareté, issu de /api/marketplace/cards/{uuid}/price-history :
 * la semaine la plus récente parmi les 4 semaines complètes précédant la semaine courante
 * (voir src/lib/prices/history.ts).
 */
export const priceSchema = z
  .object({
    card_id: id,
    rarity: raritySchema,
    /** Nombre de ventes de la semaine retenue ; 0 = invendue sur le dernier mois. */
    count: z.number().int().nonnegative(),
    /** null quand count vaut 0. */
    avg: z.number().nonnegative().nullable(),
    min: z.number().nonnegative().nullable(),
    max: z.number().nonnegative().nullable(),
    /** Début (lundi, AAAA-MM-JJ) de la semaine retenue ; null quand count vaut 0. */
    stats_date: z.iso.date().nullable(),
    /** Date du chargement, pour savoir quand recharger. */
    loaded_at: timestamp,
  })
  .refine((p) => (p.count === 0) === (p.stats_date === null), {
    message: 'stats_date doit être null si et seulement si count vaut 0',
  });
export type Price = z.infer<typeof priceSchema>;

/**
 * Demande de prix en attente, traitée par le job unique du service worker.
 * La clé [card_id+rarity] évite les doublons ; la plus petite priorité passe en premier.
 */
export const queuedPriceSchema = z.object({
  card_id: id,
  rarity: raritySchema,
  priority: z.number().int().nonnegative(),
  enqueued_at: timestamp,
  /** Échecs déjà subis (hors limite du site et session absente). */
  attempts: z.number().int().nonnegative(),
});
export type QueuedPrice = z.infer<typeof queuedPriceSchema>;

/**
 * Une mise en vente de l'utilisateur. Mettre une carte en vente la retire de la collection ;
 * si elle ne se vend pas, elle revient avec un nouveau copy_id.
 * Le statut reste une chaîne libre tant que les valeurs de l'API ne sont pas figées
 * (vues jusqu'ici : 'active', 'settled_sold').
 */
export const listingSchema = z.object({
  /** Id de la vente renvoyé par le site, ou « copy:<copy_id> » s'il n'en renvoie pas. */
  listing_id: id,
  card_id: id,
  /** Exemplaire mis en vente (il a quitté copies). */
  copy_id: id,
  rarity: raritySchema,
  /** État de l'exemplaire au moment de la vente, pour le restaurer s'il revient invendu. */
  shiny: z.boolean(),
  starred: z.boolean(),
  tags: z.array(id),
  price: z.number().nonnegative(),
  status: z.string().min(1),
  listed_at: timestamp,
  closed_at: timestamp.nullable(),
});
export type Listing = z.infer<typeof listingSchema>;

/**
 * Une famille : un ensemble de cartes choisies par le joueur.
 * Une carte y figure par son card_id, quelle que soit la rareté de l'exemplaire possédé.
 * Toute carte d'une famille est aussi dans cards : la page n'a pas besoin du site pour l'afficher.
 */
export const familySchema = z.object({
  family_id: id,
  name: z.string().trim().min(1).max(80),
  card_ids: z.array(id),
  /** Carte choisie comme image de la famille ; null : première carte possédée avec une image. */
  cover_card_id: id.nullable(),
  created_at: timestamp,
  updated_at: timestamp,
});
export type Family = z.infer<typeof familySchema>;

/**
 * Une carte tirée à l'ouverture d'un paquet (journal des tirages, pour les statistiques par rareté).
 * Une ligne par carte tirée : rejouer la même réponse du site ne compte pas deux fois.
 */
export const pullSchema = z.object({
  /**
   * Id de l'exemplaire tiré (user_card_id, le copy_id de copies). À défaut,
   * « pack:<packs_last_regen_at>:<packs_remaining>:<position> », stable pour une même réponse.
   */
  pull_id: id,
  card_id: id,
  rarity: raritySchema,
  shiny: z.boolean(),
  pulled_at: timestamp,
});
export type Pull = z.infer<typeof pullSchema>;
