import type { WikiMasterDB } from '../db/db';
import type { TagChanges } from '../market/siteListing';

export type TagApplyResult = { copiesUpdated: number; tagsUpserted: number; tagsDeleted: number };

/**
 * Reporte dans la base les étiquettes changées sur le site. Idempotent : ajouter une étiquette déjà
 * présente ou retirer une étiquette absente ne change rien. Un id d'étiquette inconnu de tags est gardé.
 */
export async function applyTagChanges(db: WikiMasterDB, changes: TagChanges, now: number = Date.now()): Promise<TagApplyResult> {
  let copiesUpdated = 0;
  let deletedCount = 0;
  await db.transaction('rw', db.copies, db.tags, db.families, async () => {
    if (changes.upsertTags.length) {
      await db.tags.bulkPut(changes.upsertTags.map((t) => ({ tag_id: t.id, name: t.name, color: t.color, updated_at: now })));
    }

    // Liste complète : une étiquette de la base absente de la liste a été supprimée ailleurs.
    const deleteTagIds = [...changes.deleteTagIds];
    if (changes.fullList) {
      const listed = new Set(changes.upsertTags.map((t) => t.id));
      for (const id of await db.tags.toCollection().primaryKeys()) if (!listed.has(id) && !deleteTagIds.includes(id)) deleteTagIds.push(id);
    }
    deletedCount = deleteTagIds.length;

    const byCopy = new Map<string, { add: Set<string>; remove: Set<string>; removeAll: boolean }>();
    const entry = (id: string) => {
      let e = byCopy.get(id);
      if (!e) byCopy.set(id, (e = { add: new Set(), remove: new Set(), removeAll: false }));
      return e;
    };
    for (const link of changes.add) entry(link.user_card_id).add.add(link.tag_id);
    for (const link of changes.remove) {
      if (link.tag_id) entry(link.user_card_id).remove.add(link.tag_id);
      else entry(link.user_card_id).removeAll = true;
    }

    const ids = [...byCopy.keys()];
    const copies = await db.copies.bulkGet(ids);
    const updated = copies.flatMap((copy, i) => {
      if (!copy) return [];
      const e = byCopy.get(ids[i]!)!;
      const tags = e.removeAll ? [] : copy.tags.filter((t) => !e.remove.has(t));
      for (const t of e.add) if (!tags.includes(t)) tags.push(t);
      const same = tags.length === copy.tags.length && tags.every((t, k) => t === copy.tags[k]);
      return same ? [] : [{ ...copy, tags }];
    });

    // Étiquette supprimée : elle quitte aussi tous les exemplaires.
    if (deleteTagIds.length) {
      const gone = new Set(deleteTagIds);
      await db.tags.bulkDelete(deleteTagIds);
      // Une famille liée à une étiquette supprimée perd son lien.
      await db.families.toCollection().modify((family) => {
        if (family.tag_id && gone.has(family.tag_id)) family.tag_id = null;
      });
      const touched = new Map(updated.map((c) => [c.copy_id, c]));
      await db.copies
        .where('tags')
        .anyOf(deleteTagIds)
        .each((copy) => {
          const base = touched.get(copy.copy_id) ?? copy;
          touched.set(copy.copy_id, { ...base, tags: base.tags.filter((t) => !gone.has(t)) });
        });
      updated.splice(0, updated.length, ...touched.values());
    }

    await db.copies.bulkPut(updated);
    copiesUpdated = updated.length;
  });
  return { copiesUpdated, tagsUpserted: changes.upsertTags.length, tagsDeleted: deletedCount };
}
