import type { WikiMasterDB } from '../db/db';
import { RARITIES, type Rarity } from '../db/schemas';

/**
 * Doublons (repris de features/duplicates.js du legacy) : cartes (même card_id) possédées en plusieurs
 * exemplaires. Un exemplaire brillant compte comme un exemplaire de la même carte ; une autre rareté est
 * une autre carte (autre card_id) et n'est donc pas un doublon.
 */
export type DuplicateRow = {
  card_id: string;
  name: string;
  rarity: Rarity;
  image_url: string | null;
  starred: boolean;
  copies: number;
  extra_copies: number;
  shiny_copies: number;
  /** Prix moyen unitaire ; null si absent ou invendue. */
  average: number | null;
  /** Valeur des exemplaires en trop ; null sans prix. */
  extra_value: number | null;
};

export type DuplicatesSummary = { cards: number; extra_copies: number; priced_cards: number; extra_value: number };

export type DuplicatesData = {
  rows: DuplicateRow[];
  summary: DuplicatesSummary;
  /** Toutes les raretés ont été lues au moins une fois par le chargement complet. */
  complete: boolean;
  /** Date de la lecture de la collection (la plus ancienne des raretés si complète), sinon null. */
  read_at: number | null;
};

/** Tri du legacy : nombre d'exemplaires, puis valeur des exemplaires en trop, puis nom. */
const byCopiesThenValue = (a: DuplicateRow, b: DuplicateRow) =>
  b.copies - a.copies || (b.extra_value ?? -Infinity) - (a.extra_value ?? -Infinity) || a.name.localeCompare(b.name, 'fr');

export function summarizeDuplicates(rows: readonly DuplicateRow[]): DuplicatesSummary {
  const priced = rows.filter((r) => r.extra_value !== null);
  return {
    cards: rows.length,
    extra_copies: rows.reduce((sum, r) => sum + r.extra_copies, 0),
    priced_cards: priced.length,
    extra_value: priced.reduce((sum, r) => sum + (r.extra_value ?? 0), 0),
  };
}

export async function buildDuplicates(
  db: WikiMasterDB,
  lastLoads: Partial<Record<Rarity, number>> = {},
): Promise<DuplicatesData> {
  const groups = new Map<string, { rarity: Rarity; copies: number; shiny: number; starred: boolean }>();
  await db.copies.each((c) => {
    const g = groups.get(c.card_id) ?? { rarity: c.rarity, copies: 0, shiny: 0, starred: false };
    g.copies += 1;
    if (c.shiny) g.shiny += 1;
    if (c.starred) g.starred = true;
    groups.set(c.card_id, g);
  });
  const ids = [...groups].filter(([, g]) => g.copies > 1).map(([id]) => id);
  const [cards, prices] = await Promise.all([
    db.cards.bulkGet(ids),
    db.prices.bulkGet(ids.map((id) => [id, groups.get(id)!.rarity] as [string, Rarity])),
  ]);

  const rows = ids.map((card_id, i): DuplicateRow => {
    const g = groups.get(card_id)!;
    const card = cards[i];
    const price = prices[i];
    const average = price && price.count > 0 ? price.avg : null;
    return {
      card_id,
      name: card?.name ?? card_id,
      rarity: g.rarity,
      image_url: card && !card.hide_image ? card.image_url : null,
      starred: g.starred,
      copies: g.copies,
      extra_copies: g.copies - 1,
      shiny_copies: g.shiny,
      average,
      extra_value: average === null ? null : average * (g.copies - 1),
    };
  });
  rows.sort(byCopiesThenValue);

  const loads = RARITIES.map((r) => lastLoads[r]).filter((t): t is number => typeof t === 'number');
  const complete = loads.length === RARITIES.length;
  return {
    rows,
    summary: summarizeDuplicates(rows),
    complete,
    read_at: loads.length ? (complete ? Math.min(...loads) : Math.max(...loads)) : null,
  };
}
