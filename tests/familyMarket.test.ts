import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type WikiMasterDB } from '../src/lib/db';
import {
  cardMarketQueries,
  mainTitle,
  marketSearchPath,
  offerStatus,
  parseMarketOffers,
  planMarketQueries,
  searchMarket,
  titleTokens,
} from '../src/lib/families/market';

const auction = (id: string, cardId: string, extra: Record<string, unknown> = {}) => ({
  id,
  card_id: cardId,
  status: 'active',
  snapshot_rarity: 'SR',
  current_bid: null,
  base_amount: 120,
  end_at: '2026-12-06T10:00:00Z',
  seller: { username: 'bob' },
  card: { id: cardId, wikipedia_title: `Titre ${cardId}`, rarity: 'R', image_url: null },
  ...extra,
});

describe('marché des cartes manquantes', () => {
  it('réduit les titres à leurs mots utiles', () => {
    expect(titleTokens('Ligue des champions de l’UEFA 2004-2005')).toEqual(['ligue', 'champions', 'uefa']);
    expect(mainTitle('Mercure (planète)')).toBe('Mercure');
    expect(cardMarketQueries('Mercure (planète)')).toEqual(['Mercure', 'Mercure (planète)']);
    expect(cardMarketQueries('Stade de France')).toEqual(['Stade de France', 'france']);
  });

  it('couvre les cartes avec peu de requêtes, le titre pour les isolées', () => {
    const plan = planMarketQueries([
      { card_id: 'a', name: 'Coupe du monde de football 1998' },
      { card_id: 'b', name: 'Coupe du monde de football 2018' },
      { card_id: 'c', name: 'Coupe de France de football' },
      { card_id: 'd', name: 'Mercure (planète)' },
    ]);
    expect(plan).toEqual([
      { query: 'football', card_ids: ['a', 'b', 'c'] },
      { query: 'Mercure', card_ids: ['d'] },
    ]);
  });

  it('construit l’adresse comme le legacy', () => {
    expect(marketSearchPath('tour eiffel', 1)).toBe('/api/marketplace?page=1&limit=50&sort=recent&q=tour+eiffel');
  });

  it('lit les enchères actives, leur prix et la page suivante', () => {
    const { offers, hasMore } = parseMarketOffers({
      auctions: [
        auction('x1', 'a', { current_bid: 150, current_bidder: { id: 'moi', username: 'camhu' } }),
        auction('x2', 'b', { is_shiny: true, snapshot_rarity: null }),
        auction('x3', 'c', { status: 'settled_sold' }),
        { id: 'cassée' },
      ],
      hasMore: false,
    });
    expect(hasMore).toBe(false);
    expect(offers).toEqual([
      { auction_id: 'x1', card_id: 'a', rarity: 'SR', shiny: false, price: 150, end_at: '2026-12-06T10:00:00Z', seller: 'bob', bidder_id: 'moi' },
      { auction_id: 'x2', card_id: 'b', rarity: 'R', shiny: true, price: 120, end_at: '2026-12-06T10:00:00Z', seller: 'bob', bidder_id: null },
    ]);
    // Sans hasMore : page pleine = suite possible.
    expect(parseMarketOffers({ auctions: Array.from({ length: 50 }, (_, i) => auction(`y${i}`, 'a')) }).hasMore).toBe(true);
  });

  it('signale les enchères où le joueur participe', () => {
    const mine = new Set(['x1']);
    expect(offerStatus({ auction_id: 'x2', bidder_id: 'moi' }, 'moi', mine)).toBe('leading');
    expect(offerStatus({ auction_id: 'x1', bidder_id: 'autre' }, 'moi', mine)).toBe('outbid');
    expect(offerStatus({ auction_id: 'x1', bidder_id: 'autre' }, null, mine)).toBe('bid');
    expect(offerStatus({ auction_id: 'x2', bidder_id: null }, null, mine)).toBeNull();
  });

  describe('recherche', () => {
    let db: WikiMasterDB;
    beforeEach(async () => {
      db = createDb(`test-${crypto.randomUUID()}`);
      await db.open();
    });
    afterEach(async () => {
      await db.delete();
    });

    it('lit une page et enregistre ses cartes', async () => {
      let url = '';
      const fetchImpl = async (input: string) => {
        url = input;
        return new Response(JSON.stringify({ auctions: [auction('x1', 'a')], hasMore: false }));
      };
      const result = await searchMarket(db, 'football', 2, { fetchImpl, now: 5 });
      expect(url).toBe('https://www.wiki-masters.com/api/marketplace?page=2&limit=50&sort=recent&q=football');
      expect(result.offers.map((o) => o.auction_id)).toEqual(['x1']);
      expect(await db.cards.get('a')).toMatchObject({ name: 'Titre a', updated_at: 5 });
      // Simple liste : aucun prix mis en file.
      expect(await db.price_queue.count()).toBe(0);
    });
  });
});
