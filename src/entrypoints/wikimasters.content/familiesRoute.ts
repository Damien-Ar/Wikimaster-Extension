import { browser } from 'wxt/browser';
import type { Request, Response } from '@/lib/messages';

/**
 * Route de la page Familles : /global-collection?wm=familles[&famille=<id>], comme l'ancienne extension.
 * La page est rendue par l'extension dans le <main> du site ; le reste du <main> est masqué.
 */
export const FAMILIES_PATH = '/global-collection';
/** Signalé à chaque changement de route fait par l'extension (history.pushState ne déclenche aucun évènement). */
export const ROUTE_EVENT = 'wm-families-route';
/** Signalé quand la collection de l'extension a changé : la page relit ses données. */
export const REFRESH_EVENT = 'wm-families-refresh';

export function isFamiliesRoute(): boolean {
  return location.pathname === FAMILIES_PATH && new URLSearchParams(location.search).get('wm') === 'familles';
}

export function routeFamilyId(): string | null {
  return isFamiliesRoute() ? new URLSearchParams(location.search).get('famille') || null : null;
}

export function familiesUrl(familyId: string | null = null): string {
  const params = new URLSearchParams({ wm: 'familles' });
  if (familyId) params.set('famille', familyId);
  return `${FAMILIES_PATH}?${params}`;
}

/**
 * Change de page sans recharger. L'état d'historique du site est gardé tel quel :
 * au retour arrière, son routeur réaffiche la page d'où l'on vient.
 */
export function goToFamilies(familyId: string | null = null, { replace = false } = {}) {
  const url = familiesUrl(familyId);
  if (`${location.pathname}${location.search}` !== url) {
    if (replace) history.replaceState(history.state, '', url);
    else history.pushState(history.state, '', url);
  }
  window.dispatchEvent(new Event(ROUTE_EVENT));
}

/** Envoie une demande au service worker ; lève une erreur lisible en cas d'échec. */
export async function send<T>(request: Request): Promise<T> {
  const res = (await browser.runtime.sendMessage(request)) as Response<T>;
  if (!res?.ok) throw new Error(res?.error ?? 'Extension indisponible : recharge la page.');
  return res.data;
}

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
