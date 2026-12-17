import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, type Card, type Family, type WikiMasterDB } from '../src/lib/db';
import {
  addCardsToFamily,
  createFamily,
  removeCardFromFamily,
  renameFamily,
  setFamilyCover,
} from '../src/lib/families/families';
import {
  applyImport,
  chunk,
  exportFamilies,
  exportFromDb,
  familyFileName,
  familyFileText,
  loadMissingCards,
  parseFamilyEntries,
  parseFamilyFile,
  previewImport,
  saveCardRows,
  unknownFamilyCards,
} from '../src/lib/families/transfer';
import { CARD_ROWS_BATCH, cardRowsUrl, isCardsFetchedMessage, isFetchCardsRequest, PAGE_MESSAGE_SOURCE } from '../src/lib/market/siteListing';

const NOW = Date.parse('2026-12-08T10:00:00Z');
const FILE_DATE = '2026-11-30T12:34:56.000Z';

const card = (id: string, name: string): Card => ({
  card_id: id,
  name,
  rarity: 'R',
  image_url: null,
  hide_image: false,
  wikipedia_url: null,
  category: null,
  atk: null,
  def: null,
  updated_at: 0,
});

const family = (id: string, name: string, card_ids: string[], extra: Partial<Family> = {}): Family => ({
  family_id: id,
  name,
  card_ids,
  cover_card_id: null,
  created_at: 1,
  updated_at: Date.parse('2026-12-01T00:00:00Z'),
  ...extra,
});

describe('export des familles', () => {
  const families = [
    family('f2', 'Paris', ['eiffel', 'louvre'], { cover_card_id: 'louvre' }),
    family('f1', 'Animaux', ['chat']),
    family('f3', 'Vide', []),
  ];

  it('écrit le format du fichier, trié par nom', () => {
    expect(exportFamilies(families)).toEqual([
      { id: 'f1', name: 'Animaux', cards: ['chat'], picture: null, updated_at: '2026-12-01T00:00:00.000Z' },
      { id: 'f2', name: 'Paris', cards: ['eiffel', 'louvre'], picture: 'louvre', updated_at: '2026-12-01T00:00:00.000Z' },
      { id: 'f3', name: 'Vide', cards: [], picture: null, updated_at: '2026-12-01T00:00:00.000Z' },
    ]);
  });

  it('ne garde que les familles choisies', () => {
    expect(exportFamilies(families, ['f2', 'absente']).map((e) => e.id)).toEqual(['f2']);
    expect(exportFamilies(families, new Set<string>())).toEqual([]);
  });

  it('produit un JSON indenté relisible et un nom de fichier daté', () => {
    const text = familyFileText(exportFamilies(families));
    expect(text).toContain('\n  {\n    "id": "f1"');
    expect(parseFamilyFile(text).map((e) => e.id)).toEqual(['f1', 'f2', 'f3']);
    expect(familyFileName(new Date(2026, 0, 5, 23, 0))).toBe('wikimasters-familles-2026-01-05.json');
  });
});

describe('lecture du fichier', () => {
  it('lit un fichier complet', () => {
    expect(parseFamilyFile(JSON.stringify([{ id: 'f1', name: ' Paris  ', cards: ['a', 'b', 'a'], picture: 'b', updated_at: FILE_DATE }]))).toEqual([
      { id: 'f1', name: 'Paris', card_ids: ['a', 'b'], cover_card_id: 'b', updated_at: Date.parse(FILE_DATE) },
    ]);
  });

  it('accepte un fichier sans id, sans nom, sans image ni date (et un BOM)', () => {
    const entries = parseFamilyFile(`﻿${JSON.stringify([{ name: 'A', cards: [] }, { cards: ['x'], name: '   ' }, { cards: ['y'] }])}`);
    expect(entries).toEqual([
      { id: null, name: 'A', card_ids: [], cover_card_id: null, updated_at: null },
      { id: null, name: 'Famille importée 2', card_ids: ['x'], cover_card_id: null, updated_at: null },
      { id: null, name: 'Famille importée 3', card_ids: ['y'], cover_card_id: null, updated_at: null },
    ]);
  });

  it('ignore une image hors de la famille et une date illisible ; un id répété ne sert qu’une fois', () => {
    const entries = parseFamilyEntries([
      { id: 'f1', cards: ['a'], picture: 'z', updated_at: 'pas une date' },
      { id: 'f1', name: 'Copie', cards: ['b'], picture: null },
    ]);
    expect(entries[0]).toMatchObject({ id: 'f1', cover_card_id: null, updated_at: null });
    expect(entries[1]).toMatchObject({ id: null, name: 'Copie' });
  });

  it('refuse un fichier invalide, avec un message clair', () => {
    expect(() => parseFamilyFile('pas du json')).toThrow('ce n’est pas du JSON');
    expect(() => parseFamilyFile('{"cards": []}')).toThrow('tableau de familles');
    expect(() => parseFamilyFile('[]')).toThrow('aucune famille');
    expect(() => parseFamilyEntries([{ cards: ['a'] }, { name: 'Sans cartes' }])).toThrow(/famille n° 2, « cards » doit être un tableau/);
    expect(() => parseFamilyEntries([{ cards: ['a', 3] }])).toThrow(/famille n° 1, « cards » contient une valeur invalide \(position 2\)/);
    expect(() => parseFamilyEntries([{ cards: [''] }])).toThrow(/famille n° 1/);
    expect(() => parseFamilyEntries(['texte'])).toThrow(/famille n° 1, ce n’est pas un objet/);
    expect(() => parseFamilyEntries([{ cards: [], name: 12 }])).toThrow(/champ « name » invalide/);
    expect(() => parseFamilyEntries([{ cards: [] }, null])).toThrow('Rien n’a été importé');
  });
});

describe('import en base', () => {
  let db: WikiMasterDB;
  let ids: number;
  const newId = () => `new-${++ids}`;

  beforeEach(async () => {
    ids = 0;
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    await db.cards.bulkPut([card('a', 'Alpha'), card('b', 'Bêta')]);
    await db.families.bulkPut([family('f1', 'Paris', ['a'], { created_at: 7 })]);
  });

  afterEach(async () => {
    await db.delete();
  });

  const file = (entries: unknown[]) => parseFamilyEntries(entries);

  it('prévoit les conflits et compte les cartes inconnues', async () => {
    const preview = await previewImport(
      db,
      file([
        { id: 'f1', name: 'Paris 2', cards: ['a', 'b', 'c'], updated_at: FILE_DATE },
        { id: 'f9', cards: ['c', 'd'] },
        { cards: [] },
      ]),
    );
    expect(preview.missing_cards).toBe(2);
    expect(preview.items).toEqual([
      {
        index: 0,
        name: 'Paris 2',
        cards: 3,
        updated_at: Date.parse(FILE_DATE),
        existing: { family_id: 'f1', name: 'Paris', cards: 1, updated_at: Date.parse('2026-12-01T00:00:00Z') },
      },
      { index: 1, name: 'Famille importée 2', cards: 2, updated_at: null, existing: null },
      { index: 2, name: 'Famille importée 3', cards: 0, updated_at: null, existing: null },
    ]);
    expect(await db.families.count()).toBe(1);
  });

  it('crée les familles nouvelles, avec l’id du fichier s’il est libre', async () => {
    const result = await applyImport(db, file([{ id: 'f9', name: 'Neuve', cards: ['b', 'c'], picture: 'b', updated_at: FILE_DATE }, { cards: ['a'] }]), {}, { now: NOW, newId });
    expect(result).toEqual({ created: 2, overwritten: 0, duplicated: 0, family_ids: ['f9', 'new-1'], missing_card_ids: ['c'], tags_skipped: [] });
    expect(await db.families.get('f9')).toEqual({
      family_id: 'f9',
      name: 'Neuve',
      card_ids: ['b', 'c'],
      cover_card_id: 'b',
      created_at: NOW,
      updated_at: Date.parse(FILE_DATE),
    });
    expect(await db.families.get('new-1')).toMatchObject({ name: 'Famille importée 2', created_at: NOW, updated_at: NOW });
  });

  it('écrase une famille existante : nom, cartes, image et date du fichier, création gardée', async () => {
    const result = await applyImport(db, file([{ id: 'f1', name: 'Paris (fichier)', cards: ['b'], picture: 'b', updated_at: FILE_DATE }]), { 0: 'overwrite' }, { now: NOW, newId });
    expect(result).toMatchObject({ created: 0, overwritten: 1, duplicated: 0, family_ids: ['f1'] });
    expect(await db.families.toArray()).toEqual([
      { family_id: 'f1', name: 'Paris (fichier)', card_ids: ['b'], cover_card_id: 'b', created_at: 7, updated_at: Date.parse(FILE_DATE) },
    ]);
  });

  it('duplique une famille existante (par défaut aussi) sans toucher à l’originale', async () => {
    const entries = file([{ id: 'f1', name: 'Paris', cards: ['b'] }, { id: 'f1', cards: ['a'] }]);
    const result = await applyImport(db, entries, { 0: 'duplicate' }, { now: NOW, newId });
    // La seconde entrée a perdu son id (répété) : nouvelle famille.
    expect(result).toMatchObject({ created: 1, overwritten: 0, duplicated: 1, family_ids: ['new-1', 'new-2'] });
    expect(await db.families.get('f1')).toEqual(family('f1', 'Paris', ['a'], { created_at: 7 }));
    expect(await db.families.get('new-1')).toMatchObject({ name: 'Paris (importée)', card_ids: ['b'], created_at: NOW, updated_at: NOW });

    const again = await applyImport(db, file([{ id: 'f1', name: 'Autre nom', cards: [] }]), {}, { now: NOW, newId });
    expect(again).toMatchObject({ duplicated: 1, family_ids: ['new-3'] });
    expect(await db.families.get('new-3')).toMatchObject({ name: 'Autre nom' });
  });

  it('exporte depuis la base puis réimporte à l’identique', async () => {
    const entries = await exportFromDb(db, ['f1', 'absente']);
    expect(entries).toEqual([{ id: 'f1', name: 'Paris', cards: ['a'], picture: null, updated_at: '2026-12-01T00:00:00.000Z' }]);
    await applyImport(db, parseFamilyFile(familyFileText(entries)), { 0: 'overwrite' }, { now: NOW });
    expect(await db.families.get('f1')).toEqual(family('f1', 'Paris', ['a'], { created_at: 7 }));
  });

  it('enregistre les lignes Supabase lues et liste les cartes inconnues des familles', async () => {
    await db.families.put(family('f2', 'Autres', ['c', 'd', 'a']));
    expect(await unknownFamilyCards(db)).toEqual(['c', 'd']);
    const saved = await saveCardRows(db, [{ id: 'c', wikipedia_title: 'Gamma', rarity: 'SR', image_url: 'https://img/c.jpg' }, { id: 'x' }], NOW);
    expect(saved).toEqual(['c']);
    expect(await db.cards.get('c')).toMatchObject({ name: 'Gamma', rarity: 'SR', updated_at: NOW });
    expect(await unknownFamilyCards(db)).toEqual(['d']);
  });

  it('met à jour updated_at à chaque modification d’une famille', async () => {
    await createFamily(db, 'Test', { id: 't', now: NOW });
    await renameFamily(db, 't', 'Test 2', NOW + 1);
    expect((await db.families.get('t'))?.updated_at).toBe(NOW + 1);
    await addCardsToFamily(db, 't', ['a', 'b'], NOW + 2);
    expect((await db.families.get('t'))?.updated_at).toBe(NOW + 2);
    await setFamilyCover(db, 't', 'b', NOW + 3);
    expect((await db.families.get('t'))?.updated_at).toBe(NOW + 3);
    await removeCardFromFamily(db, 't', 'a', NOW + 4);
    expect(await db.families.get('t')).toMatchObject({ card_ids: ['b'], cover_card_id: 'b', created_at: NOW, updated_at: NOW + 4 });
  });
});

describe('lecture groupée des cartes sur Supabase', () => {
  it('construit l’URL in.(…) avec les colonnes de cardRowUrl', () => {
    expect(cardRowsUrl(['db989e41-8f02-47bf-8585-3ccba36e8fca', 'b2'])).toBe(
      'https://cyrxjeppjqsxxjayfrur.supabase.co/rest/v1/cards?select=id,wikipedia_title,rarity,image_url,hide_image,wikipedia_url,category,atk,def&id=in.(db989e41-8f02-47bf-8585-3ccba36e8fca,b2)',
    );
    // Valeur avec séparateur : entre guillemets, puis encodée.
    expect(cardRowsUrl(['a,b'])).toContain(`id=in.(${encodeURIComponent('"a,b"')})`);
  });

  it('découpe en lots de 50', () => {
    const ids = Array.from({ length: 120 }, (_, i) => `c${i}`);
    expect(CARD_ROWS_BATCH).toBe(50);
    expect(chunk(ids, CARD_ROWS_BATCH).map((b) => b.length)).toEqual([50, 50, 20]);
    expect(chunk([], 50)).toEqual([]);
  });

  it('reconnaît les messages page ↔ extension', () => {
    expect(isFetchCardsRequest({ source: PAGE_MESSAGE_SOURCE, type: 'fetch-cards-request', request_id: 'r', card_ids: ['a'] })).toBe(true);
    expect(isFetchCardsRequest({ source: PAGE_MESSAGE_SOURCE, type: 'fetch-cards-request', request_id: 'r', card_ids: [] })).toBe(false);
    expect(isCardsFetchedMessage({ source: PAGE_MESSAGE_SOURCE, type: 'cards-fetched', request_id: 'r', rows: [], error: null })).toBe(true);
  });

  it('lit les lots un par un avec 1 à 2 s d’écart, et sépare chargées et introuvables', async () => {
    const ids = Array.from({ length: 5 }, (_, i) => `c${i}`);
    const fetched: string[][] = [];
    const sleep = vi.fn(async () => {});
    const load = await loadMissingCards([...ids, 'c0'], {
      batchSize: 2,
      noSessionError: 'no-session',
      sleep,
      random: () => 0.5,
      fetchBatch: async (batch) => {
        fetched.push(batch);
        return batch.filter((id) => id !== 'c3').map((id) => ({ id }));
      },
      save: async (rows) => rows.map((r) => (r as { id: string }).id),
    });
    expect(fetched).toEqual([['c0', 'c1'], ['c2', 'c3'], ['c4']]);
    expect(sleep.mock.calls).toEqual([[1500], [1500]]);
    expect(load).toEqual({ loaded: ['c0', 'c1', 'c2', 'c4'], notFound: ['c3'], notLoaded: [], noSession: false, error: null });
  });

  it('s’arrête sans session du site : les cartes restantes ne sont pas chargées', async () => {
    const load = await loadMissingCards(['a', 'b', 'c'], {
      batchSize: 2,
      noSessionError: 'no-session',
      sleep: async () => {},
      fetchBatch: async () => {
        throw new Error('no-session');
      },
      save: async () => [],
    });
    expect(load).toEqual({ loaded: [], notFound: [], notLoaded: ['a', 'b', 'c'], noSession: true, error: null });
  });

  it('garde le message d’une autre erreur', async () => {
    let call = 0;
    const load = await loadMissingCards(['a', 'b', 'c'], {
      batchSize: 2,
      noSessionError: 'no-session',
      sleep: async () => {},
      fetchBatch: async (batch) => {
        if (++call === 2) throw new Error('Supabase : HTTP 401');
        return batch.map((id) => ({ id }));
      },
      save: async (rows) => rows.map((r) => (r as { id: string }).id),
    });
    expect(load).toEqual({ loaded: ['a', 'b'], notFound: [], notLoaded: ['c'], noSession: false, error: 'Supabase : HTTP 401' });
  });
});
