/**
 * Appels du site observés par le script en monde MAIN (mises en vente, paquets ouverts).
 * Ce module ne dépend de rien : il est inclus dans le script injecté dans la page.
 */

/** Marque des messages window.postMessage échangés entre les deux mondes du script de contenu. */
export const PAGE_MESSAGE_SOURCE = 'wikimaster-extension';

export type SiteListingMessage = {
  source: typeof PAGE_MESSAGE_SOURCE;
  type: 'listing-created';
  /** card_id du payload : l'id de l'exemplaire de la collection (pas l'id de la carte). */
  copy_id: string;
  amount: number;
  duration_minutes: number | null;
  listing_id: string | null;
};

/** Création d'une vente : POST sur /api/marketplace exactement (pas /api/marketplace/…). */
export function isListingCreation(method: string | undefined, url: string, origin: string): boolean {
  if ((method ?? 'GET').toUpperCase() !== 'POST') return false;
  try {
    const parsed = new URL(url, origin);
    return parsed.origin === origin && parsed.pathname.replace(/\/$/, '') === '/api/marketplace';
  } catch {
    return false;
  }
}

/** Ouverture de paquet : /api/packs/open sur le site (comme isPacksOpenApi du legacy). */
export function isPackOpening(url: string, origin: string): boolean {
  try {
    const parsed = new URL(url, origin);
    return parsed.origin === origin && parsed.pathname.replace(/\/$/, '') === '/api/packs/open';
  } catch {
    return false;
  }
}

/** Lit le payload { card_id, base_amount, duration_minutes } envoyé par le site. */
export function parseListingPayload(body: unknown): { copy_id: string; amount: number; duration_minutes: number | null } | null {
  let json: unknown = body;
  if (typeof body === 'string') {
    try {
      json = JSON.parse(body);
    } catch {
      return null;
    }
  }
  const payload = json as { card_id?: unknown; base_amount?: unknown; duration_minutes?: unknown } | null;
  const copyId = payload?.card_id;
  const amount = Number(payload?.base_amount);
  if (typeof copyId !== 'string' || !copyId || !Number.isFinite(amount) || amount <= 0) return null;
  const duration = Number(payload?.duration_minutes);
  return { copy_id: copyId, amount, duration_minutes: Number.isFinite(duration) && duration > 0 ? duration : null };
}

/** Id de la vente dans la réponse du site, s'il y en a un (forme non garantie). */
export function listingIdFromResponse(json: unknown): string | null {
  const body = json as { id?: unknown; auction?: { id?: unknown }; listing?: { id?: unknown } } | null;
  const id = body?.auction?.id ?? body?.listing?.id ?? body?.id;
  return typeof id === 'string' && id ? id : null;
}

/** Paquet ouvert sur le site : la réponse brute est transmise, l'extension la valide. */
export type PackOpenedMessage = {
  source: typeof PAGE_MESSAGE_SOURCE;
  type: 'packs-opened';
  response: unknown;
};

export function isPackOpenedMessage(data: unknown): data is PackOpenedMessage {
  const msg = data as Partial<PackOpenedMessage> | null;
  return msg?.source === PAGE_MESSAGE_SOURCE && msg.type === 'packs-opened' && msg.response !== undefined;
}

export function isSiteListingMessage(data: unknown): data is SiteListingMessage {
  const msg = data as Partial<SiteListingMessage> | null;
  return (
    msg?.source === PAGE_MESSAGE_SOURCE &&
    msg.type === 'listing-created' &&
    typeof msg.copy_id === 'string' &&
    !!msg.copy_id &&
    typeof msg.amount === 'number' &&
    msg.amount > 0
  );
}
