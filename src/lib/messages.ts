import type { LoadResult } from './collection/load';
import type { PriceRequest } from './prices/queue';
import type { WorkerStatus } from './prices/worker';

/** Messages échangés entre les pages de l'extension et le service worker. */
export type Request =
  | { type: 'collection:load-first-page' }
  /** Met en file les prix de toute la collection. Réponse : EnqueueResponse. */
  | { type: 'prices:enqueue-collection' }
  /** Met en file des prix précis (ex. cartes affichées). Réponse : EnqueueResponse. */
  | { type: 'prices:enqueue'; requests: PriceRequest[]; priority: number }
  /** Réponse : WorkerStatus. */
  | { type: 'prices:status' };

export type Response<T> = { ok: true; data: T } | { ok: false; error: string };

export type LoadFirstPageResponse = Response<LoadResult>;
export type EnqueueResponse = Response<{ added: number }>;
export type { WorkerStatus };
