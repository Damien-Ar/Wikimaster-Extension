import type { WikiMasterDB } from '../db/db';
import { RARITIES, type Price, type Rarity, type Tag } from '../db/schemas';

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
  /** Exemplaires, dans l'ordre de préférence pour vendre ou étiqueter : ordinaires, puis brillants, puis favoris. */
  copies_detail: { copy_id: string; starred: boolean; shiny: boolean; tags: string[] }[];
  /** Prix moyen unitaire ; null si absent ou invendue. */
  average: number | null;
  /** Prix enregistré (infobulle, ⏳ et « une seule vente ») ; null si pas encore chargé. */
  price: Price | null;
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
  /** Étiquettes du joueur, triées par nom. */
  tags: Tag[];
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
  type Group = { rarity: Rarity; copies: number; shiny: number; starred: boolean; detail: DuplicateRow['copies_detail'] };
  const groups = new Map<string, Group>();
  await db.copies.each((c) => {
    const g = groups.get(c.card_id) ?? { rarity: c.rarity, copies: 0, shiny: 0, starred: false, detail: [] };
    g.copies += 1;
    if (c.shiny) g.shiny += 1;
    if (c.starred) g.starred = true;
    g.detail.push({ copy_id: c.copy_id, starred: c.starred, shiny: c.shiny, tags: [...c.tags] });
    groups.set(c.card_id, g);
  });
  const rank = (c: { starred: boolean; shiny: boolean }) => (c.starred ? 2 : c.shiny ? 1 : 0);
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
      copies_detail: [...g.detail].sort((a, b) => rank(a) - rank(b)),
      average,
      price: price ?? null,
      extra_value: average === null ? null : average * (g.copies - 1),
    };
  });
  rows.sort(byCopiesThenValue);

  const tags = (await db.tags.toArray()).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const loads = RARITIES.map((r) => lastLoads[r]).filter((t): t is number => typeof t === 'number');
  const complete = loads.length === RARITIES.length;
  return {
    rows,
    summary: summarizeDuplicates(rows),
    complete,
    read_at: loads.length ? (complete ? Math.min(...loads) : Math.max(...loads)) : null,
    tags,
  };
}
