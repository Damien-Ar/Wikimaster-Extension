import type { LoadResult } from './collection/load';
import type { CollectionLoadOptions, CollectionLoadProgress, CollectionLoadResult } from './collection/loadAll';
import type { Rarity } from './db/schemas';
import type { ShownCard, ShownCardPrice } from './prices/lookup';
import type { PriceRequest } from './prices/queue';
import type { WorkerStatus } from './prices/worker';

/** Messages échangés entre les pages de l'extension et le service worker. */
export type Request =
  | { type: 'collection:load-first-page' }
  /** Lance le chargement complet (une seule exécution à la fois). Réponse : CollectionStatus. */
  | { type: 'collection:load'; options: CollectionLoadOptions }
  /** Réponse : CollectionStatus. */
  | { type: 'collection:status' }
  /** Met en file les prix de toute la collection. Réponse : EnqueueResponse. */
  | { type: 'prices:enqueue-collection' }
  /** Met en file des prix précis (ex. cartes affichées). Réponse : EnqueueResponse. */
  | { type: 'prices:enqueue'; requests: PriceRequest[]; priority: number }
  /** Prix des cartes affichées sur le site ; met en file ceux à charger. Réponse : PricesForCardsResponse. */
  | { type: 'prices:for-cards'; cards: ShownCard[] }
  /** Réponse : WorkerStatus. */
  | { type: 'prices:status' };

export type Response<T> = { ok: true; data: T } | { ok: false; error: string };

export type LoadFirstPageResponse = Response<LoadResult>;
export type EnqueueResponse = Response<{ added: number }>;
export type PricesForCardsResponse = Response<{ results: ShownCardPrice[]; enqueued: number }>;
export type { WorkerStatus };

/** État du chargement complet de la collection, tenu par le service worker. */
export type CollectionJob =
  | { state: 'idle' }
  | { state: 'running'; options: CollectionLoadOptions; progress: CollectionLoadProgress; startedAt: number }
  | { state: 'finished'; result: CollectionLoadResult; finishedAt: number }
  | { state: 'error'; error: string; progress: CollectionLoadProgress | null; finishedAt: number };

export type CollectionStatus = {
  job: CollectionJob;
  /** Dernier chargement réussi par rareté (ms epoch). */
  lastLoads: Partial<Record<Rarity, number>>;
};
