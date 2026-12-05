import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RateLimitedError } from '../src/lib/api/client';
import { catalogPath, parseCatalogPage, searchCatalog } from '../src/lib/cards/catalog';
import { createDb, type WikiMasterDB } from '../src/lib/db';
import { addCardsToFamily, createFamily } from '../src/lib/families/families';

const NOW = Date.parse('2026-12-05T08:00:00Z');
const siteCard = (id: string, name: string, rarity = 'R') => ({
  id,
  wikipedia_title: name,
  rarity,
  image_url: `https://img.test/${id}.jpg`,
  hide_image: false,
  wikipedia_url: null,
  category: 'Monument',
  atk: 10,
  def: 20,
});

describe('catalogue du site', () => {
  it('construit l’adresse : tri par nom, une rareté par paramètre, wishlist seulement si actif', () => {
    expect(catalogPath({ query: ' truc ', rarities: ['UR', 'L'], wishlist: true, page: 0 })).toBe(
      '/api/cards?page=0&q=truc&rarity=L&rarity=UR&sort=name&wishlist=1',
    );
    expect(catalogPath({ query: 'tour eiffel', rarities: [], wishlist: false, page: 2 })).toBe('/api/cards?page=2&q=tour+eiffel&sort=name');
    // Liste de souhaits sans texte : pas de q.
    expect(catalogPath({ query: '  ', rarities: [], wishlist: true, page: 0 })).toBe('/api/cards?page=0&sort=name&wishlist=1');
  });

  it('lit les cartes à plat ou sous card, et searchHasMore', () => {
    const page = parseCatalogPage(
      {
        cards: [siteCard('a', 'Alpha'), { card_id: 'b', card: siteCard('b', 'Beta', 'L') }, { id: 'cassée' }],
        searchHasMore: true,
      },
      NOW,
    );
    expect(page.hasMore).toBe(true);
    expect(page.cards.map((c) => [c.card_id, c.name, c.rarity])).toEqual([
      ['a', 'Alpha', 'R'],
      ['b', 'Beta', 'L'],
    ]);
    expect(page.cards[0]).toMatchObject({ category: 'Monument', atk: 10, def: 20, updated_at: NOW });
    expect(parseCatalogPage({ cards: [] }, NOW).hasMore).toBe(false);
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

    it('enregistre les cartes trouvées et indique possession et famille', async () => {
      let url = '';
      const fetchImpl = async (input: string) => {
        url = input;
        return new Response(JSON.stringify({ cards: [siteCard('a', 'Alpha'), siteCard('b', 'Beta')], searchHasMore: false }));
      };
      await db.copies.put({ copy_id: 'c1', card_id: 'a', rarity: 'R', shiny: false, starred: false, added_at: 1, tags: [] });
      await createFamily(db, 'F', { id: 'f1' });

      const found = await searchCatalog(db, { query: 'a', rarities: [], wishlist: false, page: 0 }, { familyId: 'f1', fetchImpl, now: NOW });
      expect(url).toBe('https://www.wiki-masters.com/api/cards?page=0&q=a&sort=name');
      expect(found).toMatchObject({ page: 0, hasMore: false });
      expect(found.results.map((r) => [r.card.card_id, r.copies, r.in_family])).toEqual([
        ['a', 1, false],
        ['b', 0, false],
      ]);
      expect(await db.cards.get('b')).toMatchObject({ name: 'Beta', updated_at: NOW });

      // Les cartes du catalogue peuvent maintenant rejoindre la famille.
      expect(await addCardsToFamily(db, 'f1', ['b'])).toBe(1);
      const again = await searchCatalog(db, { query: 'a', rarities: [], wishlist: false, page: 0 }, { familyId: 'f1', fetchImpl, now: NOW });
      expect(again.results.find((r) => r.card.card_id === 'b')?.in_family).toBe(true);
    });

    it('remonte la limite du site', async () => {
      const fetchImpl = async () => new Response('{}', { status: 429, headers: { 'retry-after': '30' } });
      await expect(searchCatalog(db, { query: 'a', rarities: [], wishlist: false, page: 0 }, { fetchImpl })).rejects.toBeInstanceOf(
        RateLimitedError,
      );
    });
  });
});
