import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Card, type WikiMasterDB } from '../src/lib/db';
import {
  addCardsToFamily,
  FAMILY_PRICE_PRIORITY,
  cleanFamilyName,
  createFamily,
  deleteFamily,
  getFamilyDetail,
  listFamilies,
  listMissingCards,
  removeCardFromFamily,
  renameFamily,
  setFamilyCover,
} from '../src/lib/families/families';

const NOW = Date.parse('2026-12-05T08:00:00Z');

const card = (id: string, name: string, extra: Partial<Card> = {}): Card => ({
  card_id: id,
  name,
  rarity: 'R',
  image_url: `https://img.test/${id}.jpg`,
  hide_image: false,
  wikipedia_url: null,
  category: null,
  atk: null,
  def: null,
  updated_at: 0,
  ...extra,
});

describe('familles', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    await db.cards.bulkPut([
      card('eiffel', 'Tour Eiffel'),
      card('louvre', 'Musée du Louvre'),
      card('arc', 'Arc de Triomphe', { image_url: null }),
      card('etoile', 'Étoile de Paris', { rarity: 'L' }),
    ]);
    await db.copies.bulkPut([
      { copy_id: 'c1', card_id: 'louvre', rarity: 'R', shiny: false, starred: false, added_at: 1, tags: [] },
      { copy_id: 'c2', card_id: 'louvre', rarity: 'SR', shiny: true, starred: false, added_at: 2, tags: [] },
      { copy_id: 'c3', card_id: 'arc', rarity: 'R', shiny: false, starred: false, added_at: 3, tags: [] },
    ]);
    await db.listings.put({
      listing_id: 'l1', card_id: 'etoile', copy_id: 'c9', rarity: 'L', shiny: false, starred: false, tags: [],
      price: 500, status: 'active', listed_at: 1, closed_at: null,
    });
  });

  afterEach(async () => {
    await db.delete();
  });

  it('nettoie et exige un nom', () => {
    expect(cleanFamilyName('  Monuments   de  Paris ')).toBe('Monuments de Paris');
    expect(() => cleanFamilyName('   ')).toThrow();
    expect(cleanFamilyName('x'.repeat(200))).toHaveLength(80);
  });

  it('crée une famille vide et la liste', async () => {
    const family = await createFamily(db, ' Paris ', { now: NOW, id: 'f1' });
    expect(family).toEqual({ family_id: 'f1', name: 'Paris', card_ids: [], cover_card_id: null, created_at: NOW, updated_at: NOW });
    expect(await listFamilies(db)).toEqual([
      {
        family_id: 'f1', name: 'Paris', total: 0, owned: 0, cover: null, updated_at: NOW,
        value: { total: 0, toComplete: 0, unpriced: 0, missingUnpriced: 0, pending: 0 },
      },
    ]);
  });

  it('calcule la possession depuis la collection, sans le site', async () => {
    await createFamily(db, 'Paris', { now: NOW, id: 'f1' });
    expect(await addCardsToFamily(db, 'f1', ['eiffel', 'louvre', 'arc', 'etoile', 'louvre', 'inconnue'], NOW + 1)).toBe(4);

    const detail = await getFamilyDetail(db, 'f1');
    expect(detail?.cards.map((c) => [c.card.card_id, c.status, c.copies, c.shiny])).toEqual([
      ['arc', 'owned', 1, 0],
      ['etoile', 'listed', 0, 0],
      ['louvre', 'owned', 2, 1],
      ['eiffel', 'missing', 0, 0],
    ]);
    expect(detail).toMatchObject({ owned: 2, listed: 1, missing: 1 });
    expect(detail?.family.updated_at).toBe(NOW + 1);

    // Une carte en vente compte comme possédée dans la progression.
    expect(await listFamilies(db)).toMatchObject([{ total: 4, owned: 3 }]);
    // Une carte déjà présente n'est pas ajoutée deux fois.
    expect(await addCardsToFamily(db, 'f1', ['eiffel'])).toBe(0);
    // Le nouvel exemplaire est vu sans rien recharger.
    await db.copies.put({ copy_id: 'c4', card_id: 'eiffel', rarity: 'R', shiny: false, starred: false, added_at: 4, tags: [] });
    expect((await getFamilyDetail(db, 'f1'))?.missing).toBe(0);
  });

  it('choisit l’image : carte choisie, sinon première possédée avec image', async () => {
    await createFamily(db, 'Paris', { now: NOW, id: 'f1' });
    await addCardsToFamily(db, 'f1', ['eiffel', 'louvre', 'arc']);
    // Arc de Triomphe n'a pas d'image, Tour Eiffel n'est pas possédée : Musée du Louvre.
    expect((await getFamilyDetail(db, 'f1'))?.cover?.card_id).toBe('louvre');

    await setFamilyCover(db, 'f1', 'eiffel');
    expect((await listFamilies(db))[0]?.cover?.card_id).toBe('eiffel');
    await expect(setFamilyCover(db, 'f1', 'etoile')).rejects.toThrow();

    // Retirer la carte de l'image revient au choix automatique.
    expect(await removeCardFromFamily(db, 'f1', 'eiffel')).toBe(true);
    const family = await db.families.get('f1');
    expect(family).toMatchObject({ card_ids: ['louvre', 'arc'], cover_card_id: null });
    expect(await removeCardFromFamily(db, 'f1', 'eiffel')).toBe(false);
  });

  it('liste les manquantes de toutes les familles, une fois chacune, avec leurs familles', async () => {
    await db.cards.put(card('notre', 'Notre-Dame'));
    await createFamily(db, 'Paris', { now: NOW, id: 'f1' });
    await createFamily(db, 'Monuments', { now: NOW, id: 'f2' });
    await addCardsToFamily(db, 'f1', ['eiffel', 'louvre', 'etoile', 'notre'], NOW);
    await addCardsToFamily(db, 'f2', ['eiffel', 'arc'], NOW);

    const missing = await listMissingCards(db, { enqueue: FAMILY_PRICE_PRIORITY.list, now: NOW });
    // louvre et arc possédées, etoile en vente : seules eiffel et notre manquent.
    expect(missing.map((v) => [v.card.card_id, v.status, v.families.map((f) => f.family_id)])).toEqual([
      ['notre', 'missing', ['f1']],
      ['eiffel', 'missing', ['f2', 'f1']],
    ]);
    expect(missing.every((v) => v.pending)).toBe(true);
    expect(await db.price_queue.count()).toBe(2);
  });

  it('renomme et supprime', async () => {
    await createFamily(db, 'Paris', { now: NOW, id: 'f1' });
    await renameFamily(db, 'f1', 'Monuments', NOW + 5);
    expect(await db.families.get('f1')).toMatchObject({ name: 'Monuments', updated_at: NOW + 5 });
    await expect(renameFamily(db, 'f1', ' ')).rejects.toThrow();
    await deleteFamily(db, 'f1');
    expect(await getFamilyDetail(db, 'f1')).toBeNull();
    await expect(addCardsToFamily(db, 'f1', ['eiffel'])).rejects.toThrow('n’existe plus');
  });

  it('trouve les familles d’une carte par l’index multi-valeurs', async () => {
    await createFamily(db, 'Paris', { id: 'f1' });
    await createFamily(db, 'Musées', { id: 'f2' });
    await addCardsToFamily(db, 'f1', ['louvre', 'eiffel']);
    await addCardsToFamily(db, 'f2', ['louvre']);
    expect((await db.families.where('card_ids').equals('louvre').primaryKeys()).sort()).toEqual(['f1', 'f2']);
  });

  it('calcule valeur totale et coût pour compléter, et met en file les prix manquants', async () => {
    await createFamily(db, 'Paris', { now: NOW, id: 'f1' });
    await addCardsToFamily(db, 'f1', ['eiffel', 'louvre', 'arc', 'etoile']);
    const week = '2026-11-23';
    await db.prices.bulkPut([
      // Manquante : compte dans les deux sommes.
      { card_id: 'eiffel', rarity: 'R', count: 3, avg: 100, min: 90, max: 120, stats_date: week, loaded_at: NOW },
      // Possédée : seulement dans la valeur totale (une fois, malgré 2 exemplaires).
      { card_id: 'louvre', rarity: 'R', count: 1, avg: 40, min: 40, max: 40, stats_date: week, loaded_at: NOW },
      // Possédée mais invendue : aucune somme.
      { card_id: 'arc', rarity: 'R', count: 0, avg: null, min: null, max: null, stats_date: null, loaded_at: NOW },
    ]);
    // L'étoile (en vente, rareté L) n'a pas de prix : elle passe en file à l'inspection.
    const detail = await getFamilyDetail(db, 'f1', { enqueue: FAMILY_PRICE_PRIORITY.detail, now: NOW });
    expect(detail?.value).toEqual({ total: 140, toComplete: 100, unpriced: 2, missingUnpriced: 0, pending: 1 });
    expect(await db.price_queue.get(['etoile', 'L'])).toMatchObject({ priority: FAMILY_PRICE_PRIORITY.detail });
    const eiffel = detail?.cards.find((c) => c.card.card_id === 'eiffel');
    expect(eiffel).toMatchObject({ status: 'missing', pending: false, price: { avg: 100 } });
    expect(detail?.cards.find((c) => c.card.card_id === 'etoile')).toMatchObject({ price: null, pending: true });

    // Sans enqueue, rien n'est ajouté à la file ; la liste donne les mêmes chiffres.
    await db.price_queue.clear();
    const [summary] = await listFamilies(db, { now: NOW });
    expect(summary?.value).toEqual({ total: 140, toComplete: 100, unpriced: 2, missingUnpriced: 0, pending: 0 });
    expect(await db.price_queue.count()).toBe(0);
    await listFamilies(db, { enqueue: FAMILY_PRICE_PRIORITY.list, now: NOW });
    expect(await db.price_queue.get(['etoile', 'L'])).toMatchObject({ priority: FAMILY_PRICE_PRIORITY.list });
  });
});
