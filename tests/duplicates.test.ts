import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildDuplicates } from '../src/lib/collection/duplicates';
import { createDb, type WikiMasterDB } from '../src/lib/db';

const NOW = Date.parse('2026-12-05T08:30:00Z');
const copy = (copy_id: string, card_id: string, over: Partial<{ shiny: boolean; starred: boolean; rarity: 'C' | 'R' }> = {}) => ({
  copy_id, card_id, rarity: 'C' as const, shiny: false, starred: false, added_at: 0, tags: [] as string[], ...over,
});
const card = (card_id: string, name: string) => ({
  card_id, name, rarity: 'C' as const, image_url: `https://img/${card_id}.jpg`, hide_image: false,
  wikipedia_url: null, category: null, atk: null, def: null, updated_at: 0,
});

describe('doublons', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    await db.cards.bulkPut([card('a', 'Alpha'), card('b', 'Bravo'), card('c', 'Charlie'), card('d', 'Delta')]);
    await db.copies.bulkPut([
      copy('a1', 'a'), copy('a2', 'a', { shiny: true }),
      copy('b1', 'b'), copy('b2', 'b'), copy('b3', 'b', { starred: true }),
      copy('c1', 'c'),
      copy('d1', 'd'), copy('d2', 'd'),
    ]);
    await db.prices.bulkPut([
      { card_id: 'a', rarity: 'C', count: 3, avg: 200, min: 150, max: 250, stats_date: '2026-11-23', loaded_at: NOW },
      { card_id: 'd', rarity: 'C', count: 2, avg: 500, min: 400, max: 600, stats_date: '2026-11-23', loaded_at: NOW },
    ]);
  });

  afterEach(async () => {
    await db.delete();
  });

  it('liste les cartes en plusieurs exemplaires, brillants compris, triées comme le legacy', async () => {
    const { rows, summary, complete } = await buildDuplicates(db);
    expect(rows.map((r) => [r.card_id, r.copies, r.extra_copies, r.shiny_copies, r.starred, r.average, r.extra_value])).toEqual([
      ['b', 3, 2, 0, true, null, null],
      ['d', 2, 1, 0, false, 500, 500],
      ['a', 2, 1, 1, false, 200, 200],
    ]);
    expect(summary).toEqual({ cards: 3, extra_copies: 4, priced_cards: 2, extra_value: 700 });
    expect(complete).toBe(false);
  });

  it('est complète quand toutes les raretés ont été lues', async () => {
    const all = { C: NOW - 3_600_000, PC: NOW, R: NOW, SR: NOW, UR: NOW, L: NOW };
    expect(await buildDuplicates(db, all)).toMatchObject({ complete: true, read_at: NOW - 3_600_000 });
    expect(await buildDuplicates(db, { C: NOW })).toMatchObject({ complete: false, read_at: NOW });
  });
});
