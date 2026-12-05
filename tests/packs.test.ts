import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPackOpening, isPackOpening, parsePackOpening } from '../src/lib/collection/packs';
import { createDb, type WikiMasterDB } from '../src/lib/db';
import pack from './fixtures/packs-open.json';

const NOW = Date.parse('2026-12-04T21:00:00Z');
const ORIGIN = 'https://www.wiki-masters.com';

describe('réponse de /api/packs/open (trame de Damien)', () => {
  it('repère l’appel', () => {
    expect(isPackOpening('/api/packs/open', ORIGIN)).toBe(true);
    expect(isPackOpening(`${ORIGIN}/api/packs/open/`, ORIGIN)).toBe(true);
    expect(isPackOpening('/api/packs', ORIGIN)).toBe(false);
  });

  it('donne les 5 cartes et leurs nouveaux exemplaires', () => {
    const { cards, copies } = parsePackOpening(pack, NOW);
    expect(cards).toHaveLength(5);
    expect(cards[2]).toEqual({
      card_id: '0c790f0a-233b-4286-83b6-a5b7a6975e39',
      name: '(54827) Kurpfalz',
      rarity: 'C',
      image_url: null,
      hide_image: false,
      wikipedia_url: 'https://fr.wikipedia.org/wiki/(54827)_Kurpfalz',
      category: 'astéroïde',
      atk: 1780,
      def: 4495,
      updated_at: NOW,
    });
    expect(copies).toHaveLength(5);
    expect(copies[0]).toEqual({
      copy_id: '89cb9394-270f-416b-ac2e-2c88c611d9a4',
      card_id: 'c5388055-d95a-4e2a-991d-4ff8830901fe',
      rarity: 'C',
      shiny: false,
      starred: false,
      added_at: NOW,
      tags: [],
    });
  });

  it('prend brillante, favori et étiquettes dans owned_copies, y compris un ancien exemplaire', () => {
    const json = {
      cards: [{ id: 'card-1', wikipedia_title: 'Un', rarity: 'SR', user_card_id: 'new' }],
      owned_copies: [
        { id: 'new', card_id: 'card-1', starred: false, is_shiny: true, user_card_tags: [{ tag: { id: 't1', name: 'Rares', color: '#fff' } }] },
        { id: 'old', card_id: 'card-1', starred: true, is_shiny: false, user_card_tags: [{ tag_id: 't2' }] },
        { id: 'other', card_id: 'card-inconnue', starred: false, is_shiny: false },
      ],
    };
    const { copies, tags } = parsePackOpening(json, NOW);
    expect(copies.map((c) => [c.copy_id, c.rarity, c.shiny, c.starred, c.tags])).toEqual([
      ['new', 'SR', true, false, ['t1']],
      ['old', 'SR', false, true, ['t2']],
    ]);
    expect(tags).toEqual([{ tag_id: 't1', name: 'Rares', color: '#fff', updated_at: NOW }]);
  });
});

describe('ajout d’un paquet à la collection', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
  });

  afterEach(async () => {
    await db.delete();
  });

  it('ajoute cartes et exemplaires, met les prix en file, sans doublon si la réponse revient', async () => {
    expect(await applyPackOpening(db, pack, NOW)).toEqual({ added: 5, updated: 0, pricesQueued: 5, pulled: 5 });
    expect(await db.cards.count()).toBe(5);
    expect(await db.copies.count()).toBe(5);
    expect(await db.price_queue.count()).toBe(5);

    expect(await applyPackOpening(db, pack, NOW + 60_000)).toEqual({ added: 0, updated: 5, pricesQueued: 0, pulled: 0 });
    expect(await db.copies.count()).toBe(5);
    // La date d'ajout d'un exemplaire connu ne bouge pas.
    expect((await db.copies.get('89cb9394-270f-416b-ac2e-2c88c611d9a4'))?.added_at).toBe(NOW);
  });

  it('rejette une réponse sans cards', async () => {
    await expect(applyPackOpening(db, { error: 'x' }, NOW)).rejects.toThrow();
  });
});
