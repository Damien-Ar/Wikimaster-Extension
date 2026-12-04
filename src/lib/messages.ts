import type { LoadResult } from './collection/load';

/** Messages échangés entre le popup et le service worker. */
export type Request = { type: 'collection:load-first-page' };

export type Response<T> = { ok: true; data: T } | { ok: false; error: string };

export type LoadFirstPageResponse = Response<LoadResult>;
