import type { WikiMasterDB } from '../db/db';
import { familySchema, type Card, type Family } from '../db/schemas';

/**
 * Familles : ensembles de cartes choisis par le joueur (table families).
 * La possession se calcule ici, à partir de copies et listings : aucun appel au site.
 */

export const FAMILY_NAME_MAX = 80;
/** Nombre de résultats renvoyés par la recherche de cartes connues. */
export const CARD_SEARCH_LIMIT = 40;

/** owned : au moins un exemplaire ; listed : aucun exemplaire mais une vente en cours ; missing : ni l'un ni l'autre. */
export type FamilyCardStatus = 'owned' | 'listed' | 'missing';

export type CardPreview = Pick<Card, 'card_id' | 'name' | 'rarity' | 'image_url' | 'hide_image'>;

export type FamilySummary = {
  family_id: string;
  name: string;
  total: number;
  /** Cartes possédées ou en vente (une carte en vente compte comme possédée). */
  owned: number;
  cover: CardPreview | null;
  updated_at: number;
};

export type FamilyCardView = {
  card: Card;
  status: FamilyCardStatus;
  /** Exemplaires possédés, toutes raretés confondues. */
  copies: number;
  shiny: number;
};

export type FamilyDetail = {
  family: Family;
  /** Triées par nom. */
  cards: FamilyCardView[];
  owned: number;
  listed: number;
  missing: number;
  cover: CardPreview | null;
};

export type CardSearchResult = { card: CardPreview; copies: number; in_family: boolean };

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'fr');

/** Nom propre : espaces réduits, longueur limitée. Lève une erreur s'il est vide. */
export function cleanFamilyName(name: string): string {
  const clean = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, FAMILY_NAME_MAX).trim();
  if (!clean) throw new Error('Donne un nom à la famille.');
  return clean;
}

/** Texte comparable : sans accents, minuscules, ponctuation réduite à des espaces. */
export function searchKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLocaleLowerCase('fr')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const preview = ({ card_id, name, rarity, image_url, hide_image }: Card): CardPreview => ({ card_id, name, rarity, image_url, hide_image });

/** Exemplaires et ventes en cours de ces cartes. */
async function ownership(db: WikiMasterDB, cardIds: readonly string[]) {
  const copies = new Map<string, { copies: number; shiny: number }>();
  const listed = new Set<string>();
  if (!cardIds.length) return { copies, listed };
  const ids = [...new Set(cardIds)];
  for (const copy of await db.copies.where('card_id').anyOf(ids).toArray()) {
    const entry = copies.get(copy.card_id) ?? { copies: 0, shiny: 0 };
    entry.copies += 1;
    if (copy.shiny) entry.shiny += 1;
    copies.set(copy.card_id, entry);
  }
  for (const listing of await db.listings.where('card_id').anyOf(ids).toArray()) {
    if (listing.status === 'active') listed.add(listing.card_id);
  }
  return { copies, listed };
}

function statusOf(cardId: string, own: Awaited<ReturnType<typeof ownership>>): FamilyCardStatus {
  if (own.copies.get(cardId)?.copies) return 'owned';
  return own.listed.has(cardId) ? 'listed' : 'missing';
}

/** Image de la famille : la carte choisie, sinon la première carte possédée avec une image, sinon la première avec une image. */
function pickCover(family: Family, cards: readonly Card[], status: (id: string) => FamilyCardStatus): CardPreview | null {
  const hasImage = (c: Card) => Boolean(c.image_url) && !c.hide_image;
  const chosen = family.cover_card_id ? cards.find((c) => c.card_id === family.cover_card_id) : undefined;
  const sorted = [...cards].sort(byName);
  const card =
    chosen ??
    sorted.find((c) => hasImage(c) && status(c.card_id) !== 'missing') ??
    sorted.find(hasImage) ??
    sorted[0];
  return card ? preview(card) : null;
}

async function cardsById(db: WikiMasterDB, ids: readonly string[]): Promise<Map<string, Card>> {
  const cards = await db.cards.bulkGet([...new Set(ids)]);
  return new Map(cards.filter((c): c is Card => Boolean(c)).map((c) => [c.card_id, c]));
}

/** Toutes les familles, triées par nom, avec leur progression et leur image. */
export async function listFamilies(db: WikiMasterDB): Promise<FamilySummary[]> {
  const families = await db.families.toArray();
  const allIds = families.flatMap((f) => f.card_ids);
  const [cards, own] = await Promise.all([cardsById(db, allIds), ownership(db, allIds)]);
  return families
    .map((family) => {
      const known = family.card_ids.map((id) => cards.get(id)).filter((c): c is Card => Boolean(c));
      const status = (id: string) => statusOf(id, own);
      return {
        family_id: family.family_id,
        name: family.name,
        total: known.length,
        owned: known.filter((c) => status(c.card_id) !== 'missing').length,
        cover: pickCover(family, known, status),
        updated_at: family.updated_at,
      };
    })
    .sort(byName);
}

/** Une famille et ses cartes ; null si elle n'existe plus. */
export async function getFamilyDetail(db: WikiMasterDB, familyId: string): Promise<FamilyDetail | null> {
  const family = await db.families.get(familyId);
  if (!family) return null;
  const [cards, own] = await Promise.all([cardsById(db, family.card_ids), ownership(db, family.card_ids)]);
  const views: FamilyCardView[] = family.card_ids
    .map((id) => cards.get(id))
    .filter((c): c is Card => Boolean(c))
    .map((card) => ({
      card,
      status: statusOf(card.card_id, own),
      copies: own.copies.get(card.card_id)?.copies ?? 0,
      shiny: own.copies.get(card.card_id)?.shiny ?? 0,
    }))
    .sort((a, b) => byName(a.card, b.card));
  const count = (s: FamilyCardStatus) => views.filter((v) => v.status === s).length;
  return {
    family,
    cards: views,
    owned: count('owned'),
    listed: count('listed'),
    missing: count('missing'),
    cover: pickCover(family, [...cards.values()], (id) => statusOf(id, own)),
  };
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

/** Choisit l'image de la famille parmi ses cartes ; null revient au choix automatique. */
export function setFamilyCover(db: WikiMasterDB, familyId: string, cardId: string | null, now = Date.now()): Promise<void> {
  return modifyFamily(db, familyId, now, (family) => {
    if (cardId !== null && !family.card_ids.includes(cardId)) throw new Error('Cette carte n’est pas dans la famille.');
    family.cover_card_id = cardId;
  });
}

/**
 * Recherche par nom dans les cartes connues de l'extension (collection et cartes vues sur le marché).
 * Les noms qui commencent par la recherche passent en premier, puis les cartes possédées.
 */
export async function searchKnownCards(
  db: WikiMasterDB,
  query: string,
  { familyId = null, limit = CARD_SEARCH_LIMIT }: { familyId?: string | null; limit?: number } = {},
): Promise<CardSearchResult[]> {
  const key = searchKey(query);
  if (key.length < 2) return [];
  const matches: { card: Card; prefix: boolean }[] = [];
  await db.cards.each((card) => {
    const name = searchKey(card.name);
    const at = name.indexOf(key);
    if (at >= 0) matches.push({ card, prefix: at === 0 });
  });
  const [own, family] = await Promise.all([
    ownership(
      db,
      matches.map((m) => m.card.card_id),
    ),
    familyId ? db.families.get(familyId) : undefined,
  ]);
  const inFamily = new Set(family?.card_ids ?? []);
  return matches
    .map(({ card, prefix }) => ({ card, prefix, copies: own.copies.get(card.card_id)?.copies ?? 0 }))
    .sort((a, b) => Number(b.prefix) - Number(a.prefix) || Number(b.copies > 0) - Number(a.copies > 0) || byName(a.card, b.card))
    .slice(0, limit)
    .map(({ card, copies }) => ({ card: preview(card), copies, in_family: inFamily.has(card.card_id) }));
}
