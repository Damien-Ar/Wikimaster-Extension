import { browser } from 'wxt/browser';
import type { Request, Response } from '@/lib/messages';

/**
 * Route de la page Familles : /collection?wm=familles[&famille=<id>].
 * La page est rendue par l'extension dans le <main> du site ; le reste du <main> est masqué.
 * /collection plutôt que /global-collection (ancienne extension), plus lente à charger.
 */
export const FAMILIES_PATH = '/collection';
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

const RETRY_DELAYS_MS = [300, 1000, 2500];

/**
 * Envoie une demande au service worker ; lève une erreur lisible en cas d'échec.
 * Sans réponse (service worker en train de démarrer ou de se recharger), la demande est renvoyée quelques fois.
 */
export async function send<T>(request: Request): Promise<T> {
  let res: Response<T> | undefined;
  for (let attempt = 0; ; attempt += 1) {
    try {
      res = (await browser.runtime.sendMessage(request)) as Response<T> | undefined;
    } catch (err) {
      // Extension rechargée : ce script n'est plus relié à elle, seul un rechargement de l'onglet aide.
      if (/context invalidated/i.test(errorText(err))) throw new Error('Extension rechargée : recharge la page.');
      if (attempt >= RETRY_DELAYS_MS.length) throw err;
      res = undefined;
    }
    if (res || attempt >= RETRY_DELAYS_MS.length) break;
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
  }
  if (!res) {
    // Vu après un redémarrage du navigateur : il relance l'ancien service worker gardé en cache, qui ne connaît
    // pas encore cette demande. Recharger l'extension charge le nouveau.
    console.warn('[WikiMasters] aucune réponse du service worker pour', request.type);
    throw new Error('Le service worker de l’extension n’est pas à jour : recharge l’extension (Alt+R avec npm run dev), puis la page.');
  }
  if (!res.ok) throw new Error(res.error);
  return res.data;
}

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
