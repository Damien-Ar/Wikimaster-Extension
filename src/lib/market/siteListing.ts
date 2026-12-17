/**
 * Appels du site observés par le script en monde MAIN (mises en vente et annulations, paquets ouverts, étiquettes).
 * Ce module ne dépend que de api/user (sans dépendance non plus) : il est inclus dans le script injecté dans la page.
 */

import { isUserId } from '../api/user';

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

/** Base Supabase du site : les étiquettes y sont lues et écrites directement (PostgREST). */
export const SUPABASE_ORIGIN = 'https://cyrxjeppjqsxxjayfrur.supabase.co';

export type TagLink = { user_card_id: string; tag_id: string | null };

/** Changements d'étiquettes faits sur le site. tag_id null dans remove = toutes les étiquettes de l'exemplaire. */
export type TagChanges = {
  add: { user_card_id: string; tag_id: string }[];
  remove: TagLink[];
  /** Étiquettes créées ou modifiées (lignes renvoyées par PostgREST). */
  upsertTags: { id: string; name: string; color: string | null }[];
  deleteTagIds: string[];
  /** Liste complète des étiquettes du joueur (lecture GET) : celles de la base qui n'y sont pas ont disparu. */
  fullList?: boolean;
};

export type TagsChangedMessage = {
  source: typeof PAGE_MESSAGE_SOURCE;
  type: 'tags-changed';
  changes: TagChanges;
};

const restTable = (url: string): { table: string; params: URLSearchParams } | null => {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== SUPABASE_ORIGIN) return null;
    const match = parsed.pathname.match(/^\/rest\/v1\/([a-z_]+)\/?$/);
    return match ? { table: match[1]!, params: parsed.searchParams } : null;
  } catch {
    return null;
  }
};

/** Paramètres d'une lecture de toute la liste : colonnes, filtre sur le joueur, tri ; rien qui restreigne les lignes. */
const LIST_PARAMS = new Set(['select', 'user_id', 'order']);

/** GET /rest/v1/tags?select=…&user_id=eq.…&order=… : la liste complète des étiquettes du joueur. */
export function isTagsListRequest(method: string | undefined, url: string): boolean {
  if ((method ?? 'GET').toUpperCase() !== 'GET') return false;
  const target = restTable(url);
  if (target?.table !== 'tags' || !target.params.get('user_id')?.startsWith('eq.')) return false;
  return [...target.params.keys()].every((key) => LIST_PARAMS.has(key));
}

/**
 * L'appel touche aux étiquettes : écritures sur les liens exemplaire ↔ étiquette ou sur les étiquettes, et lecture
 * de la liste complète des étiquettes.
 */
export function isTagRequest(method: string | undefined, url: string): boolean {
  const m = (method ?? 'GET').toUpperCase();
  if (isTagsListRequest(m, url)) return true;
  if (m === 'GET' || m === 'HEAD') return false;
  const target = restTable(url);
  return target?.table === 'user_card_tags' || target?.table === 'tags';
}

const asRows = (value: unknown): Record<string, unknown>[] => {
  let json = value;
  if (typeof value === 'string') {
    try {
      json = JSON.parse(value);
    } catch {
      return [];
    }
  }
  const list = Array.isArray(json) ? json : json && typeof json === 'object' ? [json] : [];
  return list.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object');
};

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
/**
 * Valeurs d'un filtre PostgREST : « eq.<valeur> » ou « in.(a,b,"c") ».
 * null : pas de filtre ; [] : filtre non reconnu (on ne touche à rien).
 */
export function filterValues(v: string | null): string[] | null {
  if (v === null) return null;
  if (v.startsWith('eq.')) return v.length > 3 ? [v.slice(3)] : [];
  const list = v.match(/^in\.\((.*)\)$/);
  if (!list) return [];
  return list[1]!
    .split(',')
    .map((x) => x.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
}

/**
 * Traduit un appel réussi en changements d'étiquettes.
 * - POST user_card_tags { user_card_id, tag_id } (ou un tableau) : ajout ;
 * - DELETE user_card_tags?user_card_id=eq.…&tag_id=eq.… : retrait (sans tag_id : toutes) ;
 * - POST / PATCH tags : étiquette créée ou modifiée, si la réponse renvoie la ligne ;
 * - DELETE tags?id=eq.… : étiquette supprimée ;
 * - GET tags?user_id=eq.… (sans autre filtre) : liste complète, fullList (réponse tableau seulement).
 */
export function parseTagChanges(method: string | undefined, url: string, body: unknown, response: unknown): TagChanges | null {
  const target = restTable(url);
  if (!target) return null;
  const m = (method ?? 'GET').toUpperCase();
  const changes: TagChanges = { add: [], remove: [], upsertTags: [], deleteTagIds: [] };

  if (target.table === 'user_card_tags') {
    if (m === 'POST') {
      for (const row of asRows(body)) {
        const user_card_id = str(row.user_card_id);
        const tag_id = str(row.tag_id);
        if (user_card_id && tag_id) changes.add.push({ user_card_id, tag_id });
      }
    } else if (m === 'DELETE') {
      // Un filtre sur user_card_id est requis ; tag_id absent = toutes les étiquettes de ces exemplaires.
      const copies = filterValues(target.params.get('user_card_id')) ?? [];
      const tags = filterValues(target.params.get('tag_id'));
      for (const user_card_id of copies) {
        if (tags === null) changes.remove.push({ user_card_id, tag_id: null });
        else for (const tag_id of tags) changes.remove.push({ user_card_id, tag_id });
      }
    }
  } else if (target.table === 'tags') {
    if (isTagsListRequest(m, url)) {
      if (!Array.isArray(response)) return null;
      changes.fullList = true;
      for (const row of asRows(response)) {
        const id = str(row.id);
        const name = typeof row.name === 'string' ? row.name.trim() : null;
        if (id && name) changes.upsertTags.push({ id, name, color: str(row.color) });
      }
    } else if (m === 'POST' || m === 'PATCH') {
      for (const row of asRows(response)) {
        const id = str(row.id);
        const name = typeof row.name === 'string' ? row.name.trim() : null;
        if (id && name) changes.upsertTags.push({ id, name, color: str(row.color) });
      }
    } else if (m === 'DELETE') {
      changes.deleteTagIds.push(...(filterValues(target.params.get('id')) ?? []));
    }
  }

  const empty = !changes.fullList && !changes.add.length && !changes.remove.length && !changes.upsertTags.length && !changes.deleteTagIds.length;
  return empty ? null : changes;
}

export function isTagsChangedMessage(data: unknown): data is TagsChangedMessage {
  const msg = data as Partial<TagsChangedMessage> | null;
  const c = msg?.changes;
  return (
    msg?.source === PAGE_MESSAGE_SOURCE &&
    msg.type === 'tags-changed' &&
    !!c &&
    Array.isArray(c.add) &&
    Array.isArray(c.remove) &&
    Array.isArray(c.upsertTags) &&
    Array.isArray(c.deleteTagIds)
  );
}

/** Exemplaires défaussés sur le site : ils quittent la collection. */
export type CardsDiscardedMessage = {
  source: typeof PAGE_MESSAGE_SOURCE;
  type: 'cards-discarded';
  copy_ids: string[];
};

const DISCARD_ONE = /^\/api\/user-cards\/([^/]+)\/discard\/?$/;
const DISCARD_BULK = /^\/api\/user-cards\/bulk-discard\/?$/;

/** POST /api/user-cards/{id}/discard ou /api/user-cards/bulk-discard. */
export function isDiscardRequest(method: string | undefined, url: string, origin: string): boolean {
  if ((method ?? 'GET').toUpperCase() !== 'POST') return false;
  try {
    const parsed = new URL(url, origin);
    return parsed.origin === origin && (DISCARD_ONE.test(parsed.pathname) || DISCARD_BULK.test(parsed.pathname));
  } catch {
    return false;
  }
}

/**
 * Exemplaires réellement défaussés après une réponse OK.
 * - une carte : l'id est dans l'URL ;
 * - plusieurs : { card_ids: [...] } (ids d'exemplaires), moins ceux cités dans failed. Si le compte
 *   discarded_count ne tombe pas juste, on ne sait pas lesquels sont partis : on ne retire rien.
 */
export function parseDiscard(url: string, origin: string, body: unknown, response: unknown): string[] {
  let pathname: string;
  try {
    pathname = new URL(url, origin).pathname;
  } catch {
    return [];
  }
  const one = pathname.match(DISCARD_ONE);
  if (one) return [decodeURIComponent(one[1]!)];
  if (!DISCARD_BULK.test(pathname)) return [];

  const payload = asRows(body)[0];
  const requested = Array.isArray(payload?.card_ids) ? payload.card_ids.filter((id): id is string => typeof id === 'string' && !!id) : [];
  const res = (response && typeof response === 'object' ? response : {}) as { discarded_count?: unknown; failed?: unknown };
  const failedIds = new Set<string>();
  let unknownFailures = false;
  for (const item of Array.isArray(res.failed) ? res.failed : []) {
    const row = item as Record<string, unknown> | string;
    const id = typeof row === 'string' ? row : str(row?.card_id) ?? str(row?.user_card_id) ?? str(row?.id);
    if (id) failedIds.add(id);
    else unknownFailures = true;
  }
  const discarded = [...new Set(requested)].filter((id) => !failedIds.has(id));
  const count = typeof res.discarded_count === 'number' ? res.discarded_count : null;
  if (unknownFailures || (count !== null && count !== discarded.length)) return [];
  return discarded;
}

export function isCardsDiscardedMessage(data: unknown): data is CardsDiscardedMessage {
  const msg = data as Partial<CardsDiscardedMessage> | null;
  return (
    msg?.source === PAGE_MESSAGE_SOURCE &&
    msg.type === 'cards-discarded' &&
    Array.isArray(msg.copy_ids) &&
    msg.copy_ids.every((id) => typeof id === 'string' && !!id)
  );
}

/** Réponse du marché lue par la page : liste d'enchères ou détail d'une enchère. */
export type MarketSeenMessage = {
  source: typeof PAGE_MESSAGE_SOURCE;
  type: 'market-seen';
  /** Page d'une enchère (inspection) plutôt que la liste. */
  inspect: boolean;
  response: unknown;
};

const AUCTION_DETAIL = /^\/api\/marketplace\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/i;

/** GET /api/marketplace (liste) ou /api/marketplace/{uuid} (détail). null si ce n'est ni l'un ni l'autre. */
export function marketRead(method: string | undefined, url: string, origin: string): { inspect: boolean } | null {
  if ((method ?? 'GET').toUpperCase() !== 'GET') return null;
  try {
    const parsed = new URL(url, origin);
    if (parsed.origin !== origin) return null;
    if (parsed.pathname.replace(/\/$/, '') === '/api/marketplace') return { inspect: false };
    if (AUCTION_DETAIL.test(parsed.pathname)) return { inspect: true };
    return null;
  } catch {
    return null;
  }
}

/**
 * Vente annulée sur le site : la carte revient dans la collection avec un nouvel id d'exemplaire.
 * Seul l'id de la vente est connu (corps de requête et de réponse non observés).
 */
export type ListingCancelledMessage = {
  source: typeof PAGE_MESSAGE_SOURCE;
  type: 'listing-cancelled';
  listing_id: string;
};

const LISTING_ID = /^\/api\/marketplace\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

/**
 * DELETE /api/marketplace/{uuid} sur le site : annulation d'une vente. Renvoie l'id de la vente, sinon null.
 * La même URL en GET est l'inspection d'une enchère (marketRead).
 */
export function cancelledListingId(method: string | undefined, url: string, origin: string): string | null {
  if ((method ?? 'GET').toUpperCase() !== 'DELETE') return null;
  try {
    const parsed = new URL(url, origin);
    if (parsed.origin !== origin) return null;
    return parsed.pathname.match(LISTING_ID)?.[1]?.toLowerCase() ?? null;
  } catch {
    return null;
  }
}

export function isListingCancelledMessage(data: unknown): data is ListingCancelledMessage {
  const msg = data as Partial<ListingCancelledMessage> | null;
  return msg?.source === PAGE_MESSAGE_SOURCE && msg.type === 'listing-cancelled' && typeof msg.listing_id === 'string' && !!msg.listing_id;
}

export function isMarketSeenMessage(data: unknown): data is MarketSeenMessage {
  const msg = data as Partial<MarketSeenMessage> | null;
  return msg?.source === PAGE_MESSAGE_SOURCE && msg.type === 'market-seen' && typeof msg.inspect === 'boolean' && msg.response !== undefined;
}

/** Carte inspectée dans la collection : le site lit son résumé sur Supabase. */
export type CardInspectedMessage = {
  source: typeof PAGE_MESSAGE_SOURCE;
  type: 'card-inspected';
  card_id: string;
};

/**
 * GET /rest/v1/cards?select=summary&id=eq.<card_id> : le site ouvre le détail d'une carte.
 * Renvoie l'id de la carte (catalogue), sinon null. Les autres lectures de cards (recherches) sont ignorées.
 */
export function inspectedCardId(method: string | undefined, url: string): string | null {
  if ((method ?? 'GET').toUpperCase() !== 'GET') return null;
  const target = restTable(url);
  if (target?.table !== 'cards') return null;
  const select = target.params.get('select') ?? '';
  if (!select.split(',').some((col) => col.trim() === 'summary')) return null;
  const ids = filterValues(target.params.get('id'));
  return ids?.length === 1 ? ids[0]! : null;
}

export function isCardInspectedMessage(data: unknown): data is CardInspectedMessage {
  const msg = data as Partial<CardInspectedMessage> | null;
  return msg?.source === PAGE_MESSAGE_SOURCE && msg.type === 'card-inspected' && typeof msg.card_id === 'string' && !!msg.card_id;
}

/** Colonnes lues pour enregistrer une carte du catalogue depuis Supabase. */
export const CARD_COLUMNS = 'id,wikipedia_title,rarity,image_url,hide_image,wikipedia_url,category,atk,def';

/** Extension → page : lire une carte inconnue sur Supabase avec la session du site. */
export type FetchCardRequest = { source: typeof PAGE_MESSAGE_SOURCE; type: 'fetch-card-request'; card_id: string };
/** Page → extension : ligne Supabase de la carte (ou null si la lecture a échoué). */
export type CardFetchedMessage = { source: typeof PAGE_MESSAGE_SOURCE; type: 'card-fetched'; card_id: string; row: unknown };

export function cardRowUrl(cardId: string): string {
  return `${SUPABASE_ORIGIN}/rest/v1/cards?select=${CARD_COLUMNS}&id=eq.${encodeURIComponent(cardId)}`;
}

/** Ids par lecture groupée de cartes (import des familles) : l'URL reste courte (~2 000 caractères). */
export const CARD_ROWS_BATCH = 50;

/** Valeur d'un filtre PostgREST « in.(…) » : entre guillemets si elle contient un séparateur. */
const inValue = (v: string) => (/[,()"\\\s]/.test(v) ? `"${v.replace(/["\\]/g, '\\$&')}"` : v);

/** Lecture groupée de cartes : id=in.(a,b,c), mêmes colonnes que cardRowUrl. */
export function cardRowsUrl(cardIds: readonly string[]): string {
  const list = cardIds.map((id) => encodeURIComponent(inValue(id))).join(',');
  return `${SUPABASE_ORIGIN}/rest/v1/cards?select=${CARD_COLUMNS}&id=in.(${list})`;
}

/** Extension → page : lire un lot de cartes sur Supabase avec la session du site. */
export type FetchCardsRequest = { source: typeof PAGE_MESSAGE_SOURCE; type: 'fetch-cards-request'; request_id: string; card_ids: string[] };
/**
 * Page → extension : lignes lues (tableau PostgREST), ou erreur. error 'no-session' : la page n'a pas encore vu
 * d'appel Supabase du site, elle n'a donc pas d'en-têtes d'authentification à reprendre.
 */
export type CardsFetchedMessage = {
  source: typeof PAGE_MESSAGE_SOURCE;
  type: 'cards-fetched';
  request_id: string;
  rows: unknown[] | null;
  error: string | null;
};

/** Erreur de CardsFetchedMessage quand la session Supabase du site n'a pas encore été vue. */
export const NO_SUPABASE_SESSION = 'no-session';

export function isFetchCardsRequest(data: unknown): data is FetchCardsRequest {
  const msg = data as Partial<FetchCardsRequest> | null;
  return (
    msg?.source === PAGE_MESSAGE_SOURCE &&
    msg.type === 'fetch-cards-request' &&
    typeof msg.request_id === 'string' &&
    Array.isArray(msg.card_ids) &&
    msg.card_ids.length > 0 &&
    msg.card_ids.every((id) => typeof id === 'string' && !!id)
  );
}

export function isCardsFetchedMessage(data: unknown): data is CardsFetchedMessage {
  const msg = data as Partial<CardsFetchedMessage> | null;
  return msg?.source === PAGE_MESSAGE_SOURCE && msg.type === 'cards-fetched' && typeof msg.request_id === 'string';
}

export function isFetchCardRequest(data: unknown): data is FetchCardRequest {
  const msg = data as Partial<FetchCardRequest> | null;
  return msg?.source === PAGE_MESSAGE_SOURCE && msg.type === 'fetch-card-request' && typeof msg.card_id === 'string' && !!msg.card_id;
}

export function isCardFetchedMessage(data: unknown): data is CardFetchedMessage {
  const msg = data as Partial<CardFetchedMessage> | null;
  return msg?.source === PAGE_MESSAGE_SOURCE && msg.type === 'card-fetched' && typeof msg.card_id === 'string' && 'row' in (msg ?? {});
}

/** En-têtes Supabase du site (apikey, Authorization) à reprendre pour nos propres lectures. */
export function supabaseAuthHeaders(headers: HeadersInit | undefined): Record<string, string> | null {
  if (!headers) return null;
  const entries = headers instanceof Headers ? [...headers.entries()] : Array.isArray(headers) ? headers : Object.entries(headers);
  const out: Record<string, string> = {};
  for (const [name, value] of entries) {
    const key = name.toLowerCase();
    if (key === 'apikey' || key === 'authorization') out[key] = String(value);
  }
  return out.apikey ? out : null;
}

/** Extension → page : poser ou retirer une étiquette sur un exemplaire, avec la session Supabase du site. */
export type TagCopyRequest = {
  source: typeof PAGE_MESSAGE_SOURCE;
  type: 'tag-copy-request';
  request_id: string;
  op: 'add' | 'remove';
  user_card_id: string;
  tag_id: string;
};
/** Page → extension : résultat de la requête Supabase. */
export type TagCopyResult = { source: typeof PAGE_MESSAGE_SOURCE; type: 'tag-copy-result'; request_id: string; ok: boolean; error: string | null; status: number | null; retry_after: string | null };

export function isTagCopyRequest(data: unknown): data is TagCopyRequest {
  const msg = data as Partial<TagCopyRequest> | null;
  return (
    msg?.source === PAGE_MESSAGE_SOURCE &&
    msg.type === 'tag-copy-request' &&
    typeof msg.request_id === 'string' &&
    (msg.op === 'add' || msg.op === 'remove') &&
    typeof msg.user_card_id === 'string' &&
    !!msg.user_card_id &&
    typeof msg.tag_id === 'string' &&
    !!msg.tag_id
  );
}

export function isTagCopyResult(data: unknown): data is TagCopyResult {
  const msg = data as Partial<TagCopyResult> | null;
  return msg?.source === PAGE_MESSAGE_SOURCE && msg.type === 'tag-copy-result' && typeof msg.request_id === 'string';
}

/** Requête PostgREST équivalente à celle du site : POST (ajout) ou DELETE filtré (retrait) sur user_card_tags. */
export function tagCopyRequestInit(
  op: 'add' | 'remove',
  user_card_id: string,
  tag_id: string,
  auth: Record<string, string>,
): { url: string; init: RequestInit } {
  const base = `${SUPABASE_ORIGIN}/rest/v1/user_card_tags`;
  const headers = { ...auth, accept: 'application/json', prefer: 'return=minimal' };
  if (op === 'add') {
    return {
      url: base,
      init: { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ user_card_id, tag_id }) },
    };
  }
  return {
    url: `${base}?user_card_id=eq.${encodeURIComponent(user_card_id)}&tag_id=eq.${encodeURIComponent(tag_id)}`,
    init: { method: 'DELETE', headers },
  };
}

/** Extension → page : ajouter une carte à la liste de souhaits du site, avec la session Supabase du site. */
export type WishlistAddRequest = {
  source: typeof PAGE_MESSAGE_SOURCE;
  type: 'wishlist-add-request';
  request_id: string;
  /** Id du joueur lu dans le cookie ; null : la page le tire du jeton Supabase capturé (champ sub). */
  user_id: string | null;
  card_id: string;
};
/**
 * Page → extension : statut HTTP de la requête (null : pas envoyée ou erreur réseau), Retry-After brut,
 * et l'erreur : NO_SUPABASE_SESSION, WISHLIST_NO_USER, ou message réseau / Supabase.
 */
export type WishlistAddResult = {
  source: typeof PAGE_MESSAGE_SOURCE;
  type: 'wishlist-add-result';
  request_id: string;
  status: number | null;
  retry_after: string | null;
  error: string | null;
};

/** Erreur de WishlistAddResult quand aucun id de joueur n'a pu être lu (ni cookie, ni jeton). */
export const WISHLIST_NO_USER = 'no-user';

export function isWishlistAddRequest(data: unknown): data is WishlistAddRequest {
  const msg = data as Partial<WishlistAddRequest> | null;
  return (
    msg?.source === PAGE_MESSAGE_SOURCE &&
    msg.type === 'wishlist-add-request' &&
    typeof msg.request_id === 'string' &&
    (msg.user_id === null || isUserId(msg.user_id)) &&
    typeof msg.card_id === 'string' &&
    !!msg.card_id
  );
}

export function isWishlistAddResult(data: unknown): data is WishlistAddResult {
  const msg = data as Partial<WishlistAddResult> | null;
  return msg?.source === PAGE_MESSAGE_SOURCE && msg.type === 'wishlist-add-result' && typeof msg.request_id === 'string';
}

/** Requête PostgREST équivalente à celle du site : POST sur wishlist_items, une carte par requête. */
export function wishlistAddRequestInit(user_id: string, card_id: string, auth: Record<string, string>): { url: string; init: RequestInit } {
  return {
    url: `${SUPABASE_ORIGIN}/rest/v1/wishlist_items`,
    init: {
      method: 'POST',
      headers: { ...auth, accept: 'application/json', prefer: 'return=minimal', 'content-type': 'application/json' },
      body: JSON.stringify({ user_id, card_id }),
    },
  };
}

/** Échanges lus par la page (/trades) : la réponse brute est transmise, l'extension la valide. */
export type TradesSeenMessage = {
  source: typeof PAGE_MESSAGE_SOURCE;
  type: 'trades-seen';
  response: unknown;
};

/** GET /api/trades sur le site (comme isTradesApi du legacy : ce chemin exactement). */
export function isTradesRead(method: string | undefined, url: string, origin: string): boolean {
  if ((method ?? 'GET').toUpperCase() !== 'GET') return false;
  try {
    const parsed = new URL(url, origin);
    return parsed.origin === origin && parsed.pathname.replace(/\/$/, '') === '/api/trades';
  } catch {
    return false;
  }
}

export function isTradesSeenMessage(data: unknown): data is TradesSeenMessage {
  const msg = data as Partial<TradesSeenMessage> | null;
  return msg?.source === PAGE_MESSAGE_SOURCE && msg.type === 'trades-seen' && msg.response !== undefined && msg.response !== null;
}

/** Extension → page : renvoyer la dernière réponse de /api/trades lue par la page, s'il y en a une. */
export type TradesReplayRequest = { source: typeof PAGE_MESSAGE_SOURCE; type: 'trades-replay-request' };

export function isTradesReplayRequest(data: unknown): data is TradesReplayRequest {
  const msg = data as Partial<TradesReplayRequest> | null;
  return msg?.source === PAGE_MESSAGE_SOURCE && msg.type === 'trades-replay-request';
}
