import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, copySchema, listingSchema, priceSchema, type WikiMasterDB } from '../src/lib/db';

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

  it('crée les trois tables avec leurs clés et index', () => {
    expect(db.tables.map((t) => t.name).sort()).toEqual(['copies', 'listings', 'prices']);

    const copies = db.table('copies').schema;
    expect(copies.primKey.name).toBe('copy_id');
    expect(copies.indexes.map((i) => i.name).sort()).toEqual(
      ['[card_id+rarity]', 'added_at', 'card_id', 'tags'].sort(),
    );
    expect(copies.idxByName.tags?.multi).toBe(true);

    expect(db.table('prices').schema.primKey.name).toBe('[card_id+rarity]');
    expect(db.table('listings').schema.primKey.name).toBe('listing_id');
  });

  it('stocke et retrouve des lignes validées par Zod', async () => {
    const copy = copySchema.parse({
      copy_id: 'c1',
      card_id: CARD,
      rarity: 'SR',
      shiny: false,
      starred: true,
      added_at: 1_700_000_000_000,
      tags: ['échange', 'favori'],
      name: 'Tour Eiffel',
      image_url: 'https://example.test/eiffel.png',
    });
    await db.copies.add(copy);
    expect(await db.copies.where({ card_id: CARD, rarity: 'SR' }).count()).toBe(1);
    expect(await db.copies.where('tags').equals('favori').count()).toBe(1);

    const price = priceSchema.parse({
      card_id: CARD,
      rarity: 'SR',
      avg: 120,
      min: 80,
      max: 200,
      count: 14,
      updated_at: 1_700_000_000_000,
    });
    await db.prices.put(price);
    expect(await db.prices.get([CARD, 'SR'])).toEqual(price);

    const listing = listingSchema.parse({
      listing_id: 'l1',
      card_id: CARD,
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
    expect(() => priceSchema.parse({ card_id: CARD, rarity: 'XX', avg: 1, min: 1, max: 1, count: 1, updated_at: 0 })).toThrow();
  });
});
