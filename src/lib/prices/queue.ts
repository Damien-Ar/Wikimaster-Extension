import type { WikiMasterDB } from '../db/db';
import type { Copy, QueuedPrice, Rarity } from '../db/schemas';
import { needsReload } from './history';

/**
 * Plus petit = plus urgent ; à priorité égale, la demande la plus ancienne passe d'abord.
 * Les familles ajoutent 5 pour leur page liste (FAMILY_PRICE_PRIORITY).
 */
export const PRIORITY = {
  /** Carte ou enchère inspectée : passe avant tout le reste. */
  inspected: 0,
  /** Prix affiché à l'écran (badges, page d'une famille). */
  visible: 1,
  /** Balayage de la collection. */
  collection: 10,
} as const;

export type PriceRequest = { card_id: string; rarity: Rarity };

/**
 * Ajoute des demandes de prix à la file. Les prix encore à jour sont ignorés (sauf `force`),
 * une demande déjà en file garde sa place et prend la priorité la plus urgente.
 * Renvoie le nombre de demandes ajoutées ou remontées.
 */
export async function enqueuePrices(
  db: WikiMasterDB,
  requests: readonly PriceRequest[],
  priority: number,
  { now = Date.now(), force = false }: { now?: number; force?: boolean } = {},
): Promise<number> {
  const keys = [...new Map(requests.map((r) => [`${r.card_id}|${r.rarity}`, r] as const)).values()];
  return db.transaction('rw', db.prices, db.price_queue, async () => {
    const pairs = keys.map((r) => [r.card_id, r.rarity] as [string, Rarity]);
    const [prices, queued] = await Promise.all([db.prices.bulkGet(pairs), db.price_queue.bulkGet(pairs)]);
    const writes: QueuedPrice[] = [];
    keys.forEach((r, i) => {
      if (!force && !needsReload(prices[i], now)) return;
      const existing = queued[i];
      if (existing && existing.priority <= priority) return;
      writes.push({
        card_id: r.card_id,
        rarity: r.rarity,
        priority: Math.min(priority, existing?.priority ?? priority),
        enqueued_at: existing?.enqueued_at ?? now,
        attempts: existing?.attempts ?? 0,
      });
    });
    await db.price_queue.bulkPut(writes);
    return writes.length;
  });
}

/** Met en file les prix d'exemplaires (carte + rareté de l'exemplaire), priorité collection. */
export function enqueueCollectionCopies(db: WikiMasterDB, copies: readonly Pick<Copy, 'card_id' | 'rarity'>[], now = Date.now()) {
  return enqueuePrices(
    db,
    copies.map((c) => ({ card_id: c.card_id, rarity: c.rarity })),
    PRIORITY.collection,
    { now },
  );
}

/** Met en file les prix de toute la collection. */
export async function enqueueCollectionPrices(db: WikiMasterDB, options?: { now?: number; force?: boolean }) {
  const requests: PriceRequest[] = [];
  await db.copies.each((c) => requests.push({ card_id: c.card_id, rarity: c.rarity }));
  return enqueuePrices(db, requests, PRIORITY.collection, options);
}

/**
 * Carte inspectée sur le site : son prix passe en tête de file, pour les raretés de ses exemplaires
 * (à défaut, celle du catalogue). Un prix à jour n'est pas redemandé.
 */
export async function enqueueInspectedCard(db: WikiMasterDB, card_id: string, now = Date.now()): Promise<number> {
  const rarities = new Set<Rarity>();
  await db.copies.where('card_id').equals(card_id).each((c) => rarities.add(c.rarity));
  if (!rarities.size) {
    const card = await db.cards.get(card_id);
    if (card) rarities.add(card.rarity);
  }
  return enqueuePrices(db, [...rarities].map((rarity) => ({ card_id, rarity })), PRIORITY.inspected, { now });
}
