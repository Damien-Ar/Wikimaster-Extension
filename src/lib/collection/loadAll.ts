import { getJson, HttpError, RATE_LIMIT_WAIT_MS, RateLimitedError, type FetchLike } from '../api/client';
import type { WikiMasterDB } from '../db/db';
import { RARITIES, type Rarity } from '../db/schemas';
import { enqueueCollectionCopies } from '../prices/queue';
import { collectionPagePath, parseCollectionPage } from './api';

/** Espacement entre deux pages (règle de l'ancienne extension). */
export const PAGE_GAP_MIN_MS = 1000;
export const PAGE_GAP_MAX_MS = 2000;
/** Attentes de suite sur une limite du site avant d'abandonner. */
export const MAX_RATE_LIMIT_WAITS = 5;
/** Essais d'une page sur erreur serveur (5xx). */
export const MAX_SERVER_ERROR_ATTEMPTS = 3;

export type CollectionLoadOptions = {
  rarities: readonly Rarity[];
  /** Relire toutes les pages au lieu de s'arrêter aux exemplaires déjà connus. */
  fullReload: boolean;
};

export type CollectionLoadProgress = {
  loadedPages: number;
  /** Estimation à partir du total annoncé par le site ; null si inconnue. */
  totalPages: number | null;
  newCopies: number;
  saved: number;
  /** Fin d'une attente imposée par le site (ms epoch), sinon null. */
  waitingUntil: number | null;
};

export type CollectionLoadResult = CollectionLoadProgress & {
  rarities: Rarity[];
  total: number | null;
  /** Arrêt anticipé : la suite des pages ne contient que des exemplaires déjà connus. */
  stoppedOnKnown: boolean;
  /** Toutes les pages des raretés choisies ont été lues. */
  reachedEnd: boolean;
  /** Exemplaires supprimés car absents d'une lecture complète (vendus, échangés…). */
  removed: number;
  /** Prix mis en file. */
  pricesQueued: number;
};

export type CollectionLoadDeps = {
  fetchImpl?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onProgress?: (progress: CollectionLoadProgress) => void;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Lit la collection triée par date d'ajout (plus récentes d'abord), filtrée sur les raretés choisies,
 * une page à la fois avec 1 à 2 s d'écart, et l'écrit au fil de l'eau ; les prix passent en file.
 *
 * Mode incrémental (sans fullReload) : arrêt dès qu'une page se termine par des exemplaires déjà connus,
 * si « connus + nouveaux » tombe juste sur le total du site. Sinon on lit jusqu'au bout, et une lecture
 * complète retire de la base les exemplaires de ces raretés que le site n'a plus.
 */
export async function loadCollection(
  db: WikiMasterDB,
  options: CollectionLoadOptions,
  deps: CollectionLoadDeps = {},
): Promise<CollectionLoadResult> {
  const { fetchImpl, now = Date.now, sleep = defaultSleep, random = Math.random, onProgress } = deps;
  const rarities = RARITIES.filter((r) => options.rarities.includes(r));
  if (!rarities.length) throw new Error('Choisis au moins une rareté.');
  const wanted = new Set<Rarity>(rarities);

  const known = new Set<string>();
  if (!options.fullReload) {
    await db.copies.each((c) => {
      if (wanted.has(c.rarity)) known.add(c.copy_id);
    });
  }

  const progress: CollectionLoadProgress = { loadedPages: 0, totalPages: null, newCopies: 0, saved: 0, waitingUntil: null };
  const report = () => onProgress?.({ ...progress });
  const gap = () => PAGE_GAP_MIN_MS + random() * (PAGE_GAP_MAX_MS - PAGE_GAP_MIN_MS);

  async function fetchPage(page: number): Promise<unknown> {
    let waits = 0;
    let attempts = 0;
    for (;;) {
      try {
        return await getJson(collectionPagePath(page, { sort: 'added', rarities }), fetchImpl);
      } catch (err) {
        if (err instanceof RateLimitedError && waits < MAX_RATE_LIMIT_WAITS) {
          waits += 1;
          const waitMs = Math.max(err.retryAfterMs, RATE_LIMIT_WAIT_MS);
          progress.waitingUntil = now() + waitMs;
          report();
          await sleep(waitMs);
          progress.waitingUntil = null;
          report();
          continue;
        }
        if (err instanceof HttpError && err.status >= 500 && ++attempts < MAX_SERVER_ERROR_ATTEMPTS) {
          await sleep(gap());
          continue;
        }
        throw err;
      }
    }
  }

  const seen = new Set<string>();
  let pageSize = 0;
  let total: number | null = null;
  let previousAddedAt: number | null = null;
  let earlyStopAllowed = !options.fullReload;
  let stoppedOnKnown = false;
  let reachedEnd = false;
  let pricesQueued = 0;

  // Pas de limite de pages : la lecture s'arrête à la dernière page annoncée par le site, ou sur une page courte ou vide.
  for (let page = 0; ; page++) {
    if (page > 0) await sleep(gap());
    const parsed = parseCollectionPage(await fetchPage(page), now());
    const rows = parsed.copies.length + parsed.rejected.length;
    if (page === 0) {
      pageSize = rows;
      total = parsed.total;
      if (total !== null && pageSize > 0) progress.totalPages = Math.max(1, Math.ceil(total / pageSize));
    }

    // Filet de sécurité si le site ignorait le filtre de rareté.
    const copies = parsed.copies.filter((c) => wanted.has(c.rarity));
    const cardIds = new Set(copies.map((c) => c.card_id));
    await db.transaction('rw', db.tags, db.cards, db.copies, async () => {
      await db.tags.bulkPut(parsed.tags);
      await db.cards.bulkPut(parsed.cards.filter((c) => cardIds.has(c.card_id)));
      await db.copies.bulkPut(copies);
    });
    pricesQueued += await enqueueCollectionCopies(db, copies, now());

    let firstKnown = -1;
    let unknownAfterKnown = false;
    copies.forEach((copy, index) => {
      seen.add(copy.copy_id);
      // Ordre inattendu (pas « plus récent d'abord ») : pas d'arrêt anticipé.
      if (previousAddedAt !== null && copy.added_at > previousAddedAt + 1000) earlyStopAllowed = false;
      previousAddedAt = copy.added_at;
      if (known.has(copy.copy_id)) {
        if (firstKnown < 0) firstKnown = index;
      } else {
        progress.newCopies += 1;
        if (firstKnown >= 0) unknownAfterKnown = true;
      }
    });
    progress.loadedPages += 1;
    progress.saved += copies.length;
    report();

    if (!rows || (pageSize > 0 && rows < pageSize) || (total !== null && pageSize > 0 && (page + 1) * pageSize >= total)) {
      reachedEnd = true;
      break;
    }
    if (earlyStopAllowed && firstKnown >= 0 && !unknownAfterKnown) {
      if (total !== null && total === known.size + progress.newCopies) {
        stoppedOnKnown = true;
        break;
      }
      // Le compte ne tombe pas juste : des exemplaires ont disparu, on relit tout.
      earlyStopAllowed = false;
    }
  }

  let removed = 0;
  if (reachedEnd) {
    const gone: string[] = [];
    await db.copies.each((c) => {
      if (wanted.has(c.rarity) && !seen.has(c.copy_id)) gone.push(c.copy_id);
    });
    await db.copies.bulkDelete(gone);
    removed = gone.length;
  }

  return { ...progress, rarities, total, stoppedOnKnown, reachedEnd, removed, pricesQueued };
}
