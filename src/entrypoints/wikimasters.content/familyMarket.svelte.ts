import { cardMarketQueries, MARKET_GAP_MAX_MS, MARKET_GAP_MIN_MS, MARKET_MAX_PAGES, planMarketQueries, type MarketOffer } from '@/lib/families/market';
import type { MarketSearchResponse } from '@/lib/messages';
import { errorText, send } from './familiesRoute';

/**
 * Résultats du marché des cartes manquantes, gardés en mémoire par famille le temps de l'onglet
 * (rien n'est écrit en base : une enchère ne vit que quelques heures).
 * Les requêtes partent une à une, 1 à 2 s d'écart ; une limite du site arrête la recherche.
 */

export type CardMarket = { loading: boolean; error: string | null; offers: MarketOffer[]; searchedAt: number | null };
export type FamilyMarket = {
  cards: Record<string, CardMarket>;
  running: boolean;
  progress: string;
  error: string | null;
};

const markets = new Map<string, FamilyMarket>();

export function familyMarket(familyId: string): FamilyMarket {
  const known = markets.get(familyId);
  if (known) return known;
  const market = $state<FamilyMarket>({ cards: {}, running: false, progress: '', error: null });
  markets.set(familyId, market);
  return market;
}

export const emptyCardMarket = (): CardMarket => ({ loading: false, error: null, offers: [], searchedAt: null });

let lastRequestAt = 0;
async function paced<T>(run: () => Promise<T>): Promise<T> {
  const gap = MARKET_GAP_MIN_MS + Math.random() * (MARKET_GAP_MAX_MS - MARKET_GAP_MIN_MS);
  const wait = lastRequestAt + gap - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  try {
    return await run();
  } finally {
    lastRequestAt = Date.now();
  }
}

/** Toutes les pages (au plus MARKET_MAX_PAGES) d'une requête ; garde les enchères des cartes voulues. */
async function searchQuery(query: string, wanted: ReadonlySet<string>): Promise<MarketOffer[]> {
  const found = new Map<string, MarketOffer>();
  for (let page = 1; page <= MARKET_MAX_PAGES; page += 1) {
    const res = await paced(() => send<MarketSearchResponse>({ type: 'families:market-search', query, page }));
    for (const offer of res.offers) if (wanted.has(offer.card_id)) found.set(offer.auction_id, offer);
    if (!res.hasMore) break;
  }
  return [...found.values()];
}

function setOffers(market: FamilyMarket, cardId: string, offers: Iterable<MarketOffer>, now: number) {
  market.cards[cardId] = { loading: false, error: null, offers: [...offers], searchedAt: now };
}

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;

/** Recherche groupée : quelques mots partagés couvrent toutes les manquantes (legacy « Rechercher toutes les manquantes »). */
export async function searchAllMissing(market: FamilyMarket, missing: readonly { card_id: string; name: string }[]) {
  if (market.running || !missing.length) return;
  const plan = planMarketQueries(missing);
  const wanted = new Set(missing.map((c) => c.card_id));
  const found = new Map<string, Map<string, MarketOffer>>();
  const covered = new Set<string>();
  market.running = true;
  market.error = null;
  market.progress = `Recherche 0/${plan.length}…`;
  try {
    for (const [index, step] of plan.entries()) {
      for (const offer of await searchQuery(step.query, wanted)) {
        const offers = found.get(offer.card_id) ?? new Map<string, MarketOffer>();
        offers.set(offer.auction_id, offer);
        found.set(offer.card_id, offers);
      }
      // Une carte n'est « cherchée » que si une requête qui la couvre a abouti (ou si elle a été trouvée).
      for (const id of step.card_ids) covered.add(id);
      const now = Date.now();
      for (const id of covered) setOffers(market, id, found.get(id)?.values() ?? [], now);
      for (const [id, offers] of found) if (!covered.has(id)) setOffers(market, id, offers.values(), now);
      const total = [...found.values()].reduce((n, m) => n + m.size, 0);
      market.progress = `Recherche ${index + 1}/${plan.length} • ${plural(total, 'annonce')}`;
    }
  } catch (err) {
    market.error = errorText(err);
  } finally {
    market.running = false;
    market.progress = '';
  }
}

/** Recherche d'une seule carte par son titre ; on s'arrête à la première requête qui la trouve. */
export async function searchOneCard(market: FamilyMarket, card: { card_id: string; name: string }) {
  const previous = market.cards[card.card_id] ?? emptyCardMarket();
  if (previous.loading) return;
  market.cards[card.card_id] = { ...previous, loading: true, error: null };
  const offers = new Map<string, MarketOffer>();
  try {
    for (const query of cardMarketQueries(card.name)) {
      for (const offer of await searchQuery(query, new Set([card.card_id]))) offers.set(offer.auction_id, offer);
      if (offers.size) break;
    }
    setOffers(market, card.card_id, offers.values(), Date.now());
  } catch (err) {
    market.cards[card.card_id] = { ...previous, loading: false, error: errorText(err) };
  }
}
