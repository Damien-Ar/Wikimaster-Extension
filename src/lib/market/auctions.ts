import { z } from 'zod';
import type { WikiMasterDB } from '../db/db';
import { raritySchema, type Card, type Rarity } from '../db/schemas';
import { enqueuePrices, PRIORITY } from '../prices/queue';

/**
 * Enchères vues sur le marché : GET /api/marketplace (liste : { auctions: [...] }) et
 * GET /api/marketplace/{id} (détail : { auction }). Chaque enchère porte sa carte du catalogue
 * et snapshot_rarity, la rareté de l'exemplaire vendu (comme le legacy).
 */
const auctionSchema = z.object({
  id: z.string().nullish(),
  card_id: z.string().min(1).nullish(),
  snapshot_rarity: raritySchema.nullish(),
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

export type SeenAuction = { auction_id: string | null; card_id: string; name: string; rarity: Rarity; card: Card };

/** Enchères d'une réponse du marché, liste ou détail ; les entrées inattendues sont ignorées. */
export function parseAuctions(json: unknown, now: number): SeenAuction[] {
  const body = json as { auction?: unknown; auctions?: unknown } | null;
  const raw = Array.isArray(body?.auctions) ? body.auctions : body?.auction ? [body.auction] : [];
  const seen: SeenAuction[] = [];
  for (const item of raw) {
    const parsed = auctionSchema.safeParse(item);
    if (!parsed.success) continue;
    const { card: c, snapshot_rarity, card_id, id } = parsed.data;
    const card: Card = {
      card_id: card_id ?? c.id,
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
    seen.push({ auction_id: id ?? null, card_id: card.card_id, name: card.name, rarity: snapshot_rarity ?? c.rarity, card });
  }
  return seen;
}

/**
 * Enregistre les cartes vues sur le marché dans cards (catalogue, possédées ou non).
 * inspect : page d'une enchère, son prix passe en file (priorité écran) ; dans la liste, rien n'est chargé.
 */
export async function recordAuctions(
  db: WikiMasterDB,
  json: unknown,
  { inspect, now = Date.now() }: { inspect: boolean; now?: number },
): Promise<{ auctions: Omit<SeenAuction, 'card'>[]; enqueued: number }> {
  const seen = parseAuctions(json, now);
  if (seen.length) await db.cards.bulkPut([...new Map(seen.map((s) => [s.card_id, s.card])).values()]);
  const enqueued =
    inspect && seen.length
      ? await enqueuePrices(
          db,
          seen.map((s) => ({ card_id: s.card_id, rarity: s.rarity })),
          PRIORITY.inspected,
          { now },
        )
      : 0;
  return { auctions: seen.map(({ card: _card, ...rest }) => rest), enqueued };
}
