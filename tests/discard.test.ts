import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type WikiMasterDB } from '../src/lib/db';
import { forgetCopies } from '../src/lib/market/sale';
import { isCardsDiscardedMessage, isDiscardRequest, PAGE_MESSAGE_SOURCE, parseDiscard } from '../src/lib/market/siteListing';

const ORIGIN = 'https://www.wiki-masters.com';
const ONE = `${ORIGIN}/api/user-cards/2a011672-aaa8-4fa7-a4de-abba66fb46fa/discard`;
const BULK = `${ORIGIN}/api/user-cards/bulk-discard`;
const BULK_BODY = '{"card_ids":["d9952756-7593-41c5-9001-2ed87d38090c","fa09275c-bd8e-4deb-8fd0-3bdea908e7b6"]}';

describe('défausse sur le site (trames de Damien)', () => {
  it('repère les deux appels', () => {
    expect(isDiscardRequest('POST', ONE, ORIGIN)).toBe(true);
    expect(isDiscardRequest('POST', BULK, ORIGIN)).toBe(true);
    expect(isDiscardRequest('GET', ONE, ORIGIN)).toBe(false);
    expect(isDiscardRequest('POST', `${ORIGIN}/api/user-cards/abc`, ORIGIN)).toBe(false);
  });

  it('défausse d’une carte : l’id de l’exemplaire est dans l’URL', () => {
    expect(parseDiscard(ONE, ORIGIN, undefined, null)).toEqual(['2a011672-aaa8-4fa7-a4de-abba66fb46fa']);
  });

  it('défausse multiple : les ids du corps', () => {
    expect(parseDiscard(BULK, ORIGIN, BULK_BODY, { discarded_count: 2, failed: [] })).toEqual([
      'd9952756-7593-41c5-9001-2ed87d38090c',
      'fa09275c-bd8e-4deb-8fd0-3bdea908e7b6',
    ]);
    // Réponse sans détail : on se fie au corps.
    expect(parseDiscard(BULK, ORIGIN, BULK_BODY, null)).toHaveLength(2);
  });

  it('défausse partielle : retire seulement ce qui est parti, ou rien si on ne sait pas', () => {
    const failed = { discarded_count: 1, failed: [{ card_id: 'fa09275c-bd8e-4deb-8fd0-3bdea908e7b6', error: 'favori' }] };
    expect(parseDiscard(BULK, ORIGIN, BULK_BODY, failed)).toEqual(['d9952756-7593-41c5-9001-2ed87d38090c']);
    expect(parseDiscard(BULK, ORIGIN, BULK_BODY, { discarded_count: 1, failed: [{ error: 'x' }] })).toEqual([]);
    expect(parseDiscard(BULK, ORIGIN, BULK_BODY, { discarded_count: 1 })).toEqual([]);
  });

  it('valide le message de la page', () => {
    expect(isCardsDiscardedMessage({ source: PAGE_MESSAGE_SOURCE, type: 'cards-discarded', copy_ids: ['a'] })).toBe(true);
    expect(isCardsDiscardedMessage({ source: PAGE_MESSAGE_SOURCE, type: 'cards-discarded', copy_ids: [1] })).toBe(false);
  });
});

describe('retrait des exemplaires défaussés', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    const copy = { card_id: 'a', rarity: 'C' as const, shiny: false, starred: false, added_at: 0, tags: [] };
    await db.copies.bulkPut([{ ...copy, copy_id: 'c1' }, { ...copy, copy_id: 'c2' }, { ...copy, copy_id: 'c3' }]);
  });

  afterEach(async () => {
    await db.delete();
  });

  it('retire les exemplaires connus, sans erreur sur les inconnus ni en double', async () => {
    expect(await forgetCopies(db, ['c1', 'c2', 'inconnu'])).toBe(2);
    expect(await forgetCopies(db, ['c1', 'c2'])).toBe(0);
    expect((await db.copies.toArray()).map((c) => c.copy_id)).toEqual(['c3']);
  });
});
