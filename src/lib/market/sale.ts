import type { WikiMasterDB } from '../db/db';
import type { Price, Rarity, Tag } from '../db/schemas';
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
  /** Prix enregistré (infobulle, ⏳ et « une seule vente ») ; null si pas encore chargé. */
  price: Price | null;
  /** Un prix est connu (même « invendue ») : la carte entre dans le classement. */
  priced: boolean;
  /** Place dans le classement des cartes affichées (0 = la plus chère) ; null si la carte n'y est pas. */
  rank: number | null;
};

export type SaleData = {
  rows: SaleRow[];
  /** Prix mis en file à l'ouverture. */
  pricesQueued: number;
};

/** Valeur de `tag` pour « sans étiquette ». */
export const UNTAGGED = '__untagged__';

/** Filtres de la fenêtre, appliqués avant de lire les cartes et les prix. tag : '' (toutes), UNTAGGED ou un id. */
export type SaleFilter = { tag: string; starredOnly: boolean };
const NO_FILTER: SaleFilter = { tag: '', starredOnly: false };

/** Étiquette portée par au moins un exemplaire, avec leur nombre : lecture par l'index des étiquettes, sans charger les cartes. */
export type SaleTagOption = Tag & { copies: number };

export async function saleTagOptions(db: WikiMasterDB): Promise<SaleTagOption[]> {
  const tags = await db.tags.toArray();
  const counts = await Promise.all(tags.map((t) => db.copies.where('tags').equals(t.tag_id).count()));
  return tags.map((t, i) => ({ ...t, copies: counts[i]! })).filter((t) => t.copies > 0);
}

const byPriceThenName = (a: SaleRow, b: SaleRow) => {
  const pa = a.priced && a.average !== null ? a.average : -Infinity;
  const pb = b.priced && b.average !== null ? b.average : -Infinity;
  return pb !== pa ? pb - pa : a.name.localeCompare(b.name, 'fr');
};

/** Cartes possédées avec prix et étiquettes ; met en file les prix manquants ou à recharger. */
export async function buildSaleData(db: WikiMasterDB, now: number = Date.now(), filter: SaleFilter = NO_FILTER): Promise<SaleData> {
  const [copies, tags] = await Promise.all([db.copies.toArray(), db.tags.toArray()]);
  const tagById = new Map(tags.map((t) => [t.tag_id, t]));

  const groups = new Map<string, typeof copies>();
  for (const copy of copies) groups.set(copy.card_id, [...(groups.get(copy.card_id) ?? []), copy]);

  // Filtres avant toute lecture de fiche ou de prix. Étiquettes comptées parmi celles que la base connaît.
  if (filter.tag || filter.starredOnly) {
    for (const [card_id, owned] of groups) {
      const known = owned.flatMap((c) => c.tags).filter((id) => tagById.has(id));
      const tagged = filter.tag === UNTAGGED ? known.length === 0 : filter.tag ? known.includes(filter.tag) : true;
      if (!tagged || (filter.starredOnly && !owned.some((c) => c.starred))) groups.delete(card_id);
    }
  }

  const ids = [...groups.keys()];
  // Lecture des tables en bloc : la collection couvre presque tout le catalogue, et 20 000 lectures par clé
  // (bulkGet) coûtaient environ 0,8 s chacune dans IndexedDB, contre une lecture séquentielle.
  // Moins de ~8 000 cartes (filtre étroit) : lecture par clé, moins coûteuse que la table entière.
  const narrow = ids.length < 8000;
  const cardById = narrow ? null : new Map((await db.cards.toArray()).map((c) => [c.card_id, c]));
  const cards = cardById ? ids.map((id) => cardById.get(id)) : await db.cards.bulkGet(ids);
  const keys = ids.map((id, i) => [id, cards[i]?.rarity ?? groups.get(id)![0]!.rarity] as [string, Rarity]);
  const priceByKey = narrow ? null : new Map((await db.prices.toArray()).map((p) => [`${p.card_id}|${p.rarity}`, p]));
  const prices = priceByKey ? keys.map(([id, rarity]) => priceByKey.get(`${id}|${rarity}`)) : await db.prices.bulkGet(keys);

  const rows: SaleRow[] = ids.map((card_id, i) => {
    const owned = groups.get(card_id)!;
    const card = cards[i];
    const price = prices[i];
    const tagIds = [...new Set(owned.flatMap((c) => c.tags))];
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
      price: price ?? null,
      priced: !!price,
      rank: null,
    };
  });
  rows.sort(byPriceThenName);
  let rank = 0;
  for (const row of rows) row.rank = row.priced ? rank++ : null;

  const toLoad = keys.filter((_, i) => needsReload(prices[i], now)).map(([card_id, rarity]) => ({ card_id, rarity }));
  const pricesQueued = toLoad.length ? await enqueuePrices(db, toLoad, PRIORITY.collection, { now }) : 0;

  return {
    rows,
    pricesQueued,
  };
}

/**
 * Une mise en vente a réussi : l'exemplaire quitte la collection. Rien d'autre n'est gardé :
 * s'il ne se vend pas, il revient avec un nouvel id et la resynchronisation le rattrape.
 */
export async function recordListing(
  db: WikiMasterDB,
  sale: {
    copy_id: string;
    /** Exemplaires qui se sont révélés invalides (déjà vendus, en vente…). */
    stale: string[];
  },
) {
  await db.copies.bulkDelete([sale.copy_id, ...sale.stale]);
}

/**
 * Vente faite dans l'interface du site : l'exemplaire quitte la collection.
 * Renvoie false si l'exemplaire est inconnu de l'extension (rien à retirer).
 */
export async function recordSiteListing(db: WikiMasterDB, sale: { copy_id: string }): Promise<boolean> {
  return db.transaction('rw', db.copies, async () => {
    if (!(await db.copies.get(sale.copy_id))) return false;
    await db.copies.delete(sale.copy_id);
    return true;
  });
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

/** Cartes envoyées par page à la fenêtre. */
export const SALE_PAGE_SIZE = 50;
/** Une liste ouverte est oubliée après ce délai sans lecture (le service worker peut aussi s'arrêter avant). */
export const SALE_SESSION_TTL_MS = 15 * 60_000;

export type SaleSummary = {
  /** Cartes de la liste (celles que la fenêtre fera défiler). */
  visible: number;
  /** Cartes du classement (un prix est connu). */
  ranked: number;
  /** Dont avec un prix moyen. */
  priced: number;
  /** Cartes qui passent le filtre, classées ou non. */
  all: number;
};

export type SaleOpened = {
  /** Identifiant de la liste gardée par le service worker, pour lire les pages suivantes. */
  session: string;
  summary: SaleSummary;
  /** Première page. */
  rows: SaleRow[];
  pricesQueued: number;
};

/** La dernière liste ouverte : la fenêtre n'en lit que des pages, le service worker garde le reste. */
let session: { id: string; rows: SaleRow[]; readAt: number } | null = null;

/**
 * Construit la liste filtrée, la garde pour les pages suivantes et renvoie le résumé et la première page.
 * Sans filtre : le classement (cartes avec un prix) ; avec un filtre : toutes les cartes, y compris sans prix.
 * Une nouvelle ouverture remplace la précédente.
 */
export async function openSale(
  db: WikiMasterDB,
  now: number = Date.now(),
  filter: SaleFilter = NO_FILTER,
  { id = crypto.randomUUID() }: { id?: string } = {},
): Promise<SaleOpened> {
  const data = await buildSaleData(db, now, filter);
  const ranked = data.rows.filter((r) => r.priced);
  const rows = filter.tag || filter.starredOnly ? data.rows : ranked;
  session = { id, rows, readAt: now };
  return {
    session: id,
    summary: {
      visible: rows.length,
      ranked: ranked.length,
      priced: ranked.filter((r) => r.average !== null).length,
      all: data.rows.length,
    },
    rows: rows.slice(0, SALE_PAGE_SIZE),
    pricesQueued: data.pricesQueued,
  };
}

/** Une page de la liste ouverte ; null si elle a expiré ou si le service worker a redémarré. */
export function readSalePage(id: string, offset: number, now: number = Date.now()): SaleRow[] | null {
  if (!session || session.id !== id || now - session.readAt > SALE_SESSION_TTL_MS) {
    if (session?.id === id) session = null;
    return null;
  }
  session.readAt = now;
  return session.rows.slice(Math.max(0, offset), Math.max(0, offset) + SALE_PAGE_SIZE);
}

/** La fenêtre est fermée : la liste n'est plus gardée. */
export function closeSale(id: string): void {
  if (session?.id === id) session = null;
}
