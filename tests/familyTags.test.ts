import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyTagChanges } from '../src/lib/collection/tags';
import { createDb, type WikiMasterDB } from '../src/lib/db';
import { addCardsToFamily, createFamily } from '../src/lib/families/families';
import { getFamilyTagState, setFamilyTag } from '../src/lib/families/tags';
import { applyImport, exportFromDb, parseFamilyEntries } from '../src/lib/families/transfer';

const card = (card_id: string) => ({
  card_id,
  name: card_id,
  rarity: 'R' as const,
  image_url: null,
  hide_image: false,
  wikipedia_url: null,
  category: null,
  atk: null,
  def: null,
  updated_at: 0,
});
const copy = (copy_id: string, card_id: string, tags: string[] = []) => ({ copy_id, card_id, rarity: 'R' as const, shiny: false, tags, added_at: 0, starred: false });

describe('familles et étiquettes', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    await db.cards.bulkPut([card('in'), card('out')]);
    await db.tags.put({ tag_id: 't', name: 'Rock', color: null, updated_at: 0 });
    await db.copies.bulkPut([copy('c1', 'in'), copy('c2', 'in', ['t']), copy('c3', 'out', ['t'])]);
    await createFamily(db, 'A', { id: 'a' });
    await createFamily(db, 'B', { id: 'b' });
    await addCardsToFamily(db, 'a', ['in']);
  });
  afterEach(() => db.delete());

  it('calcule les ajouts, retraits et cartes à importer', async () => {
    await setFamilyTag(db, 'a', 't');
    const state = (await getFamilyTagState(db, 'a'))!;
    expect(state.add.flatMap((g) => g.copy_ids)).toEqual(['c1']);
    expect(state.remove.flatMap((g) => g.copy_ids)).toEqual(['c3']);
    expect(state.importable.map((g) => g.card_id)).toEqual(['out']);
  });

  it('refuse une étiquette déjà liée, et perd le lien si elle est supprimée', async () => {
    await setFamilyTag(db, 'a', 't');
    await expect(setFamilyTag(db, 'b', 't')).rejects.toThrow('déjà liée');
    await applyTagChanges(db, { add: [], remove: [], upsertTags: [], deleteTagIds: ['t'] });
    expect((await db.families.get('a'))!.tag_id).toBeNull();
  });

  it('exporte le lien et ne reprend à l’import qu’une étiquette connue et libre', async () => {
    await setFamilyTag(db, 'a', 't');
    const [entry] = await exportFromDb(db, ['a']);
    expect(entry!.tag).toBe('t');

    const overwrite = await applyImport(db, parseFamilyEntries([entry]), { 0: 'overwrite' });
    expect(overwrite.tags_skipped).toEqual([]);

    const other = await applyImport(db, parseFamilyEntries([{ cards: ['in'], name: 'C', tag: 't' }, { cards: [], name: 'D', tag: 'x' }]));
    expect(other.tags_skipped).toEqual(['C', 'D']);
    expect((await db.families.where('name').equals('C').first())!.tag_id).toBeUndefined();
  });
});
