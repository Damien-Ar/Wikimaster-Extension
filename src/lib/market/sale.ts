import type { WikiMasterDB } from '../db/db';
import type { Rarity, Tag } from '../db/schemas';
import { needsReload } from '../prices/history';
import { enqueuePrices, PRIORITY } from '../prices/queue';

/** Une carte possédée, telle que la vente rapide l'affiche (une ligne par carte). */
export type SaleRow = {
  card_id: string;
  name: string;
  rarity: Rarity;
  image_url: string | null;
  count: number;
  /** Au moins un exemplaire en favori. */
  starred: boolean;
  /** Exemplaires connus, non favoris d'abord. */
  copies: { copy_id: string; starred: boolean }[];
  tags: Tag[];
  /** Moyenne de la semaine retenue ; null si invendue. */
  average: number | null;
  /** Un prix est connu (même « invendue ») : la carte entre dans le classement. */
  priced: boolean;
};

export type SaleData = {
  rows: SaleRow[];
  /** Étiquettes du joueur, avec leur nombre de cartes possédées. */
  tags: (Tag & { cardCount: number })[];
  /** Prix mis en file à l'ouverture. */
  pricesQueued: number;
};

const byPriceThenName = (a: SaleRow, b: SaleRow) => {
  const pa = a.priced && a.average !== null ? a.average : -Infinity;
  const pb = b.priced && b.average !== null ? b.average : -Infinity;
  return pb !== pa ? pb - pa : a.name.localeCompare(b.name, 'fr');
};

/** Cartes possédées avec prix et étiquettes ; met en file les prix manquants ou à recharger. */
export async function buildSaleData(db: WikiMasterDB, now: number = Date.now()): Promise<SaleData> {
  const [copies, tags] = await Promise.all([db.copies.toArray(), db.tags.toArray()]);
  const tagById = new Map(tags.map((t) => [t.tag_id, t]));

  const groups = new Map<string, typeof copies>();
  for (const copy of copies) groups.set(copy.card_id, [...(groups.get(copy.card_id) ?? []), copy]);

  const ids = [...groups.keys()];
  const cards = await db.cards.bulkGet(ids);
  const keys = ids.map((id, i) => [id, cards[i]?.rarity ?? groups.get(id)![0]!.rarity] as [string, Rarity]);
  const prices = await db.prices.bulkGet(keys);

  const cardCount = new Map<string, number>();
  const rows: SaleRow[] = ids.map((card_id, i) => {
    const owned = groups.get(card_id)!;
    const card = cards[i];
    const price = prices[i];
    const tagIds = [...new Set(owned.flatMap((c) => c.tags))];
    for (const id of tagIds) cardCount.set(id, (cardCount.get(id) ?? 0) + 1);
    return {
      card_id,
      name: card?.name ?? card_id,
      rarity: keys[i]![1],
      image_url: card && !card.hide_image ? card.image_url : null,
      count: owned.length,
      starred: owned.some((c) => c.starred),
      copies: owned
        .map((c) => ({ copy_id: c.copy_id, starred: c.starred }))
        .sort((a, b) => Number(a.starred) - Number(b.starred)),
      tags: tagIds.map((id) => tagById.get(id)).filter((t): t is Tag => !!t),
      average: price && price.count > 0 ? price.avg : null,
      priced: !!price,
    };
  });
  rows.sort(byPriceThenName);

  const toLoad = keys.filter((_, i) => needsReload(prices[i], now)).map(([card_id, rarity]) => ({ card_id, rarity }));
  const pricesQueued = toLoad.length ? await enqueuePrices(db, toLoad, PRIORITY.collection, { now }) : 0;

  return {
    rows,
    tags: tags.map((t) => ({ ...t, cardCount: cardCount.get(t.tag_id) ?? 0 })),
    pricesQueued,
  };
}

/** Une mise en vente a réussi : l'exemplaire quitte la collection, la vente est enregistrée. */
export async function recordListing(
  db: WikiMasterDB,
  sale: {
    card_id: string;
    rarity: Rarity;
    copy_id: string;
    amount: number;
    listing_id: string | null;
    /** Exemplaires qui se sont révélés invalides (déjà vendus, en vente…). */
    stale: string[];
  },
  now: number = Date.now(),
) {
  await db.transaction('rw', db.copies, db.listings, async () => {
    // L'exemplaire vendu garde ses étiquettes dans la vente avant de quitter la collection.
    const sold = await db.copies.get(sale.copy_id);
    await db.listings.put({
      listing_id: sale.listing_id ?? `copy:${sale.copy_id}`,
      card_id: sale.card_id,
      copy_id: sale.copy_id,
      rarity: sold?.rarity ?? sale.rarity,
      shiny: sold?.shiny ?? false,
      starred: sold?.starred ?? false,
      tags: sold?.tags ?? [],
      price: sale.amount,
      status: 'active',
      listed_at: now,
      closed_at: null,
    });
    // Exemplaire vendu et ceux qui se sont révélés absents (déjà en vente, plus possédés).
    await db.copies.bulkDelete([sale.copy_id, ...sale.stale]);
  });
}

/**
 * Vente faite dans l'interface du site : on ne connaît que l'id de l'exemplaire.
 * Renvoie false si l'exemplaire est inconnu de l'extension (rien à retirer).
 */
export async function recordSiteListing(
  db: WikiMasterDB,
  sale: { copy_id: string; amount: number; listing_id: string | null },
  now: number = Date.now(),
): Promise<boolean> {
  const copy = await db.copies.get(sale.copy_id);
  if (!copy) return false;
  await recordListing(
    db,
    { card_id: copy.card_id, rarity: copy.rarity, copy_id: copy.copy_id, amount: sale.amount, listing_id: sale.listing_id, stale: [] },
    now,
  );
  return true;
}

/** Exemplaires défaussés sur le site : ils quittent la collection. Renvoie le nombre retiré. */
export async function forgetCopies(db: WikiMasterDB, copyIds: readonly string[]): Promise<number> {
  return db.transaction('rw', db.copies, async () => {
    const known = (await db.copies.bulkGet([...copyIds])).filter(Boolean).length;
    await db.copies.bulkDelete([...copyIds]);
    return known;
  });
}

/** Le site dit que la carte n'est plus possédée : on retire ses exemplaires. */
export async function forgetCard(db: WikiMasterDB, card_id: string) {
  await db.copies.where('card_id').equals(card_id).delete();
}
