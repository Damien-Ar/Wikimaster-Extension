import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Card, type Price, type WikiMasterDB } from '../src/lib/db';
import { badgeView, priceDetail, priceFlags, SINGLE_SALE_TITLE, STALE_TITLE } from '../src/lib/prices/display';
import { normalizeTitle, pricesForShownCards } from '../src/lib/prices/lookup';
import { PRIORITY } from '../src/lib/prices/queue';

const NOW = Date.parse('2026-12-04T20:00:00Z');
const DAY = 24 * 3600_000;
const price = (over: Partial<Price> = {}): Price => ({
  card_id: 'card-a', rarity: 'C', count: 3, avg: 1234.4, min: 1000, max: 1500, stats_date: '2026-11-23', loaded_at: NOW, ...over,
});
const card = (over: Partial<Card>): Card => ({
  card_id: 'card-a', name: 'Ayala Pines', rarity: 'C', image_url: null, hide_image: false,
  wikipedia_url: null, category: null, atk: null, def: null, updated_at: 0, ...over,
});

describe('badge de prix', () => {
  it('affiche la moyenne, et le détail en infobulle', () => {
    const view = badgeView({ card_id: 'card-a', price: price(), pending: false }, NOW);
    expect(view.variant).toBe('price');
    expect(view.text).toBe('Moy. 1\u202f234 W');
    expect(view.title).toContain('min 1\u202f000 W');
    expect(view.title).toContain('3 ventes, semaine du 23/11');
  });

  it('ne signale pas une moyenne de la semaine N-2', () => {
    const view = badgeView({ card_id: 'card-a', price: price({ stats_date: '2026-11-16' }), pending: false }, NOW);
    expect(view).toMatchObject({ variant: 'price', stale: false, singleSale: false });
    expect(view.text).not.toContain('⏳');
    expect(view.title).not.toContain(STALE_TITLE);
  });

  it('signale une moyenne vieille (N-3, N-4)', () => {
    for (const stats_date of ['2026-11-09', '2026-11-02']) {
      const view = badgeView({ card_id: 'card-a', price: price({ stats_date }), pending: false }, NOW);
      expect(view).toMatchObject({ variant: 'stale', stale: true, singleSale: false });
      expect(view.text).toBe('Moy. 1 234 W ⏳');
      expect(view.title).toContain(STALE_TITLE);
    }
  });

  it('signale une moyenne d’une seule vente', () => {
    const view = badgeView({ card_id: 'card-a', price: price({ count: 1 }), pending: false }, NOW);
    expect(view).toMatchObject({ variant: 'price', stale: false, singleSale: true, text: 'Moy. 1 234 W' });
    expect(view.title).toContain('1 vente, semaine du 23/11');
    expect(view.title).toContain(SINGLE_SALE_TITLE);
  });

  it('cumule moyenne vieille et une seule vente', () => {
    const view = badgeView({ card_id: 'card-a', price: price({ count: 1, stats_date: '2026-11-09' }), pending: false }, NOW);
    expect(view).toMatchObject({ variant: 'stale', stale: true, singleSale: true });
    expect(view.text).toContain('⏳');
    expect(view.title).toContain(SINGLE_SALE_TITLE);
    expect(view.title).toContain(STALE_TITLE);
  });

  it('donne les mêmes indicateurs hors badge (« Plus chères », doublons)', () => {
    expect(priceFlags(price({ count: 1, stats_date: '2026-11-02' }), NOW)).toEqual({ stale: true, singleSale: true });
    expect(priceFlags(price(), NOW)).toEqual({ stale: false, singleSale: false });
    expect(priceFlags(price({ count: 0, avg: null, stats_date: null }), NOW)).toEqual({ stale: false, singleSale: false });
    expect(priceDetail(price({ count: 1, stats_date: '2026-11-09' }), NOW)).toBe(
      'Moyenne 1 234 W · min 1 000 W · max 1 500 W · 1 vente, semaine du 09/11. ' +
        `${SINGLE_SALE_TITLE} ${STALE_TITLE}`,
    );
  });

  it('affiche « Invendue » quand count vaut 0', () => {
    const p = price({ count: 0, avg: null, min: null, max: null, stats_date: null });
    expect(badgeView({ card_id: 'card-a', price: p, pending: false }, NOW)).toMatchObject({
      text: 'Invendue',
      variant: 'unsold',
      stale: false,
      singleSale: false,
    });
  });

  it('montre le chargement ou une carte inconnue', () => {
    expect(badgeView({ card_id: 'card-a', price: null, pending: true }, NOW).variant).toBe('loading');
    expect(badgeView({ card_id: null, price: null, pending: false }, NOW).variant).toBe('unknown');
  });
});

describe('prix des cartes affichées', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    await db.cards.bulkPut([
      card({}),
      card({ card_id: 'card-b', name: 'Tour Eiffel', rarity: 'SR' }),
      card({ card_id: 'card-b2', name: 'Tour Eiffel', rarity: 'L' }),
      card({ card_id: 'card-c', name: 'Mont Blanc', rarity: 'R' }),
    ]);
    await db.prices.bulkPut([
      price(),
      price({ card_id: 'card-c', rarity: 'R', stats_date: '2026-11-09', loaded_at: NOW - 10 * DAY }),
    ]);
  });

  afterEach(async () => {
    await db.delete();
  });

  it('retrouve les cartes par titre, renvoie les prix et met en file les manquants', async () => {
    const { results, enqueued } = await pricesForShownCards(
      db,
      [
        { name: ' Ayala  Pines ', rarity: null },
        { name: 'Tour Eiffel', rarity: 'L' },
        { name: 'Mont Blanc', rarity: 'R' },
        { name: 'Inconnue', rarity: 'C' },
      ],
      NOW,
    );

    expect(results.map((r) => [r.card_id, r.rarity, r.pending])).toEqual([
      ['card-a', 'C', false],
      ['card-b2', 'L', true],
      ['card-c', 'R', true],
      [null, 'C', false],
    ]);
    expect(results[0]?.price?.avg).toBe(1234.4);
    // card-c garde son ancien prix pendant le rechargement.
    expect(results[2]?.price?.stats_date).toBe('2026-11-09');
    expect(enqueued).toBe(2);
    expect(await db.price_queue.get(['card-b2', 'L'])).toMatchObject({ priority: PRIORITY.visible });
  });

  it('normalise les titres', () => {
    expect(normalizeTitle('  Tour\n  Eiffel ')).toBe('Tour Eiffel');
  });
});
