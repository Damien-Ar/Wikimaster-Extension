import type { FetchLike } from '../api/client';
import type { WikiMasterDB } from '../db/db';
import { fetchCollectionPage } from './api';

export type LoadResult = {
  /** Exemplaires écrits dans la base (ajoutés ou mis à jour). */
  saved: number;
  /** Cartes écrites ou mises à jour dans cards. */
  cards: number;
  rejected: number;
  /** Total d'exemplaires annoncé par le site, s'il est fourni. */
  total: number | null;
};

/**
 * Charge la première page de la collection (tri par date d'ajout) et l'écrit dans cards et copies.
 * Étape de test : le parcours complet, avec 1 à 2 s entre les pages, viendra ensuite.
 */
export async function loadFirstCollectionPage(db: WikiMasterDB, fetchImpl?: FetchLike): Promise<LoadResult> {
  const page = await fetchCollectionPage(0, { sort: 'added', fetchImpl });
  if (page.rejected.length) {
    console.warn('[WikiMasters] entrées de collection ignorées', page.rejected);
  }
  if (page.grouped) {
    console.warn(`[WikiMasters] ${page.grouped} entrée(s) avec count > 1 : une seule ligne écrite pour chacune`);
  }
  await db.transaction('rw', db.cards, db.copies, db.tags, async () => {
    await db.tags.bulkPut(page.tags);
    await db.cards.bulkPut(page.cards);
    await db.copies.bulkPut(page.copies);
  });
  return { saved: page.copies.length, cards: page.cards.length, rejected: page.rejected.length, total: page.total };
}
