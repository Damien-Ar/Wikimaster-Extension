import type { WikiMasterDB } from '../db/db';
import { familySchema, type Card, type Copy, type Family, type Tag } from '../db/schemas';

/**
 * Lien d'une famille avec une étiquette du site. La famille fait foi : tous les exemplaires de ses cartes
 * portent l'étiquette, aucun autre. Tout se calcule à partir de la base ; les écritures sur le site sont
 * lancées par le joueur depuis la page.
 */

export type TagOption = Pick<Tag, 'tag_id' | 'name' | 'color'> & {
  /** Famille déjà liée à cette étiquette, sinon null. */
  family: { family_id: string; name: string } | null;
};

/** Une carte d'un aperçu, avec ses exemplaires concernés. */
export type TagCardGroup = { card_id: string; name: string; copy_ids: string[] };

export type FamilyTagState = {
  /** Étiquettes connues, triées par nom. */
  tags: TagOption[];
  /** Étiquette liée ; null sans lien, ou si l'étiquette liée n'est plus connue. */
  tag_id: string | null;
  /** Exemplaires des cartes de la famille sans l'étiquette. */
  add: TagCardGroup[];
  /** Exemplaires qui portent l'étiquette alors que leur carte est hors de la famille. */
  remove: TagCardGroup[];
  /** Cartes étiquetées absentes de la famille (import). */
  importable: TagCardGroup[];
};

async function groups(db: WikiMasterDB, copies: readonly Copy[]): Promise<TagCardGroup[]> {
  const byCard = new Map<string, string[]>();
  for (const copy of copies) byCard.set(copy.card_id, [...(byCard.get(copy.card_id) ?? []), copy.copy_id]);
  const ids = [...byCard.keys()];
  const cards: (Card | undefined)[] = await db.cards.bulkGet(ids);
  return ids
    .map((card_id, i) => ({ card_id, name: cards[i]?.name ?? card_id, copy_ids: byCard.get(card_id)! }))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

/** Étiquettes, lien et écarts d'une famille ; null si elle n'existe plus. */
export async function getFamilyTagState(db: WikiMasterDB, familyId: string): Promise<FamilyTagState | null> {
  const family = await db.families.get(familyId);
  if (!family) return null;
  const [tags, families] = await Promise.all([db.tags.toArray(), db.families.toArray()]);
  const options = tags
    .map(({ tag_id, name, color }) => {
      const owner = families.find((f) => f.tag_id === tag_id);
      return { tag_id, name, color, family: owner ? { family_id: owner.family_id, name: owner.name } : null };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const tag_id = tags.some((t) => t.tag_id === family.tag_id) ? family.tag_id! : null;
  if (!tag_id) return { tags: options, tag_id, add: [], remove: [], importable: [] };

  const members = new Set(family.card_ids);
  const [owned, tagged] = await Promise.all([
    db.copies.where('card_id').anyOf(family.card_ids).toArray(),
    db.copies.where('tags').equals(tag_id).toArray(),
  ]);
  const outside = tagged.filter((c) => !members.has(c.card_id));
  const importable = await groups(db, outside);
  return {
    tags: options,
    tag_id,
    add: await groups(db, owned.filter((c) => !c.tags.includes(tag_id))),
    remove: importable,
    importable,
  };
}

/** Lie la famille à une étiquette (null : retire le lien). Une étiquette ne sert qu'à une famille. */
export async function setFamilyTag(db: WikiMasterDB, familyId: string, tagId: string | null, now = Date.now()): Promise<void> {
  await db.transaction('rw', db.families, db.tags, async () => {
    const family: Family | undefined = await db.families.get(familyId);
    if (!family) throw new Error('Cette famille n’existe plus.');
    if (tagId !== null) {
      if (!(await db.tags.get(tagId))) throw new Error('Cette étiquette n’existe plus.');
      const owner = (await db.families.toArray()).find((f) => f.tag_id === tagId && f.family_id !== familyId);
      if (owner) throw new Error(`Cette étiquette est déjà liée à la famille « ${owner.name} ».`);
    }
    await db.families.put(familySchema.parse({ ...family, tag_id: tagId, updated_at: now }));
  });
}
