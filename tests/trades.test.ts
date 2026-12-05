import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Card, type Price, type WikiMasterDB } from '../src/lib/db';
import { isTradesRead, isTradesReplayRequest, isTradesSeenMessage, PAGE_MESSAGE_SOURCE } from '../src/lib/market/siteListing';
import { PRIORITY } from '../src/lib/prices/queue';
import { cardPreviews, parseTrades, recordTrades, sideValue, tradeMatchScore, tradePrices } from '../src/lib/trades/trades';
// Forme de GET /api/trades déduite du legacy (mapTrade, bridge/core.js) : pas observée sur le site.
import fixture from './fixtures/trades.json';

const ORIGIN = 'https://www.wiki-masters.com';
const NOW = Date.parse('2026-12-05T07:00:00Z');
const BATIMENT = 'c5388055-d95a-4e2a-991d-4ff8830901fe';
const BODOM = '89a785fe-77c5-42de-a5be-9fff03105aa7';
const EIFFEL = '2d0e5c1a-7b7e-4a8f-8c11-5d2f4b9e6a70';

const price = (over: Partial<Price>): Price => ({
  card_id: BATIMENT, rarity: 'SR', count: 3, avg: 1000, min: 800, max: 1200, stats_date: '2026-11-23', loaded_at: NOW, ...over,
});

describe('repérage de /api/trades', () => {
  it('ne retient que GET /api/trades sur le site', () => {
    expect(isTradesRead('GET', '/api/trades', ORIGIN)).toBe(true);
    expect(isTradesRead(undefined, `${ORIGIN}/api/trades/?status=pending`, ORIGIN)).toBe(true);
    expect(isTradesRead('POST', '/api/trades', ORIGIN)).toBe(false);
    expect(isTradesRead('GET', '/api/trades/7f1c2a9e/accept', ORIGIN)).toBe(false);
    expect(isTradesRead('GET', 'https://ailleurs.test/api/trades', ORIGIN)).toBe(false);
  });

  it('valide les messages de la page', () => {
    expect(isTradesSeenMessage({ source: PAGE_MESSAGE_SOURCE, type: 'trades-seen', response: { trades: [] } })).toBe(true);
    expect(isTradesSeenMessage({ source: PAGE_MESSAGE_SOURCE, type: 'trades-seen' })).toBe(false);
    expect(isTradesSeenMessage({ source: PAGE_MESSAGE_SOURCE, type: 'trades-seen', response: null })).toBe(false);
    expect(isTradesSeenMessage({ source: 'autre', type: 'trades-seen', response: {} })).toBe(false);
    expect(isTradesReplayRequest({ source: PAGE_MESSAGE_SOURCE, type: 'trades-replay-request' })).toBe(true);
    expect(isTradesReplayRequest({ source: PAGE_MESSAGE_SOURCE, type: 'trades-seen' })).toBe(false);
  });
});

describe('lecture des échanges', () => {
  it('répartit les cartes par côté et ignore les entrées invalides une à une', () => {
    const { trades, cards } = parseTrades(fixture, NOW);
    expect(trades.map((t) => t.trade_id)).toEqual(['7f1c2a9e-0b4d-4c55-9d1e-3a2b1c0d9e8f', 'a3e9d0f2-55c1-4f0b-b2a8-1e6c7d8f9a01']);
    const [first, second] = trades;
    expect(first!.initiator).toMatchObject({ user_id: 'user-alice', username: 'Alice', wikibidous: 150 });
    // snapshot_rarity (rareté de l'exemplaire échangé), à défaut celle du catalogue.
    expect(first!.initiator.items.map((i) => [i.card_id, i.rarity])).toEqual([
      [BATIMENT, 'SR'],
      [BODOM, 'R'],
    ]);
    expect(first!.recipient).toMatchObject({ username: 'Bob', wikibidous: 0 });
    expect(first!.recipient.items).toEqual([
      { item_id: 'item-3', card_id: EIFFEL, name: 'Tour Eiffel', rarity: 'L', image_url: expect.any(String), hide_image: true },
    ]);
    // Joueur absent de la réponse : nom par défaut du legacy.
    expect(second!.initiator.username).toBe('Initiateur');
    // Carte sans titre et carte d'un tiers ignorées ; fiche avec la rareté du catalogue.
    expect(cards.map((c) => [c.card_id, c.rarity])).toEqual([
      [BATIMENT, 'C'],
      [BODOM, 'R'],
      [EIFFEL, 'UR'],
    ]);
    expect(parseTrades({ autre: [] }, NOW).trades).toEqual([]);
    expect(parseTrades(null, NOW).trades).toEqual([]);
  });
});

describe('échanges et base', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
  });

  afterEach(async () => {
    await db.delete();
  });

  it('enregistre les cartes vues, sans effacer ce qu’une fiche connue sait déjà', async () => {
    const known: Card = {
      card_id: BODOM, name: 'Bodom', rarity: 'R', image_url: 'https://img/bodom.jpg', hide_image: false,
      wikipedia_url: 'https://fr.wikipedia.org/wiki/Bodom', category: 'Lieux', atk: 1589, def: 3857, updated_at: 1,
    };
    await db.cards.put(known);
    const trades = await recordTrades(db, fixture, { now: NOW });
    expect(trades).toHaveLength(2);
    expect(await db.cards.count()).toBe(3);
    expect(await db.cards.get(BODOM)).toEqual({ ...known, updated_at: NOW });
    expect(await db.cards.get(BATIMENT)).toMatchObject({ name: 'Bâtiment de la Mala škola à Koceljeva', rarity: 'C', atk: null });
    // Aucun prix n'est demandé à la simple lecture.
    expect(await db.price_queue.count()).toBe(0);
  });

  it('met en file en p1 les prix manquants, clé carte + rareté de l’exemplaire', async () => {
    await db.prices.put(price({}));
    const requests = [
      { card_id: BATIMENT, rarity: 'SR' as const },
      { card_id: BODOM, rarity: 'R' as const },
      { card_id: BODOM, rarity: 'R' as const },
      { card_id: EIFFEL, rarity: 'L' as const },
    ];
    const { prices, enqueued } = await tradePrices(db, requests, { enqueue: true, now: NOW });
    expect(enqueued).toBe(2);
    const queue = await db.price_queue.toArray();
    expect(queue.map((q) => [q.card_id, q.rarity, q.priority])).toEqual(
      expect.arrayContaining([
        [BODOM, 'R', PRIORITY.visible],
        [EIFFEL, 'L', PRIORITY.visible],
      ]),
    );
    expect(queue).toHaveLength(2);
    expect(prices.map((p) => [p.card_id, p.price?.avg ?? null, p.pending])).toEqual([
      [BATIMENT, 1000, false],
      [BODOM, null, true],
      [EIFFEL, null, true],
    ]);

    // Relecture sans mise en file (rythme des 5 s) : rien de plus en file.
    expect((await tradePrices(db, requests, { enqueue: false, now: NOW })).enqueued).toBe(0);
  });

  it('trouve l’image des cartes connues pour les mini-cartes', async () => {
    await recordTrades(db, fixture, { now: NOW });
    const previews = await cardPreviews(db, ['Tour  Eiffel', 'Inconnue']);
    expect(previews).toEqual({ 'Tour Eiffel': [{ rarity: 'UR', image_url: expect.any(String), hide_image: true }] });
  });
});

describe('valeur d’un côté', () => {
  it('additionne les moyennes connues et les WikiBidous', () => {
    const value = sideValue([{ price: price({ avg: 1000 }), pending: false }, { price: price({ avg: 250.4 }), pending: false }], 150);
    expect(value).toEqual({ total: 1400.4, priced: 2, unpriced: 0, pending: 0 });
  });

  it('laisse hors du total une carte invendue ou sans prix, et le signale', () => {
    const unsold = price({ count: 0, avg: null, min: null, max: null, stats_date: null });
    const value = sideValue([
      { price: price({ avg: 1000 }), pending: false },
      { price: unsold, pending: false },
      { price: null, pending: true },
      undefined,
    ]);
    expect(value).toEqual({ total: 1000, priced: 1, unpriced: 3, pending: 2 });
  });
});

describe('association d’un bloc affiché à un échange', () => {
  it('préfère l’échange dont toutes les cartes et les joueurs apparaissent', () => {
    const [first, second] = parseTrades(fixture, NOW).trades;
    const titles = new Set(['Bâtiment de la Mala škola à Koceljeva', 'Bodom', 'Tour Eiffel']);
    const text = 'Alice propose à Bob';
    expect(tradeMatchScore(first!, titles, text)).toBe(3 * 30 + 100 + 2 * 12);
    // Échange sans carte : seuls les noms comptent.
    expect(tradeMatchScore(second!, titles, text)).toBe(12);
    expect(tradeMatchScore(first!, new Set(['Bodom']), '')).toBe(30 - 2 * 20);
  });
});
