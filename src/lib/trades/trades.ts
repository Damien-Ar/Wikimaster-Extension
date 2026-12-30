import { z } from 'zod';
import type { WikiMasterDB } from '../db/db';
import { raritySchema, type Card, type Price, type Rarity } from '../db/schemas';
import { normalizeTitle } from '../prices/lookup';
import { enqueuePrices, PRIORITY, type PriceRequest } from '../prices/queue';

/**
 * Échanges vus sur /trades : réponse de GET /api/trades, lue par la page et observée par l'extension.
 *
 * Forme déduite de l'ancienne extension (mapTrade dans bridge/core.js), le site n'ayant pas été observé ici :
 * { trades: [{ id, status, initiator_id, recipient_id, initiator_wikibidous, recipient_wikibidous,
 *   initiator: { id, username }, recipient: { id, username },
 *   items: [{ id, card_id, offered_by, snapshot_rarity, card: { id, wikipedia_title, rarity, image_url, wikipedia_url, … } }] }] }
 * Chaque carte appartient au côté dont l'id vaut offered_by ; snapshot_rarity est la rareté de l'exemplaire échangé.
 * Les échanges restent en mémoire de l'onglet ; seules leurs cartes sont enregistrées dans cards.
 */

/** Rareté inconnue ou absente : null plutôt qu'un échec de toute l'entrée. */
const looseRarity = raritySchema.nullish().catch(null);
const text = z.string().nullish().catch(null);

const itemSchema = z.object({
  id: text,
  card_id: z.string().min(1).nullish(),
  offered_by: text,
  snapshot_rarity: looseRarity,
  card: z.object({
    id: z.string().min(1).nullish(),
    wikipedia_title: z.string().min(1),
    rarity: looseRarity,
    image_url: text,
    hide_image: z.boolean().nullish().catch(null),
    wikipedia_url: text,
    category: text,
    atk: z.number().nullish().catch(null),
    def: z.number().nullish().catch(null),
  }),
});

const userSchema = z.object({ id: text, username: text }).nullish().catch(null);

const tradeSchema = z.object({
  id: z.string().min(1),
  status: text,
  initiator_id: z.string().min(1),
  recipient_id: z.string().min(1),
  initiator_wikibidous: z.unknown(),
  recipient_wikibidous: z.unknown(),
  updated_at: text,
  initiator: userSchema,
  recipient: userSchema,
  items: z.array(z.unknown()).nullish().catch(null),
});

export type TradeItem = {
  /** Id de la ligne de l'échange (pas toujours fourni). */
  item_id: string | null;
  card_id: string;
  name: string;
  /** Rareté de l'exemplaire échangé (snapshot_rarity), à défaut celle du catalogue. */
  rarity: Rarity;
  image_url: string | null;
  hide_image: boolean;
};

export type TradeSide = {
  user_id: string;
  username: string;
  /** WikiBidous ajoutés par ce côté. */
  wikibidous: number;
  items: TradeItem[];
};

export type Trade = {
  trade_id: string;
  status: string | null;
  /** Dernier changement (la date du refus pour un échange refusé) ; null si absente ou illisible. */
  updated_at: number | null;
  initiator: TradeSide;
  recipient: TradeSide;
};

const amount = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * Échanges d'une réponse de /api/trades. Un échange ou une carte inattendus sont ignorés un à un.
 * cards : fiches lues dans la réponse (sans fusion avec la base, voir recordTrades) ;
 * guessedRarity : fiches dont la rareté du catalogue manquait (remplie avec celle de l'exemplaire).
 */
export function parseTrades(json: unknown, now: number): { trades: Trade[]; cards: Card[]; guessedRarity: Set<string> } {
  const body = json as { trades?: unknown } | null;
  const raw = Array.isArray(body?.trades) ? body.trades : [];
  const trades: Trade[] = [];
  const cards = new Map<string, Card>();
  const guessedRarity = new Set<string>();

  for (const entry of raw) {
    const parsed = tradeSchema.safeParse(entry);
    if (!parsed.success) continue;
    const t = parsed.data;
    const initiator: TradeSide = {
      user_id: t.initiator_id,
      username: t.initiator?.username || 'Initiateur',
      wikibidous: amount(t.initiator_wikibidous),
      items: [],
    };
    const recipient: TradeSide = {
      user_id: t.recipient_id,
      username: t.recipient?.username || 'Destinataire',
      wikibidous: amount(t.recipient_wikibidous),
      items: [],
    };

    for (const rawItem of t.items ?? []) {
      const item = itemSchema.safeParse(rawItem);
      if (!item.success) continue;
      const { card: c, card_id, offered_by, snapshot_rarity, id } = item.data;
      const cardId = card_id ?? c.id;
      // Sans rareté, ni prix ni fiche possibles : la carte est ignorée.
      const rarity = snapshot_rarity ?? c.rarity;
      if (!cardId || !rarity) continue;
      const side = offered_by === t.initiator_id ? initiator : offered_by === t.recipient_id ? recipient : null;
      if (!side) continue;
      side.items.push({
        item_id: id ?? null,
        card_id: cardId,
        name: c.wikipedia_title,
        rarity,
        image_url: c.image_url || null,
        hide_image: c.hide_image ?? false,
      });
      cards.set(cardId, {
        card_id: cardId,
        name: c.wikipedia_title,
        // Rareté du catalogue ; si le site ne l'envoie pas, celle de l'exemplaire (corrigée par une fiche déjà connue).
        rarity: c.rarity ?? rarity,
        image_url: c.image_url || null,
        hide_image: c.hide_image ?? false,
        wikipedia_url: c.wikipedia_url ?? null,
        category: c.category ?? null,
        atk: c.atk ?? null,
        def: c.def ?? null,
        updated_at: now,
      });
      // Rareté du catalogue absente : on le note pour ne pas écraser celle d'une fiche existante.
      if (!c.rarity) guessedRarity.add(cardId);
    }
    const updated = Date.parse(t.updated_at ?? '');
    trades.push({ trade_id: t.id, status: t.status ?? null, updated_at: Number.isFinite(updated) ? updated : null, initiator, recipient });
  }
  return { trades, cards: [...cards.values()], guessedRarity };
}

/**
 * Enregistre les cartes des échanges dans cards et renvoie les échanges.
 * Une fiche déjà connue garde ses valeurs quand la réponse n'en donne pas (atk, def, catégorie, lien, rareté du catalogue).
 */
export async function recordTrades(db: WikiMasterDB, json: unknown, { now = Date.now() }: { now?: number } = {}): Promise<Trade[]> {
  const { trades, cards, guessedRarity } = parseTrades(json, now);
  if (!cards.length) return trades;
  const existing = await db.cards.bulkGet(cards.map((c) => c.card_id));
  const rows: Card[] = cards.map((card, i) => {
    const old = existing[i];
    if (!old) return card;
    return {
      ...card,
      rarity: guessedRarity.has(card.card_id) ? old.rarity : card.rarity,
      image_url: card.image_url ?? old.image_url,
      wikipedia_url: card.wikipedia_url ?? old.wikipedia_url,
      category: card.category ?? old.category,
      atk: card.atk ?? old.atk,
      def: card.def ?? old.def,
    };
  });
  await db.cards.bulkPut(rows);
  return trades;
}

export type TradePrice = PriceRequest & {
  price: Price | null;
  /** Un (re)chargement est en file. */
  pending: boolean;
};

/**
 * Prix des cartes d'échanges (clé card_id + rareté de l'exemplaire échangé).
 * enqueue : ceux qui manquent ou sont à recharger passent en file, priorité écran (p1).
 */
export async function tradePrices(
  db: WikiMasterDB,
  requests: readonly PriceRequest[],
  { enqueue, now = Date.now() }: { enqueue: boolean; now?: number },
): Promise<{ prices: TradePrice[]; enqueued: number }> {
  const keys = [...new Map(requests.map((r) => [`${r.card_id}|${r.rarity}`, r] as const)).values()];
  const enqueued = enqueue && keys.length ? await enqueuePrices(db, keys, PRIORITY.visible, { now }) : 0;
  const pairs = keys.map((r) => [r.card_id, r.rarity] as [string, Rarity]);
  const [prices, queued] = await Promise.all([db.prices.bulkGet(pairs), db.price_queue.bulkGet(pairs)]);
  return {
    prices: keys.map((r, i) => ({ card_id: r.card_id, rarity: r.rarity, price: prices[i] ?? null, pending: !!queued[i] })),
    enqueued,
  };
}

/** Moyenne utilisable d'un prix, sinon null (invendue ou absente). Même règle que les familles. */
export const averageOf = (price: Price | null | undefined) => (price && price.count > 0 && price.avg !== null ? price.avg : null);

export type TradeSideValue = {
  /** Somme des moyennes connues, plus les WikiBidous du côté. */
  total: number;
  /** Cartes dont la moyenne entre dans le total. */
  priced: number;
  /** Cartes sans moyenne (invendues ou prix pas encore chargé) : hors total. */
  unpriced: number;
  /** Prix en file d'attente de chargement (ou pas encore demandés). */
  pending: number;
};

/**
 * Valeur d'un côté de l'échange. prices : prix de chaque carte, undefined si pas encore demandé.
 * Une carte invendue ou sans prix n'entre pas dans la somme et est comptée dans unpriced (comme le coût des familles).
 */
export function sideValue(prices: readonly (Pick<TradePrice, 'price' | 'pending'> | undefined)[], wikibidous = 0): TradeSideValue {
  const value: TradeSideValue = { total: wikibidous, priced: 0, unpriced: 0, pending: 0 };
  for (const p of prices) {
    if (!p || p.pending) value.pending += 1;
    const avg = averageOf(p?.price);
    if (avg === null) {
      value.unpriced += 1;
      continue;
    }
    value.priced += 1;
    value.total += avg;
  }
  return value;
}

/**
 * Score de correspondance entre une carte d'échange affichée et un échange (même calcul que tradeMatchScore du legacy) :
 * titres des cartes présents dans les attributs title du bloc, noms des joueurs dans son texte.
 */
export function tradeMatchScore(trade: Trade, shownTitles: ReadonlySet<string>, shownText: string): number {
  const titles = [...trade.initiator.items, ...trade.recipient.items].map((i) => normalizeTitle(i.name)).filter(Boolean);
  const matched = titles.filter((t) => shownTitles.has(t)).length;
  const textLower = normalizeTitle(shownText).toLocaleLowerCase('fr');
  let score = 0;
  if (titles.length) {
    score += matched * 30;
    if (matched === titles.length) score += 100;
    else score -= (titles.length - matched) * 20;
  }
  for (const username of [trade.initiator.username, trade.recipient.username]) {
    const name = normalizeTitle(username).toLocaleLowerCase('fr');
    if (name && textLower.includes(name)) score += 12;
  }
  return score;
}

/** Image d'une carte pour une mini-carte. */
export type CardPreviewInfo = { rarity: Rarity; image_url: string | null; hide_image: boolean };

/** Fiches connues pour ces titres (mini-cartes des échanges), par titre normalisé. */
export async function cardPreviews(db: WikiMasterDB, names: readonly string[]): Promise<Record<string, CardPreviewInfo[]>> {
  const wanted = [...new Set(names.map(normalizeTitle).filter(Boolean))];
  const out: Record<string, CardPreviewInfo[]> = {};
  if (!wanted.length) return out;
  const cards = await db.cards.where('name').anyOf(wanted).toArray();
  for (const card of cards) {
    const key = normalizeTitle(card.name);
    (out[key] ??= []).push({ rarity: card.rarity, image_url: card.image_url, hide_image: card.hide_image });
  }
  return out;
}
