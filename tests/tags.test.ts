import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyTagChanges } from '../src/lib/collection/tags';
import { createDb, type WikiMasterDB } from '../src/lib/db';
import { isTagRequest, isTagsChangedMessage, PAGE_MESSAGE_SOURCE, parseTagChanges, SUPABASE_ORIGIN } from '../src/lib/market/siteListing';

const LINKS = `${SUPABASE_ORIGIN}/rest/v1/user_card_tags`;
const TAGS = `${SUPABASE_ORIGIN}/rest/v1/tags`;
const NOW = Date.parse('2026-12-04T21:10:00Z');

describe('appels Supabase sur les étiquettes', () => {
  it('ne retient que les écritures sur user_card_tags et tags', () => {
    expect(isTagRequest('POST', LINKS)).toBe(true);
    expect(isTagRequest('DELETE', `${LINKS}?user_card_id=eq.c1&tag_id=eq.t1`)).toBe(true);
    expect(isTagRequest('GET', `${LINKS}?select=*`)).toBe(false);
    expect(isTagRequest('POST', `${SUPABASE_ORIGIN}/rest/v1/cards`)).toBe(false);
    expect(isTagRequest('POST', 'https://ailleurs.supabase.co/rest/v1/user_card_tags')).toBe(false);
  });

  it('lit un ajout (trame de Damien), en texte ou en tableau', () => {
    const body = '{"user_card_id":"1ad20e5e-447c-4517-9903-4262ba07f71c","tag_id":"ee4358cb-92d8-4c27-92ab-ad27a8c2bf86"}';
    expect(parseTagChanges('POST', LINKS, body, null)?.add).toEqual([
      { user_card_id: '1ad20e5e-447c-4517-9903-4262ba07f71c', tag_id: 'ee4358cb-92d8-4c27-92ab-ad27a8c2bf86' },
    ]);
    expect(parseTagChanges('POST', LINKS, [{ user_card_id: 'a', tag_id: 't' }, { user_card_id: 'b', tag_id: 't' }], null)?.add).toHaveLength(2);
    expect(parseTagChanges('POST', LINKS, '{"autre":1}', null)).toBeNull();
  });

  it('lit le retrait réel (trame de Damien)', () => {
    const url = `${LINKS}?user_card_id=eq.0aafb7a6-d770-4ef7-88fd-9b29f98d8c7b&tag_id=eq.3f8b8f2f-9b17-48b5-8deb-037f6dfea6cd`;
    expect(isTagRequest('DELETE', url)).toBe(true);
    expect(parseTagChanges('DELETE', url, undefined, null)).toEqual({
      add: [],
      remove: [{ user_card_id: '0aafb7a6-d770-4ef7-88fd-9b29f98d8c7b', tag_id: '3f8b8f2f-9b17-48b5-8deb-037f6dfea6cd' }],
      upsertTags: [],
      deleteTagIds: [],
    });
  });

  it('accepte les paramètres de requête du POST (trame de Damien) et plusieurs lignes', () => {
    const url = `${LINKS}?on_conflict=user_card_id%2Ctag_id&columns=%22user_card_id%22%2C%22tag_id%22`;
    expect(isTagRequest('POST', url)).toBe(true);
    const body = JSON.stringify([
      { user_card_id: 'c1', tag_id: 't1' },
      { user_card_id: 'c2', tag_id: 't1' },
    ]);
    expect(parseTagChanges('POST', url, body, null)?.add).toEqual([
      { user_card_id: 'c1', tag_id: 't1' },
      { user_card_id: 'c2', tag_id: 't1' },
    ]);
  });

  it('lit les retraits avec filtres in.(…)', () => {
    expect(parseTagChanges('DELETE', `${LINKS}?user_card_id=in.(c1,"c2")&tag_id=eq.t1`, null, null)?.remove).toEqual([
      { user_card_id: 'c1', tag_id: 't1' },
      { user_card_id: 'c2', tag_id: 't1' },
    ]);
    expect(parseTagChanges('DELETE', `${LINKS}?user_card_id=eq.c1&tag_id=in.(t1,t2)`, null, null)?.remove).toEqual([
      { user_card_id: 'c1', tag_id: 't1' },
      { user_card_id: 'c1', tag_id: 't2' },
    ]);
    expect(parseTagChanges('DELETE', `${TAGS}?id=in.(t1,t2)`, null, null)?.deleteTagIds).toEqual(['t1', 't2']);
    // Filtre non reconnu (ex. neq.) : rien n'est retiré.
    expect(parseTagChanges('DELETE', `${LINKS}?user_card_id=eq.c1&tag_id=neq.t1`, null, null)).toBeNull();
    // Sans filtre sur l'exemplaire : rien.
    expect(parseTagChanges('DELETE', `${LINKS}?tag_id=eq.t1`, null, null)).toBeNull();
  });

  it('lit un retrait par filtres PostgREST', () => {
    expect(parseTagChanges('DELETE', `${LINKS}?user_card_id=eq.c1&tag_id=eq.t1`, null, null)?.remove).toEqual([
      { user_card_id: 'c1', tag_id: 't1' },
    ]);
    expect(parseTagChanges('DELETE', `${LINKS}?user_card_id=eq.c1`, null, null)?.remove).toEqual([{ user_card_id: 'c1', tag_id: null }]);
  });

  it('lit une étiquette créée (réponse renvoyée) ou supprimée', () => {
    const created = [{ id: 't9', name: ' Monuments ', color: '#a78bfa', user_id: 'u' }];
    expect(parseTagChanges('POST', TAGS, '{"name":"Monuments"}', created)?.upsertTags).toEqual([
      { id: 't9', name: 'Monuments', color: '#a78bfa' },
    ]);
    // Sans « return=representation », rien à apprendre.
    expect(parseTagChanges('POST', TAGS, '{"name":"Monuments"}', null)).toBeNull();
    expect(parseTagChanges('DELETE', `${TAGS}?id=eq.t9`, null, null)?.deleteTagIds).toEqual(['t9']);
  });

  it('valide le message de la page', () => {
    const changes = { add: [], remove: [], upsertTags: [], deleteTagIds: ['t'] };
    expect(isTagsChangedMessage({ source: PAGE_MESSAGE_SOURCE, type: 'tags-changed', changes })).toBe(true);
    expect(isTagsChangedMessage({ source: PAGE_MESSAGE_SOURCE, type: 'tags-changed', changes: {} })).toBe(false);
  });
});

describe('report des étiquettes dans la base', () => {
  let db: WikiMasterDB;
  const none = { add: [], remove: [], upsertTags: [], deleteTagIds: [] };

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    await db.tags.bulkPut([
      { tag_id: 't1', name: 'Un', color: null, updated_at: 0 },
      { tag_id: 't2', name: 'Deux', color: null, updated_at: 0 },
    ]);
    await db.copies.bulkPut([
      { copy_id: 'c1', card_id: 'a', rarity: 'C', shiny: false, starred: false, added_at: 0, tags: ['t1'] },
      { copy_id: 'c2', card_id: 'b', rarity: 'C', shiny: false, starred: false, added_at: 0, tags: ['t1', 't2'] },
    ]);
  });

  afterEach(async () => {
    await db.delete();
  });

  it('ajoute une étiquette, même inconnue de tags, sans doublon', async () => {
    const add = { ...none, add: [{ user_card_id: 'c1', tag_id: 'inconnue' }, { user_card_id: 'c1', tag_id: 't1' }] };
    expect((await applyTagChanges(db, add, NOW)).copiesUpdated).toBe(1);
    expect((await db.copies.get('c1'))?.tags).toEqual(['t1', 'inconnue']);
    expect((await applyTagChanges(db, add, NOW)).copiesUpdated).toBe(0);
    expect(await db.copies.where('tags').equals('inconnue').count()).toBe(1);
  });

  it('retire une étiquette ou toutes, et ignore un exemplaire inconnu', async () => {
    await applyTagChanges(db, { ...none, remove: [{ user_card_id: 'c2', tag_id: 't1' }, { user_card_id: 'x', tag_id: 't1' }] }, NOW);
    expect((await db.copies.get('c2'))?.tags).toEqual(['t2']);
    await applyTagChanges(db, { ...none, remove: [{ user_card_id: 'c2', tag_id: null }] }, NOW);
    expect((await db.copies.get('c2'))?.tags).toEqual([]);
  });

  it('crée ou renomme une étiquette, et en supprime une partout', async () => {
    await applyTagChanges(db, { ...none, upsertTags: [{ id: 't2', name: 'Deux bis', color: '#fff' }] }, NOW);
    expect(await db.tags.get('t2')).toEqual({ tag_id: 't2', name: 'Deux bis', color: '#fff', updated_at: NOW });

    const result = await applyTagChanges(db, { ...none, deleteTagIds: ['t1'] }, NOW);
    expect(result).toMatchObject({ copiesUpdated: 2, tagsDeleted: 1 });
    expect(await db.tags.get('t1')).toBeUndefined();
    expect((await db.copies.get('c1'))?.tags).toEqual([]);
    expect((await db.copies.get('c2'))?.tags).toEqual(['t2']);
  });
});

describe('liste complète des étiquettes (GET tags)', () => {
  const LIST = `${TAGS}?select=*&user_id=eq.5d1674d4-7696-4a1c-8931-91853b83f03a&order=name.asc`;
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
  });
  afterEach(() => db.delete());

  it('ne retient que la lecture filtrée sur le joueur, sans autre restriction', () => {
    expect(isTagRequest('GET', LIST)).toBe(true);
    expect(isTagRequest('GET', `${TAGS}?select=*&order=name.asc`)).toBe(false);
    expect(isTagRequest('GET', `${TAGS}?select=*&user_id=eq.u&id=eq.t1`)).toBe(false);
    expect(isTagRequest('GET', `${TAGS}?select=*&user_id=eq.u&limit=5`)).toBe(false);
  });

  it('lit la liste, même vide, et ignore une réponse inattendue', () => {
    expect(parseTagChanges('GET', LIST, undefined, [{ id: 't1', name: ' Rock ', color: '#f00' }])).toMatchObject({
      fullList: true,
      upsertTags: [{ id: 't1', name: 'Rock', color: '#f00' }],
    });
    expect(parseTagChanges('GET', LIST, undefined, [])).toMatchObject({ fullList: true, upsertTags: [] });
    expect(parseTagChanges('GET', LIST, undefined, { message: 'erreur' })).toBeNull();
  });

  it('met la table à jour et retire une étiquette disparue partout', async () => {
    await db.tags.bulkPut([
      { tag_id: 'old', name: 'Vieux', color: null, updated_at: 0 },
      { tag_id: 't1', name: 'Rock', color: null, updated_at: 0 },
    ]);
    await db.copies.put({ copy_id: 'c1', card_id: 'a', rarity: 'R', shiny: false, starred: false, added_at: 0, tags: ['old', 't1'] });
    await db.families.put({ family_id: 'f', name: 'F', card_ids: [], cover_card_id: null, tag_id: 'old', created_at: 0, updated_at: 0 });

    const result = await applyTagChanges(
      db,
      parseTagChanges('GET', LIST, undefined, [{ id: 't1', name: 'Rock n roll', color: null }, { id: 'new', name: 'Nouveau', color: null }])!,
      NOW,
    );
    expect(result).toMatchObject({ tagsUpserted: 2, tagsDeleted: 1 });
    expect((await db.tags.toArray()).map((t) => t.tag_id).sort()).toEqual(['new', 't1']);
    expect((await db.tags.get('t1'))!.name).toBe('Rock n roll');
    expect((await db.copies.get('c1'))!.tags).toEqual(['t1']);
    expect((await db.families.get('f'))!.tag_id).toBeNull();
  });
});
