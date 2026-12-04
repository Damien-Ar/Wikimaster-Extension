import type { LoadResult } from './collection/load';
import type { PriceProgress } from './prices/load';

/** Messages échangés entre le popup et le service worker. */
export type Request =
  | { type: 'collection:load-first-page' }
  | { type: 'prices:start' }
  | { type: 'prices:status' };

export type Response<T> = { ok: true; data: T } | { ok: false; error: string };

export type LoadFirstPageResponse = Response<LoadResult>;

/** État du chargement des prix, tenu par le service worker. */
export type PriceJobState =
  | { state: 'idle' }
  | { state: 'running'; progress: PriceProgress }
  | { state: 'finished'; progress: PriceProgress }
  | { state: 'error'; error: string; progress: PriceProgress | null };
