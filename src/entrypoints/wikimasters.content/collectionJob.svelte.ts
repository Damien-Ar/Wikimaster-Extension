import { browser } from 'wxt/browser';
import type { CollectionLoadOptions } from '@/lib/collection/loadAll';
import type { CollectionStatus, Request, Response, SaleCancelledResult } from '@/lib/messages';

/** État du chargement complet, partagé par la barre et la modale. */
export const collection = $state<{ status: CollectionStatus | null; now: number }>({ status: null, now: Date.now() });

const finishedListeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;

/** Appelé quand un chargement se termine (pour redemander les badges de prix). */
export function onCollectionLoaded(listener: () => void) {
  finishedListeners.add(listener);
  return () => finishedListeners.delete(listener);
}

async function send(request: Request): Promise<CollectionStatus> {
  const res = (await browser.runtime.sendMessage(request)) as Response<CollectionStatus>;
  if (!res?.ok) throw new Error(res?.error ?? 'Extension indisponible.');
  return res.data;
}

function apply(status: CollectionStatus) {
  const wasRunning = collection.status?.job.state === 'running';
  collection.status = status;
  collection.now = Date.now();
  if (wasRunning && status.job.state !== 'running') finishedListeners.forEach((l) => l());
  // Suivi à la seconde tant que ça tourne.
  if (timer) clearTimeout(timer);
  timer = status.job.state === 'running' ? setTimeout(() => void refreshCollection(), 1000) : null;
}

export async function refreshCollection() {
  apply(await send({ type: 'collection:status' }));
}

export async function startCollectionLoad(options: CollectionLoadOptions) {
  apply(await send({ type: 'collection:load', options }));
}

/**
 * Vente annulée sur le site : le service worker lance le rattrapage (sauf chargement déjà en cours) et renvoie son
 * état. La barre et les rafraîchissements de fin (onCollectionLoaded) le suivent comme un chargement lancé à la main,
 * quelle que soit la page de l'onglet.
 */
export async function followSaleCancelled(listing_id: string) {
  const request: Request = { type: 'sale:cancelled', listing_id };
  const res = (await browser.runtime.sendMessage(request)) as Response<SaleCancelledResult>;
  if (!res?.ok) throw new Error(res?.error ?? 'Extension indisponible.');
  apply(res.data.status);
}

export function stopCollectionPolling() {
  if (timer) clearTimeout(timer);
  timer = null;
}
