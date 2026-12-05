import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type WikiMasterDB } from '../src/lib/db';
import { inspectedCardId, isCardInspectedMessage, PAGE_MESSAGE_SOURCE, SUPABASE_ORIGIN } from '../src/lib/market/siteListing';
import { enqueueInspectedCard, PRIORITY } from '../src/lib/prices/queue';

const CARD = '2d471f16-4f7a-4a4a-befb-e84d1c993f3f';
const NOW = Date.parse('2026-12-05T08:10:00Z');

describe('inspection d’une carte sur le site', () => {
  it('repère la lecture du résumé (trame de Damien)', () => {
    expect(inspectedCardId('GET', `${SUPABASE_ORIGIN}/rest/v1/cards?select=summary&id=eq.${CARD}`)).toBe(CARD);
    expect(inspectedCardId(undefined, `${SUPABASE_ORIGIN}/rest/v1/cards?id=eq.${CARD}&select=id,summary`)).toBe(CARD);
  });

  it('ignore les autres lectures de cards', () => {
    expect(inspectedCardId('GET', `${SUPABASE_ORIGIN}/rest/v1/cards?select=id,wikipedia_title&id=eq.${CARD}`)).toBeNull();
    expect(inspectedCardId('GET', `${SUPABASE_ORIGIN}/rest/v1/cards?select=summary&id=in.(a,b)`)).toBeNull();
    expect(inspectedCardId('POST', `${SUPABASE_ORIGIN}/rest/v1/cards?select=summary&id=eq.${CARD}`)).toBeNull();
    expect(inspectedCardId('GET', `${SUPABASE_ORIGIN}/rest/v1/user_card_tags?select=summary&id=eq.${CARD}`)).toBeNull();
  });

  it('valide le message de la page', () => {
    expect(isCardInspectedMessage({ source: PAGE_MESSAGE_SOURCE, type: 'card-inspected', card_id: CARD })).toBe(true);
    expect(isCardInspectedMessage({ source: PAGE_MESSAGE_SOURCE, type: 'card-inspected' })).toBe(false);
  });
});

describe('prix de la carte inspectée', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    await db.cards.put({
      card_id: CARD, name: 'Carte', rarity: 'R', image_url: null, hide_image: false,
      wikipedia_url: null, category: null, atk: null, def: null, updated_at: 0,
    });
  });

  afterEach(async () => {
    await db.delete();
  });

  it('met en tête de file les raretés des exemplaires possédés', async () => {
    const copy = { card_id: CARD, shiny: false, starred: false, added_at: 0, tags: [] };
    await db.copies.bulkPut([{ ...copy, copy_id: 'c1', rarity: 'SR' }, { ...copy, copy_id: 'c2', rarity: 'L' }]);
    expect(await enqueueInspectedCard(db, CARD, NOW)).toBe(2);
    expect(await db.price_queue.get([CARD, 'SR'])).toMatchObject({ priority: PRIORITY.inspected });
    expect(await db.price_queue.get([CARD, 'R'])).toBeUndefined();
  });

  it('passe devant les badges déjà en file, même plus anciens', async () => {
    const { enqueuePrices } = await import('../src/lib/prices/queue');
    await enqueuePrices(db, [{ card_id: 'badge', rarity: 'C' }], PRIORITY.visible, { now: NOW - 60_000 });
    await enqueuePrices(db, [{ card_id: 'famille', rarity: 'C' }], 5, { now: NOW - 60_000 });
    await enqueueInspectedCard(db, CARD, NOW);
    const order = (await db.price_queue.orderBy('[priority+enqueued_at]').toArray()).map((q) => q.card_id);
    expect(order).toEqual([CARD, 'badge', 'famille']);

    // Une carte déjà en file comme badge remonte en tête à l'inspection.
    await enqueueInspectedCard(db, CARD, NOW);
    await enqueuePrices(db, [{ card_id: 'badge', rarity: 'C' }], PRIORITY.inspected, { now: NOW + 1 });
    expect((await db.price_queue.get(['badge', 'C']))?.priority).toBe(PRIORITY.inspected);
  });

  it('prend la rareté du catalogue sans exemplaire, et ne redemande pas un prix à jour', async () => {
    expect(await enqueueInspectedCard(db, CARD, NOW)).toBe(1);
    await db.price_queue.clear();
    await db.prices.put({ card_id: CARD, rarity: 'R', count: 2, avg: 10, min: 9, max: 11, stats_date: '2026-11-23', loaded_at: NOW });
    expect(await enqueueInspectedCard(db, CARD, NOW)).toBe(0);
    expect(await enqueueInspectedCard(db, 'inconnue', NOW)).toBe(0);
  });
});

import { cardFromSupabaseRow } from '../src/lib/cards/supabaseCard';
import { cardRowUrl, isCardFetchedMessage, isFetchCardRequest, supabaseAuthHeaders } from '../src/lib/market/siteListing';

describe('carte inspectée inconnue de l’extension', () => {
  it('lit la carte par son id avec les colonnes utiles', () => {
    expect(cardRowUrl('db989e41-8f02-47bf-8585-3ccba36e8fca')).toBe(
      `${SUPABASE_ORIGIN}/rest/v1/cards?select=id,wikipedia_title,rarity,image_url,hide_image,wikipedia_url,category,atk,def&id=eq.db989e41-8f02-47bf-8585-3ccba36e8fca`,
    );
  });

  it('reprend apikey et Authorization de la session du site', () => {
    expect(supabaseAuthHeaders({ apikey: 'k', Authorization: 'Bearer t', 'x-client-info': 'supabase-js' })).toEqual({ apikey: 'k', authorization: 'Bearer t' });
    expect(supabaseAuthHeaders(new Headers({ apikey: 'k' }))).toEqual({ apikey: 'k' });
    expect(supabaseAuthHeaders({ Authorization: 'Bearer t' })).toBeNull();
    expect(supabaseAuthHeaders(undefined)).toBeNull();
  });

  it('convertit la ligne Supabase (tableau PostgREST) en carte', () => {
    const row = [{ id: 'db98', wikipedia_title: 'Inconnue', rarity: 'UR', image_url: null, hide_image: false, wikipedia_url: null, category: 'x', atk: 1, def: 2 }];
    expect(cardFromSupabaseRow(row, NOW)).toEqual({
      card_id: 'db98', name: 'Inconnue', rarity: 'UR', image_url: null, hide_image: false,
      wikipedia_url: null, category: 'x', atk: 1, def: 2, updated_at: NOW,
    });
    expect(cardFromSupabaseRow([], NOW)).toBeNull();
    expect(cardFromSupabaseRow({ id: 'x' }, NOW)).toBeNull();
  });

  it('valide les messages entre la page et l’extension', () => {
    expect(isFetchCardRequest({ source: PAGE_MESSAGE_SOURCE, type: 'fetch-card-request', card_id: 'a' })).toBe(true);
    expect(isCardFetchedMessage({ source: PAGE_MESSAGE_SOURCE, type: 'card-fetched', card_id: 'a', row: null })).toBe(true);
    expect(isCardFetchedMessage({ source: PAGE_MESSAGE_SOURCE, type: 'card-fetched', card_id: 'a' })).toBe(false);
  });

  it('une fois enregistrée, son prix part en tête de file', async () => {
    const db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    expect(await enqueueInspectedCard(db, 'db98', NOW)).toBe(0);
    await db.cards.put(cardFromSupabaseRow({ id: 'db98', wikipedia_title: 'Inconnue', rarity: 'UR' }, NOW)!);
    expect(await enqueueInspectedCard(db, 'db98', NOW)).toBe(1);
    expect(await db.price_queue.get(['db98', 'UR'])).toMatchObject({ priority: PRIORITY.inspected });
    await db.delete();
  });
});
