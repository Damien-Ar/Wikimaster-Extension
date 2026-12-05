import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type WikiMasterDB } from '../src/lib/db';
import { parseAuctions, recordAuctions } from '../src/lib/market/auctions';
import { isMarketSeenMessage, marketRead, PAGE_MESSAGE_SOURCE } from '../src/lib/market/siteListing';
import { pricesForShownCards } from '../src/lib/prices/lookup';

const ORIGIN = 'https://www.wiki-masters.com';
const NOW = Date.parse('2026-12-05T07:00:00Z');
const AUCTION_ID = '0b8f3a52-6c1d-4f4e-9a57-2f0c1e7d9b10';
const auction = (n: number, rarity = 'SR') => ({
  id: `auction-${n}`,
  card_id: `card-${n}`,
  snapshot_rarity: rarity,
  base_amount: 100,
  card: { id: `card-${n}`, wikipedia_title: `Carte ${n}`, rarity: 'R', image_url: null, wikipedia_url: `https://fr.wikipedia.org/wiki/Carte_${n}` },
});

describe('lectures du marché', () => {
  it('distingue la liste et l’inspection d’une enchère', () => {
    expect(marketRead('GET', `${ORIGIN}/api/marketplace?page=1&limit=50&sort=recent`, ORIGIN)).toEqual({ inspect: false });
    expect(marketRead(undefined, `/api/marketplace/${AUCTION_ID}`, ORIGIN)).toEqual({ inspect: true });
    expect(marketRead('GET', '/api/marketplace/mine', ORIGIN)).toBeNull();
    expect(marketRead('POST', '/api/marketplace', ORIGIN)).toBeNull();
    expect(marketRead('GET', `/api/marketplace/cards/${AUCTION_ID}/price-history`, ORIGIN)).toBeNull();
  });

  it('lit les cartes d’une liste ou d’un détail, avec la rareté de l’exemplaire vendu', () => {
    const list = parseAuctions({ auctions: [auction(1), auction(2, 'L'), { id: 'cassée' }], hasMore: true }, NOW);
    expect(list.map((a) => [a.card_id, a.name, a.rarity])).toEqual([
      ['card-1', 'Carte 1', 'SR'],
      ['card-2', 'Carte 2', 'L'],
    ]);
    expect(parseAuctions({ auction: auction(3) }, NOW)[0]?.card).toMatchObject({ card_id: 'card-3', rarity: 'R', updated_at: NOW });
  });

  it('valide le message de la page', () => {
    expect(isMarketSeenMessage({ source: PAGE_MESSAGE_SOURCE, type: 'market-seen', inspect: false, response: {} })).toBe(true);
    expect(isMarketSeenMessage({ source: PAGE_MESSAGE_SOURCE, type: 'market-seen', response: {} })).toBe(false);
  });
});

describe('prix sur le marché', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
  });

  afterEach(async () => {
    await db.delete();
  });

  it('la liste enregistre les cartes sans charger de prix', async () => {
    expect(await recordAuctions(db, { auctions: [auction(1), auction(2)] }, { inspect: false, now: NOW })).toMatchObject({ enqueued: 0 });
    expect(await db.cards.count()).toBe(2);
    expect(await db.price_queue.count()).toBe(0);

    // Badges de la liste : prix lus en base seulement, rien en file.
    const { results, enqueued } = await pricesForShownCards(db, [{ name: 'Carte 1', rarity: 'SR' }], NOW, { enqueue: false });
    expect(enqueued).toBe(0);
    expect(results[0]).toMatchObject({ card_id: 'card-1', price: null, pending: false });
  });

  it('l’inspection d’une enchère met son prix en file, pour la rareté vendue', async () => {
    const result = await recordAuctions(db, { auction: auction(1, 'UR') }, { inspect: true, now: NOW });
    expect(result).toEqual({
      auctions: [{ auction_id: 'auction-1', card_id: 'card-1', name: 'Carte 1', rarity: 'UR' }],
      enqueued: 1,
    });
    expect(await db.price_queue.get(['card-1', 'UR'])).toMatchObject({ priority: 0 });
  });
});
