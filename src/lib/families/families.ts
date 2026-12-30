import type { WikiMasterDB } from '../db/db';
import { familySchema, type Card, type Family, type Price, type Rarity } from '../db/schemas';
import { friendsByCard, type FriendView } from '../friends/friends';
import { enqueuePrices, PRIORITY } from '../prices/queue';

/**
 * Familles : ensembles de cartes choisis par le joueur (table families).
 * La possession se calcule ici, à partir de copies : aucun appel au site.
 * Les prix viennent de prices (clé card_id + rareté de la carte) ; ceux qui manquent passent par la file commune.
 */

/** Priorités de la file des prix : famille inspectée = écran ; liste des familles = après l'écran, avant la collection. */
export const FAMILY_PRICE_PRIORITY = { detail: PRIORITY.visible, list: 5 } as const;

export const FAMILY_NAME_MAX = 80;

/**
 * owned : au moins un exemplaire ; missing : aucun. Une carte mise en vente a quitté la collection :
 * elle est manquante (si elle revient invendue, la resynchronisation la rattrape).
 */
export type FamilyCardStatus = 'owned' | 'missing';

export type CardPreview = Pick<Card, 'card_id' | 'name' | 'rarity' | 'image_url' | 'hide_image'>;

export type FamilySummary = {
  family_id: string;
  name: string;
  total: number;
  /** Cartes possédées (au moins un exemplaire). */
  owned: number;
  cover: CardPreview | null;
  updated_at: number;
  value: FamilyValue;
};

/**
 * Chiffres de prix d'une famille, à partir du prix moyen de chaque carte (une fois par carte, dans sa rareté).
 * Une carte sans moyenne (invendue sur le dernier mois, ou prix pas encore chargé) n'entre dans aucune somme.
 */
export type FamilyValue = {
  /** Somme des moyennes de toutes les cartes. */
  total: number;
  /** Somme des moyennes des cartes manquantes. */
  toComplete: number;
  /** Cartes sans moyenne : invendues ou pas encore chargées. */
  unpriced: number;
  /** Dont manquantes : le coût pour compléter les ignore. */
  missingUnpriced: number;
  /** Prix en file d'attente de chargement. */
  pending: number;
};

export type FamilyCardView = {
  card: Card;
  status: FamilyCardStatus;
  /** Exemplaires possédés, toutes raretés confondues. */
  copies: number;
  shiny: number;
  /** Prix de la carte dans sa rareté ; null s'il n'a jamais été chargé. */
  price: Price | null;
  /** Un (re)chargement du prix est en file. */
  pending: boolean;
  /** Amis qui possèdent la carte (cartes manquantes seulement). */
  friends: FriendView[];
  /** Prix maximum appliqué à la carte sur le marché ; null : sans limite. */
  max_price: number | null;
};

export type FamilyDetail = {
  family: Family;
  /** Triées par nom. */
  cards: FamilyCardView[];
  owned: number;
  missing: number;
  cover: CardPreview | null;
  value: FamilyValue;
};

/** Carte manquante d'au moins une famille, avec les familles qui la contiennent (triées par nom). */
export type MissingCardView = FamilyCardView & { families: { family_id: string; name: string }[] };

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'fr');

/** Nom propre : espaces réduits, longueur limitée. Lève une erreur s'il est vide. */
export function cleanFamilyName(name: string): string {
  const clean = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, FAMILY_NAME_MAX).trim();
  if (!clean) throw new Error('Donne un nom à la famille.');
  return clean;
}

const preview = ({ card_id, name, rarity, image_url, hide_image }: Card): CardPreview => ({ card_id, name, rarity, image_url, hide_image });

/** Exemplaires de ces cartes. */
async function ownership(db: WikiMasterDB, cardIds: readonly string[]) {
  const copies = new Map<string, { copies: number; shiny: number }>();
  if (!cardIds.length) return { copies };
  const ids = [...new Set(cardIds)];
  for (const copy of await db.copies.where('card_id').anyOf(ids).toArray()) {
    const entry = copies.get(copy.card_id) ?? { copies: 0, shiny: 0 };
    entry.copies += 1;
    if (copy.shiny) entry.shiny += 1;
    copies.set(copy.card_id, entry);
  }
  return { copies };
}

/** Cartes possédées parmi celles-ci (au moins un exemplaire dans copies), même règle que le statut des familles. */
export async function ownedCardIds(db: WikiMasterDB, cardIds: readonly string[]): Promise<string[]> {
  const own = await ownership(db, cardIds);
  return [...own.copies.keys()].filter((id) => statusOf(id, own) === 'owned');
}

function statusOf(cardId: string, own: Awaited<ReturnType<typeof ownership>>): FamilyCardStatus {
  return own.copies.get(cardId)?.copies ? 'owned' : 'missing';
}

/** Image de la famille : la carte choisie, sinon la première carte possédée avec une image, sinon la première avec une image. */
function pickCover(family: Family, cards: readonly Card[], status: (id: string) => FamilyCardStatus): CardPreview | null {
  const hasImage = (c: Card) => Boolean(c.image_url) && !c.hide_image;
  const chosen = family.cover_card_id ? cards.find((c) => c.card_id === family.cover_card_id) : undefined;
  const sorted = [...cards].sort(byName);
  const card =
    chosen ??
    sorted.find((c) => hasImage(c) && status(c.card_id) === 'owned') ??
    sorted.find(hasImage) ??
    sorted[0];
  return card ? preview(card) : null;
}

async function cardsById(db: WikiMasterDB, ids: readonly string[]): Promise<Map<string, Card>> {
  const cards = await db.cards.bulkGet([...new Set(ids)]);
  return new Map(cards.filter((c): c is Card => Boolean(c)).map((c) => [c.card_id, c]));
}

const priceKey = (card: Pick<Card, 'card_id' | 'rarity'>) => `${card.card_id}|${card.rarity}`;

/**
 * Prix des cartes (clé card_id + rareté de la carte) et prix en file. Avec enqueue, les prix absents
 * ou à recharger passent d'abord en file avec cette priorité (règles de rechargement de la file).
 */
async function pricesOf(db: WikiMasterDB, cards: readonly Card[], { enqueue, now }: { enqueue: number | null; now: number }) {
  const unique = [...new Map(cards.map((c) => [priceKey(c), c])).values()];
  const pairs = unique.map((c) => [c.card_id, c.rarity] as [string, Rarity]);
  if (enqueue !== null && pairs.length) {
    await enqueuePrices(db, unique.map((c) => ({ card_id: c.card_id, rarity: c.rarity })), enqueue, { now });
  }
  const [prices, queued] = await Promise.all([db.prices.bulkGet(pairs), db.price_queue.bulkGet(pairs)]);
  const price = new Map<string, Price>();
  const pending = new Set<string>();
  unique.forEach((c, i) => {
    if (prices[i]) price.set(priceKey(c), prices[i]);
    if (queued[i]) pending.add(priceKey(c));
  });
  return { price, pending };
}

/** Moyenne utilisable d'un prix, sinon null (invendue ou absente). */
const averageOf = (price: Price | null | undefined) => (price && price.count > 0 && price.avg !== null ? price.avg : null);

function familyValue(
  cards: readonly { card: Card; status: FamilyCardStatus }[],
  prices: Awaited<ReturnType<typeof pricesOf>>,
): FamilyValue {
  const value: FamilyValue = { total: 0, toComplete: 0, unpriced: 0, missingUnpriced: 0, pending: 0 };
  for (const { card, status } of cards) {
    const avg = averageOf(prices.price.get(priceKey(card)));
    if (prices.pending.has(priceKey(card))) value.pending += 1;
    if (avg === null) {
      value.unpriced += 1;
      if (status === 'missing') value.missingUnpriced += 1;
      continue;
    }
    value.total += avg;
    if (status === 'missing') value.toComplete += avg;
  }
  return value;
}

/** Toutes les familles, triées par nom, avec leur progression et leur image. */
export async function listFamilies(
  db: WikiMasterDB,
  /** enqueue : priorité de mise en file des prix des cartes des familles (null : aucune). */
  { enqueue = null, now = Date.now() }: { enqueue?: number | null; now?: number } = {},
): Promise<FamilySummary[]> {
  const families = await db.families.toArray();
  const allIds = families.flatMap((f) => f.card_ids);
  const [cards, own] = await Promise.all([cardsById(db, allIds), ownership(db, allIds)]);
  const prices = await pricesOf(db, [...cards.values()], { enqueue, now });
  return families
    .map((family) => {
      const known = family.card_ids.map((id) => cards.get(id)).filter((c): c is Card => Boolean(c));
      const status = (id: string) => statusOf(id, own);
      return {
        family_id: family.family_id,
        name: family.name,
        total: known.length,
        owned: known.filter((c) => status(c.card_id) === 'owned').length,
        cover: pickCover(family, known, status),
        updated_at: family.updated_at,
        value: familyValue(
          known.map((card) => ({ card, status: status(card.card_id) })),
          prices,
        ),
      };
    })
    .sort(byName);
}

/** Une famille et ses cartes ; null si elle n'existe plus. enqueue : priorité de mise en file de ses prix. */
export async function getFamilyDetail(
  db: WikiMasterDB,
  familyId: string,
  { enqueue = null, now = Date.now() }: { enqueue?: number | null; now?: number } = {},
): Promise<FamilyDetail | null> {
  const family = await db.families.get(familyId);
  if (!family) return null;
  const [cards, own] = await Promise.all([cardsById(db, family.card_ids), ownership(db, family.card_ids)]);
  const known = family.card_ids.map((id) => cards.get(id)).filter((c): c is Card => Boolean(c));
  const prices = await pricesOf(db, known, { enqueue, now });
  const friends = await friendsByCard(db, known.map((c) => c.card_id).filter((id) => statusOf(id, own) === 'missing'));
  const views: FamilyCardView[] = known
    .map((card) => ({
      card,
      status: statusOf(card.card_id, own),
      copies: own.copies.get(card.card_id)?.copies ?? 0,
      shiny: own.copies.get(card.card_id)?.shiny ?? 0,
      price: prices.price.get(priceKey(card)) ?? null,
      pending: prices.pending.has(priceKey(card)),
      friends: friends.get(card.card_id) ?? [],
      max_price: family.max_price ?? null,
    }))
    .sort((a, b) => byName(a.card, b.card));
  const count = (s: FamilyCardStatus) => views.filter((v) => v.status === s).length;
  return {
    family,
    cards: views,
    owned: count('owned'),
    missing: count('missing'),
    cover: pickCover(family, [...cards.values()], (id) => statusOf(id, own)),
    value: familyValue(views, prices),
  };
}

/**
 * Cartes manquantes de toutes les familles, une fois chacune, triées par nom (recherche globale sur le marché).
 * enqueue : priorité de mise en file de leurs prix.
 */
export async function listMissingCards(
  db: WikiMasterDB,
  { enqueue = null, now = Date.now() }: { enqueue?: number | null; now?: number } = {},
): Promise<MissingCardView[]> {
  const families = (await db.families.toArray()).sort(byName);
  const allIds = families.flatMap((f) => f.card_ids);
  const [cards, own] = await Promise.all([cardsById(db, allIds), ownership(db, allIds)]);
  const owners = new Map<string, { family_id: string; name: string }[]>();
  /** Le plus élevé des maximums des familles de la carte ; null dès que l'une n'en a pas. */
  const limits = new Map<string, number | null>();
  for (const family of families) {
    for (const id of new Set(family.card_ids)) {
      if (!cards.has(id) || statusOf(id, own) !== 'missing') continue;
      const list = owners.get(id) ?? [];
      list.push({ family_id: family.family_id, name: family.name });
      owners.set(id, list);
      const limit = family.max_price ?? null;
      const previous = limits.get(id);
      limits.set(id, previous === null || limit === null ? null : Math.max(previous ?? 0, limit));
    }
  }
  const missing = [...owners.keys()].map((id) => cards.get(id) as Card);
  const prices = await pricesOf(db, missing, { enqueue, now });
  const friends = await friendsByCard(db, missing.map((c) => c.card_id));
  return missing
    .map((card) => ({
      card,
      status: 'missing' as const,
      copies: 0,
      shiny: 0,
      price: prices.price.get(priceKey(card)) ?? null,
      pending: prices.pending.has(priceKey(card)),
      friends: friends.get(card.card_id) ?? [],
      families: owners.get(card.card_id) ?? [],
      max_price: limits.get(card.card_id) ?? null,
    }))
    .sort((a, b) => byName(a.card, b.card));
}

export async function createFamily(
  db: WikiMasterDB,
  name: string,
  { now = Date.now(), id = crypto.randomUUID() }: { now?: number; id?: string } = {},
): Promise<Family> {
  const family = familySchema.parse({
    family_id: id,
    name: cleanFamilyName(name),
    card_ids: [],
    cover_card_id: null,
    created_at: now,
    updated_at: now,
  });
  await db.families.add(family);
  return family;
}

/** Lit la famille, applique change et l'enregistre, dans une transaction. Erreur si elle n'existe plus. */
async function modifyFamily<T>(
  db: WikiMasterDB,
  familyId: string,
  now: number,
  change: (family: Family) => Promise<T> | T,
): Promise<T> {
  return db.transaction('rw', db.families, db.cards, async () => {
    const family = await db.families.get(familyId);
    if (!family) throw new Error('Cette famille n’existe plus.');
    const result = await change(family);
    family.updated_at = now;
    await db.families.put(familySchema.parse(family));
    return result;
  });
}

export async function renameFamily(db: WikiMasterDB, familyId: string, name: string, now = Date.now()): Promise<void> {
  const clean = cleanFamilyName(name);
  await modifyFamily(db, familyId, now, (family) => {
    family.name = clean;
  });
}

export async function deleteFamily(db: WikiMasterDB, familyId: string): Promise<void> {
  await db.families.delete(familyId);
}

/** Ajoute des cartes connues (présentes dans cards) ; renvoie le nombre de cartes ajoutées. */
export function addCardsToFamily(db: WikiMasterDB, familyId: string, cardIds: readonly string[], now = Date.now()): Promise<number> {
  return modifyFamily(db, familyId, now, async (family) => {
    const present = new Set(family.card_ids);
    const wanted = [...new Set(cardIds)].filter((id) => !present.has(id));
    const known = await cardsById(db, wanted);
    const added = wanted.filter((id) => known.has(id));
    family.card_ids.push(...added);
    return added.length;
  });
}

/** Retire une carte ; si c'était l'image de la famille, l'image revient au choix automatique. */
export function removeCardFromFamily(db: WikiMasterDB, familyId: string, cardId: string, now = Date.now()): Promise<boolean> {
  return modifyFamily(db, familyId, now, (family) => {
    const before = family.card_ids.length;
    family.card_ids = family.card_ids.filter((id) => id !== cardId);
    if (family.cover_card_id === cardId) family.cover_card_id = null;
    return family.card_ids.length !== before;
  });
}

/** Prix maximum de la famille (entier, au moins 1) ; null : sans limite. */
export async function setFamilyMaxPrice(db: WikiMasterDB, familyId: string, maxPrice: number | null, now = Date.now()): Promise<void> {
  await modifyFamily(db, familyId, now, (family) => {
    family.max_price = maxPrice;
  });
}

/** Choisit l'image de la famille parmi ses cartes ; null revient au choix automatique. */
export function setFamilyCover(db: WikiMasterDB, familyId: string, cardId: string | null, now = Date.now()): Promise<void> {
  return modifyFamily(db, familyId, now, (family) => {
    if (cardId !== null && !family.card_ids.includes(cardId)) throw new Error('Cette carte n’est pas dans la famille.');
    family.cover_card_id = cardId;
  });
}
