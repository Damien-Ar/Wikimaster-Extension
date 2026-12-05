import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Dexie from 'dexie';
import { createDb, cardSchema, copySchema, listingSchema, priceSchema, type WikiMasterDB } from '../src/lib/db';

const CARD = '0b8f3a52-6c1d-4f4e-9a57-2f0c1e7d9b10';

describe('base WikiMasters', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
  });

  afterEach(async () => {
    await db.delete();
  });

  it('crée les tables avec leurs clés et index', () => {
    expect(db.tables.map((t) => t.name).sort()).toEqual(['cards', 'copies', 'families', 'listings', 'price_queue', 'prices', 'pulls', 'tags']);
    expect(db.verno).toBe(8);

    const copies = db.table('copies').schema;
    expect(copies.primKey.name).toBe('copy_id');
    expect(copies.indexes.map((i) => i.name).sort()).toEqual(
      ['[card_id+rarity]', 'added_at', 'card_id', 'tags'].sort(),
    );
    expect(copies.idxByName.tags?.multi).toBe(true);

    expect(db.table('cards').schema.primKey.name).toBe('card_id');
    expect(db.table('tags').schema.primKey.name).toBe('tag_id');
    expect(db.table('prices').schema.primKey.name).toBe('[card_id+rarity]');
    expect(db.table('listings').schema.primKey.name).toBe('listing_id');

    const pulls = db.table('pulls').schema;
    expect(pulls.primKey.name).toBe('pull_id');
    expect(pulls.indexes.map((i) => i.name).sort()).toEqual(['pulled_at', 'rarity']);
  });

  it('stocke et retrouve des lignes validées par Zod', async () => {
    const copy = copySchema.parse({
      copy_id: 'c1',
      card_id: CARD,
      rarity: 'SR',
      shiny: false,
      starred: true,
      added_at: 1_700_000_000_000,
      tags: ['tag-echange', 'tag-favori'],
    });
    await db.copies.add(copy);
    await db.cards.put(
      cardSchema.parse({
        card_id: CARD,
        name: 'Tour Eiffel',
        rarity: 'SR',
        image_url: null,
        hide_image: false,
        wikipedia_url: null,
        category: 'monument',
        atk: null,
        def: null,
        updated_at: 0,
      }),
    );
    expect(await db.cards.where('category').equals('monument').count()).toBe(1);
    expect(await db.copies.where({ card_id: CARD, rarity: 'SR' }).count()).toBe(1);
    expect(await db.copies.where('tags').equals('tag-favori').count()).toBe(1);

    const price = priceSchema.parse({
      card_id: CARD,
      rarity: 'SR',
      avg: 120,
      min: 80,
      max: 200,
      count: 14,
      stats_date: '2026-11-23',
      loaded_at: 1_700_000_000_000,
    });
    await db.prices.put(price);
    expect(await db.prices.get([CARD, 'SR'])).toEqual(price);

    const listing = listingSchema.parse({
      listing_id: 'l1',
      card_id: CARD,
      copy_id: 'c1',
      shiny: false,
      starred: false,
      tags: [],
      rarity: 'SR',
      price: 150,
      status: 'active',
      listed_at: 1_700_000_000_000,
      closed_at: null,
    });
    await db.listings.add(listing);
    expect(await db.listings.where('status').equals('active').count()).toBe(1);
  });

  it('refuse une rareté inconnue', () => {
    expect(() => priceSchema.parse({ card_id: CARD, rarity: 'XX', avg: 1, min: 1, max: 1, count: 1, stats_date: '2026-11-23', loaded_at: 0 })).toThrow();
  });

  it('exige stats_date null pour une carte invendue', () => {
    const base = { card_id: CARD, rarity: 'C', avg: null, min: null, max: null, loaded_at: 0 };
    expect(priceSchema.safeParse({ ...base, count: 0, stats_date: null }).success).toBe(true);
    expect(priceSchema.safeParse({ ...base, count: 0, stats_date: '2026-11-23' }).success).toBe(false);
  });
});

describe('migration v1 → v5', () => {
  it('déplace le nom et l’image des exemplaires vers cards', async () => {
    const name = `test-${crypto.randomUUID()}`;
    const v1 = new Dexie(name);
    v1.version(1).stores({
      copies: 'copy_id, card_id, [card_id+rarity], added_at, *tags',
      prices: '[card_id+rarity]',
      listings: 'listing_id, card_id, [card_id+rarity], status, listed_at',
    });
    await v1.table('copies').add({
      copy_id: 'c1', card_id: CARD, rarity: 'C', shiny: false, starred: false,
      added_at: 1, tags: ['Échange'], name: 'Ayala Pines', image_url: 'https://example.test/a.jpg',
    });
    v1.close();

    const db = createDb(name);
    await db.open();
    expect(await db.copies.get('c1')).not.toHaveProperty('name');
    expect(await db.copies.get('c1')).not.toHaveProperty('image_url');
    // v5 : les anciens noms d'étiquettes sont vidés, en attendant leurs ids.
    expect((await db.copies.get('c1'))?.tags).toEqual([]);
    expect(await db.cards.get(CARD)).toMatchObject({ name: 'Ayala Pines', image_url: 'https://example.test/a.jpg', rarity: 'C' });
    await db.delete();
  });
});
