import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Card, type WikiMasterDB } from '../src/lib/db';
import {
  addCardsToFamily,
  cleanFamilyName,
  createFamily,
  deleteFamily,
  getFamilyDetail,
  listFamilies,
  removeCardFromFamily,
  renameFamily,
  searchKnownCards,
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
    expect(await listFamilies(db)).toEqual([{ family_id: 'f1', name: 'Paris', total: 0, owned: 0, cover: null, updated_at: NOW }]);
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

  it('cherche dans les cartes connues, sans accents, préfixes et possédées d’abord', async () => {
    await createFamily(db, 'Paris', { id: 'f1' });
    await addCardsToFamily(db, 'f1', ['eiffel']);
    expect(await searchKnownCards(db, 'e')).toEqual([]);
    const results = await searchKnownCards(db, 'TRI', { familyId: 'f1' });
    expect(results.map((r) => r.card.card_id)).toEqual(['arc']);
    const etoile = await searchKnownCards(db, 'et', { familyId: 'f1' });
    expect(etoile.map((r) => [r.card.card_id, r.in_family])).toEqual([['etoile', false]]);
    const tour = await searchKnownCards(db, 'eiffel', { familyId: 'f1' });
    expect(tour).toEqual([{ card: expect.objectContaining({ card_id: 'eiffel' }), copies: 0, in_family: true }]);
    const de = await searchKnownCards(db, 'de');
    // Aucune ne commence par « de » : la carte possédée d'abord.
    expect(de.map((r) => r.card.card_id)).toEqual(['arc', 'etoile']);
  });
});
