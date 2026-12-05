import type { WikiMasterDB } from '../db/db';
import type { Price, Rarity } from '../db/schemas';
import { needsReload } from './history';
import { enqueuePrices, PRIORITY, type PriceRequest } from './queue';

/** Normalise un titre de carte pour comparer le texte affiché et le nom stocké. */
export function normalizeTitle(value: string): string {
  return value.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** Une carte vue à l'écran : son titre et, si on l'a lue, sa rareté. */
export type ShownCard = { name: string; rarity: Rarity | null };

export type ShownCardPrice = {
  name: string;
  rarity: Rarity | null;
  /** null : carte absente de la table cards (collection pas encore chargée). */
  card_id: string | null;
  price: Price | null;
  /** Un (re)chargement est en file pour ce prix. */
  pending: boolean;
};

/**
 * Retrouve les cartes affichées dans cards, renvoie leurs prix et, si enqueue, met en file (priorité écran)
 * ceux qui manquent ou doivent être rechargés.
 */
export async function pricesForShownCards(
  db: WikiMasterDB,
  shown: readonly ShownCard[],
  now: number = Date.now(),
  /** false : on affiche seulement ce qui est en base (cartes du marché, avant inspection). */
  { enqueue = true }: { enqueue?: boolean } = {},
): Promise<{ results: ShownCardPrice[]; enqueued: number }> {
  const names = [...new Set(shown.map((s) => normalizeTitle(s.name)))];
  const cards = await db.cards.where('name').anyOf(names).toArray();
  const byName = new Map<string, typeof cards>();
  for (const card of cards) {
    const key = normalizeTitle(card.name);
    byName.set(key, [...(byName.get(key) ?? []), card]);
  }

  const resolved = shown.map((s) => {
    const name = normalizeTitle(s.name);
    const candidates = byName.get(name) ?? [];
    // Plusieurs cartes du même nom : la rareté affichée départage.
    const card = candidates.find((c) => c.rarity === s.rarity) ?? candidates[0] ?? null;
    return { name: s.name, rarity: s.rarity ?? card?.rarity ?? null, card_id: card?.card_id ?? null };
  });

  const keys = resolved.filter((r) => r.card_id && r.rarity) as { name: string; rarity: Rarity; card_id: string }[];
  const pairs = keys.map((r) => [r.card_id, r.rarity] as [string, Rarity]);
  const prices = await db.prices.bulkGet(pairs);
  const priceByKey = new Map(keys.map((r, i) => [`${r.card_id}|${r.rarity}`, prices[i] ?? null]));

  const toLoad: PriceRequest[] = keys
    .filter((r) => needsReload(priceByKey.get(`${r.card_id}|${r.rarity}`) ?? undefined, now))
    .map((r) => ({ card_id: r.card_id, rarity: r.rarity }));
  const enqueued = enqueue && toLoad.length ? await enqueuePrices(db, toLoad, PRIORITY.visible, { now }) : 0;

  const queued = await db.price_queue.bulkGet(pairs);
  const pendingKeys = new Set(pairs.filter((_, i) => queued[i]).map(([c, r]) => `${c}|${r}`));

  const results = resolved.map((r) => {
    const key = `${r.card_id}|${r.rarity}`;
    return { ...r, price: priceByKey.get(key) ?? null, pending: pendingKeys.has(key) };
  });
  return { results, enqueued };
}
