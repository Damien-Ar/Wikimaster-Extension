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
    expect(rows.map((r) => r.price?.count ?? null)).toEqual([null, 2, 3]);
    expect(complete).toBe(false);
  });

  it('est complète quand toutes les raretés ont été lues', async () => {
    const all = { C: NOW - 3_600_000, PC: NOW, R: NOW, SR: NOW, UR: NOW, L: NOW };
    expect(await buildDuplicates(db, all)).toMatchObject({ complete: true, read_at: NOW - 3_600_000 });
    expect(await buildDuplicates(db, { C: NOW })).toMatchObject({ complete: false, read_at: NOW });
  });
});

import { isTagCopyRequest, PAGE_MESSAGE_SOURCE, SUPABASE_ORIGIN, tagCopyRequestInit } from '../src/lib/market/siteListing';

describe('doublons : vente et étiquettes', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    await db.cards.put(card('a', 'Alpha'));
    await db.tags.bulkPut([
      { tag_id: 't2', name: 'Vente', color: null, updated_at: 0 },
      { tag_id: 't1', name: 'Échange', color: '#f00', updated_at: 0 },
    ]);
    await db.copies.bulkPut([
      { ...copy('a1', 'a', { starred: true }), tags: ['t1'] },
      copy('a2', 'a', { shiny: true }),
      copy('a3', 'a'),
    ]);
  });

  afterEach(async () => {
    await db.delete();
  });

  it('range les exemplaires : ordinaires, brillants, puis favoris, et donne les étiquettes du joueur', async () => {
    const data = await buildDuplicates(db);
    expect(data.rows[0]?.copies_detail.map((c) => c.copy_id)).toEqual(['a3', 'a2', 'a1']);
    expect(data.rows[0]?.copies_detail[2]?.tags).toEqual(['t1']);
    expect(data.tags.map((t) => t.name)).toEqual(['Échange', 'Vente']);
  });

  it('prépare les requêtes Supabase comme celles du site', () => {
    const auth = { apikey: 'k', authorization: 'Bearer t' };
    const add = tagCopyRequestInit('add', 'c1', 't1', auth);
    expect(add.url).toBe(`${SUPABASE_ORIGIN}/rest/v1/user_card_tags`);
    expect(add.init.method).toBe('POST');
    expect(JSON.parse(String(add.init.body))).toEqual({ user_card_id: 'c1', tag_id: 't1' });
    expect(add.init.headers).toMatchObject({ apikey: 'k', authorization: 'Bearer t', 'content-type': 'application/json' });

    const remove = tagCopyRequestInit('remove', 'c1', 't1', auth);
    expect(remove.url).toBe(`${SUPABASE_ORIGIN}/rest/v1/user_card_tags?user_card_id=eq.c1&tag_id=eq.t1`);
    expect(remove.init.method).toBe('DELETE');
  });

  it('valide la demande venant de l’extension', () => {
    const ask = { source: PAGE_MESSAGE_SOURCE, type: 'tag-copy-request', request_id: 'r', op: 'add', user_card_id: 'c1', tag_id: 't1' };
    expect(isTagCopyRequest(ask)).toBe(true);
    expect(isTagCopyRequest({ ...ask, op: 'delete' })).toBe(false);
  });
});
