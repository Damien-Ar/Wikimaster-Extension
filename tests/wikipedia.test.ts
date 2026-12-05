import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { knownWikipediaUrls, wikipediaUrlFor } from '../src/lib/cards/wikipedia';
import { createDb, type WikiMasterDB } from '../src/lib/db';

describe('lien Wikipédia', () => {
  it('construit le lien depuis le titre, comme le legacy', () => {
    expect(wikipediaUrlFor('  Tour  Eiffel ')).toBe('https://fr.wikipedia.org/wiki/Tour_Eiffel');
    expect(wikipediaUrlFor('(54827) Kurpfalz')).toBe('https://fr.wikipedia.org/wiki/(54827)_Kurpfalz');
    expect(wikipediaUrlFor('Bâtiment de la Mala škola')).toBe(
      'https://fr.wikipedia.org/wiki/B%C3%A2timent_de_la_Mala_%C5%A1kola',
    );
    expect(wikipediaUrlFor('   ')).toBeNull();
  });

  it('préfère le lien fourni par le site', () => {
    expect(wikipediaUrlFor('Bodom', 'https://fr.wikipedia.org/wiki/Bodom_(lac)')).toBe('https://fr.wikipedia.org/wiki/Bodom_(lac)');
  });
});

describe('liens connus de la base', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    const card = { rarity: 'C' as const, image_url: null, hide_image: false, category: null, atk: null, def: null, updated_at: 0 };
    await db.cards.bulkPut([
      { ...card, card_id: 'a', name: 'Bodom', wikipedia_url: 'https://fr.wikipedia.org/wiki/Bodom' },
      { ...card, card_id: 'b', name: 'Sans lien', wikipedia_url: null },
    ]);
  });

  afterEach(async () => {
    await db.delete();
  });

  it('renvoie les liens par titre normalisé', async () => {
    expect(await knownWikipediaUrls(db, [' Bodom ', 'Sans lien', 'Inconnue'])).toEqual({ Bodom: 'https://fr.wikipedia.org/wiki/Bodom' });
  });
});
