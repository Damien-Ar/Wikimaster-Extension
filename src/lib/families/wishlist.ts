import { NotLoggedInError, RATE_LIMIT_WAIT_MS } from '../api/client';
import type { WishlistCard, WishlistPage, WishlistPageOutcome } from '../cards/catalog';
import { MAX_RATE_LIMIT_WAITS, PAGE_GAP_MAX_MS, PAGE_GAP_MIN_MS } from '../collection/loadAll';
import type { WikiMasterDB } from '../db/db';
import { addCardsToFamily, createFamily, ownedCardIds } from './families';
import type { Rarity } from '../db/schemas';
import { NO_SUPABASE_SESSION, WISHLIST_NO_USER } from '../market/siteListing';

/**
 * Synchronisation des familles avec la liste de souhaits du site.
 * Étape 1 : lecture complète de la liste. La boucle tourne dans la fenêtre (script de contenu) ; chaque page est lue
 * et enregistrée par le service worker (fetchPage). Rien n'est gardé en base hormis les cartes (table cards) : le
 * résultat vit dans la fenêtre.
 * Étape 2 : envoi des cartes des familles choisies absentes de la liste, une requête Supabase à la fois, partie
 * de la page (session du site). Rien n'est écrit en base.
 * Étape 3 : cartes de la liste qui ne sont dans aucune famille chargées dans une famille (existante ou nouvelle),
 * par le service worker, sans requête au site.
 */

export type WishlistLoadProgress = {
  /** Pages lues. */
  pages: number;
  /** Cartes distinctes lues jusqu'ici, dans l'ordre du site (tri par rareté). */
  cards: WishlistCard[];
  /** Total annoncé par le site ; null tant qu'inconnu. */
  total: number | null;
  /** Fin d'une pause imposée par le site (ms epoch), sinon null. */
  waitingUntil: number | null;
};

export type WishlistLoadResult = {
  /** Toutes les cartes de la liste : cartes lues, plus les ids de wishlistCardIds jamais lus. */
  card_ids: string[];
  /** Cartes lues, dans l'ordre du site. */
  cards: WishlistCard[];
  /** Ids de wishlistCardIds absents des cartes lues (pas de fiche à afficher). */
  unreadIds: string[];
  total: number | null;
  rarityCounts: Partial<Record<Rarity, number>>;
  /** Cartes de la liste déjà possédées (union des pages). */
  ownedCardIds: string[];
  pages: number;
  /** Lecture arrêtée sur une page vide alors que le site annonçait une suite. */
  stoppedOnEmpty: boolean;
};

export type WishlistLoadDeps = {
  /** Lit et enregistre une page (message cards:wishlist-page en pratique). */
  fetchPage: (page: number) => Promise<WishlistPageOutcome>;
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  onProgress?: (progress: WishlistLoadProgress) => void;
};

export class WishlistAbortedError extends Error {
  constructor() {
    super('Lecture de la liste de souhaits arrêtée.');
    this.name = 'WishlistAbortedError';
  }
}

/** Attente interrompue par l'arrêt (fermeture de la fenêtre). */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new WishlistAbortedError());
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new WishlistAbortedError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Lit toutes les pages de la liste de souhaits, une à la fois, 1 à 2 s d'écart, tant que searchHasMore.
 * Limite du site : pause Retry-After (au moins 2 min), même page relue, 5 pauses de suite au plus.
 * Session absente : NotLoggedInError. Arrêt (signal) : WishlistAbortedError.
 */
export async function loadWishlist(deps: WishlistLoadDeps): Promise<WishlistLoadResult> {
  const { fetchPage, signal, now = Date.now, sleep = abortableSleep, random = Math.random, onProgress } = deps;
  const gap = () => PAGE_GAP_MIN_MS + random() * (PAGE_GAP_MAX_MS - PAGE_GAP_MIN_MS);
  const checkAborted = () => {
    if (signal?.aborted) throw new WishlistAbortedError();
  };

  const cards = new Map<string, WishlistCard>();
  const listed = new Set<string>();
  const owned = new Set<string>();
  let total: number | null = null;
  let rarityCounts: Partial<Record<Rarity, number>> = {};
  let pages = 0;
  let waitingUntil: number | null = null;
  let stoppedOnEmpty = false;
  const report = () => onProgress?.({ pages, cards: [...cards.values()], total, waitingUntil });

  async function fetchWithWaits(page: number): Promise<WishlistPage> {
    for (let waits = 0; ; ) {
      checkAborted();
      const outcome = await fetchPage(page);
      checkAborted();
      if (outcome.status === 'ok') return outcome.page;
      if (outcome.status === 'not-logged-in') throw new NotLoggedInError();
      if (++waits > MAX_RATE_LIMIT_WAITS) throw new Error('Le site limite toujours les requêtes : réessaie plus tard.');
      const waitMs = Math.max(outcome.retryAfterMs, RATE_LIMIT_WAIT_MS);
      waitingUntil = now() + waitMs;
      report();
      await sleep(waitMs, signal);
      waitingUntil = null;
      report();
    }
  }

  for (let page = 0; ; page++) {
    checkAborted();
    if (page > 0) await sleep(gap(), signal);

    const data = await fetchWithWaits(page);
    for (const card of data.cards) if (!cards.has(card.card_id)) cards.set(card.card_id, card);
    for (const id of data.wishlistCardIds) listed.add(id);
    for (const id of data.ownedCardIds) owned.add(id);
    if (data.total !== null) total = data.total;
    if (Object.keys(data.rarityCounts).length) rarityCounts = data.rarityCounts;
    pages += 1;
    report();

    if (!data.hasMore) break;
    // Garde-fou : le site annonce une suite mais la page est vide, on n'irait jamais plus loin.
    if (!data.cards.length) {
      stoppedOnEmpty = true;
      console.warn('[WikiMasters] liste de souhaits : page vide malgré searchHasMore, lecture arrêtée à la page', page);
      break;
    }
  }

  // Contrôle : wishlistCardIds doit correspondre aux cartes lues. En cas d'écart, l'union des deux est retenue.
  const read = new Set(cards.keys());
  const unreadIds = [...listed].filter((id) => !read.has(id));
  const notListed = listed.size ? [...read].filter((id) => !listed.has(id)) : [];
  if (unreadIds.length || notListed.length) {
    console.warn('[WikiMasters] liste de souhaits : cartes lues et wishlistCardIds diffèrent', {
      lues: read.size,
      wishlistCardIds: listed.size,
      absentesDesCartesLues: unreadIds,
      absentesDeWishlistCardIds: notListed,
    });
  }

  return {
    card_ids: [...read, ...unreadIds],
    cards: [...cards.values()],
    unreadIds,
    total,
    rarityCounts,
    ownedCardIds: [...owned],
    pages,
    stoppedOnEmpty,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Étape 2 : envoi des cartes des familles vers la liste de souhaits.

/** Une famille telle que la fenêtre la propose : nom et cartes. */
export type WishlistFamily = { family_id: string; name: string; card_ids: string[] };

export type WishlistFamilies = {
  /** Toutes les familles, par nom. */
  families: WishlistFamily[];
  /** Rareté connue (table cards) des cartes des familles ; absente pour une carte inconnue. */
  rarities: Record<string, Rarity>;
  /** Cartes des familles possédées (au moins un exemplaire dans copies). */
  owned: string[];
};

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'fr');

/** Familles, rareté et possession de leurs cartes, pour la fenêtre de la liste de souhaits (message families:wishlist-families). */
export async function wishlistFamilies(db: WikiMasterDB): Promise<WishlistFamilies> {
  const families = (await db.families.toArray()).sort(byName);
  const ids = [...new Set(families.flatMap((f) => f.card_ids))];
  const cards = await db.cards.bulkGet(ids);
  const rarities: Record<string, Rarity> = {};
  for (const card of cards) if (card) rarities[card.card_id] = card.rarity;
  return {
    families: families.map(({ family_id, name, card_ids }) => ({ family_id, name, card_ids: [...card_ids] })),
    rarities,
    owned: await ownedCardIds(db, ids),
  };
}

/**
 * Cartes à ajouter : union des cartes des familles cochées (ordre des familles puis des cartes, sans doublon),
 * moins celles déjà dans la liste de souhaits, et moins les cartes possédées sauf si includeOwned (case « Inclure
 * les cartes déjà possédées », décochée par défaut). Une carte inconnue de la table cards est gardée (envoyée par son id).
 */
export function cardsToAdd(
  families: readonly Pick<WishlistFamily, 'family_id' | 'card_ids'>[],
  selected: Iterable<string>,
  wishlistIds: Iterable<string>,
  { owned = [], includeOwned = false }: { owned?: Iterable<string>; includeOwned?: boolean } = {},
): string[] {
  const chosen = new Set(selected);
  const seen = new Set(wishlistIds);
  if (!includeOwned) for (const id of owned) seen.add(id);
  const out: string[] = [];
  for (const family of families) {
    if (!chosen.has(family.family_id)) continue;
    for (const id of family.card_ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** Écart entre deux ajouts : 0,5 à 1 s. */
export const ADD_GAP_MIN_MS = 500;
export const ADD_GAP_MAX_MS = 1000;
/** Pause sur 429 sans Retry-After lisible. */
export const ADD_RATE_LIMIT_WAIT_MS = 60_000;
/** Pauses de suite au plus sur la même carte avant d'abandonner. */
export const ADD_MAX_RATE_LIMIT_WAITS = 3;

export const wishlistAddGap = (random: () => number = Math.random) => ADD_GAP_MIN_MS + random() * (ADD_GAP_MAX_MS - ADD_GAP_MIN_MS);

/** Retry-After (secondes ou date HTTP) en ms ; à défaut, 1 min. */
export function retryAfterMs(header: string | null | undefined, now = Date.now()): number {
  const value = String(header ?? '').trim();
  if (!value) return ADD_RATE_LIMIT_WAIT_MS;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds > 0 ? seconds * 1000 : ADD_RATE_LIMIT_WAIT_MS;
  const date = Date.parse(value);
  return Number.isFinite(date) && date > now ? date - now : ADD_RATE_LIMIT_WAIT_MS;
}

/** Réponse de la page à une demande d'ajout (WishlistAddResult sans l'enveloppe du message). */
export type WishlistAddResponse = { status: number | null; retry_after: string | null; error: string | null };

export type WishlistAddKind = 'added' | 'duplicate' | 'session' | 'no-session' | 'no-user' | 'no-answer' | 'rate-limited' | 'failed';

/** Erreur posée par le script de contenu quand la page ne répond pas à une demande d'ajout (hook absent). */
export const WISHLIST_NO_ANSWER = 'no-answer';

/**
 * Classe le résultat d'un ajout : 2xx ajoutée ; 409 déjà dans la liste (contrainte d'unicité) ; 401 / 403 session
 * refusée ; 429 limite ; session Supabase pas encore vue, id du joueur introuvable ou page muette (rien envoyé, ou
 * réponse inconnue) ; le reste (dont erreur réseau) en échec.
 */
export function classifyWishlistAdd(response: WishlistAddResponse): WishlistAddKind {
  if (response.status === null) {
    if (response.error === NO_SUPABASE_SESSION) return 'no-session';
    if (response.error === WISHLIST_NO_USER) return 'no-user';
    if (response.error === WISHLIST_NO_ANSWER) return 'no-answer';
    return 'failed';
  }
  if (response.status >= 200 && response.status < 300) return 'added';
  if (response.status === 409) return 'duplicate';
  if (response.status === 401 || response.status === 403) return 'session';
  if (response.status === 429) return 'rate-limited';
  return 'failed';
}

/** Messages d'arrêt de l'envoi. */
export const WISHLIST_STOP_MESSAGES = {
  'no-session':
    'L’extension n’a pas encore vu ta session du site. Ouvre le détail d’une carte dans Collection, reviens sur Familles sans recharger la page, puis réessaie.',
  'no-user': 'Id du joueur introuvable (cookie de session illisible) : recharge la page puis réessaie.',
  session: 'Session du site refusée par Supabase : recharge la page (en restant connecté) puis réessaie.',
  'no-answer': 'La page n’a pas répondu : recharge-la puis réessaie.',
  'rate-limited': 'Le site limite toujours les requêtes : réessaie plus tard.',
} as const;

export type WishlistStopReason = keyof typeof WISHLIST_STOP_MESSAGES;

export type WishlistSendProgress = {
  /** Cartes traitées (ajoutées, déjà présentes ou en échec). */
  done: number;
  total: number;
  added: number;
  duplicates: number;
  failed: number;
  /** Fin d'une pause imposée par le site (ms epoch), sinon null. */
  waitingUntil: number | null;
};

export type WishlistSendResult = {
  added: string[];
  /** Déjà dans la liste du site (409). */
  duplicates: string[];
  failed: string[];
  /** Raison de l'arrêt avant la fin, sinon null. */
  stopped: WishlistStopReason | null;
  /** Cartes non traitées (arrêt avant la fin). */
  remaining: string[];
};

export type WishlistSendDeps = {
  card_ids: readonly string[];
  /** Demande l'ajout d'une carte (requête partie de la page en pratique). */
  add: (card_id: string) => Promise<WishlistAddResponse>;
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  onProgress?: (progress: WishlistSendProgress) => void;
};

/**
 * Envoie les cartes une à une, 0,5 à 1 s d'écart. 409 : déjà présente, on continue ; autre erreur : en échec, on
 * continue. 429 : pause Retry-After (1 min à défaut) puis même carte, 3 pauses de suite au plus. Session refusée,
 * absente, id du joueur introuvable ou page muette : arrêt. Arrêt (signal, fermeture de la fenêtre) : WishlistAbortedError, plus
 * aucune requête.
 */
export async function sendToWishlist(deps: WishlistSendDeps): Promise<WishlistSendResult> {
  const { card_ids, add, signal, now = Date.now, sleep = abortableSleep, random = Math.random, onProgress } = deps;
  const checkAborted = () => {
    if (signal?.aborted) throw new WishlistAbortedError();
  };
  const added: string[] = [];
  const duplicates: string[] = [];
  const failed: string[] = [];
  let waitingUntil: number | null = null;
  const report = () =>
    onProgress?.({
      done: added.length + duplicates.length + failed.length,
      total: card_ids.length,
      added: added.length,
      duplicates: duplicates.length,
      failed: failed.length,
      waitingUntil,
    });
  const stop = (reason: WishlistStopReason, index: number): WishlistSendResult => ({
    added,
    duplicates,
    failed,
    stopped: reason,
    remaining: card_ids.slice(index),
  });

  report();
  for (const [index, card_id] of card_ids.entries()) {
    checkAborted();
    if (index > 0) await sleep(wishlistAddGap(random), signal);
    for (let waits = 0; ; ) {
      checkAborted();
      const response = await add(card_id);
      checkAborted();
      const kind = classifyWishlistAdd(response);
      if (kind === 'added') added.push(card_id);
      else if (kind === 'duplicate') duplicates.push(card_id);
      else if (kind === 'failed') failed.push(card_id);
      else if (kind === 'rate-limited') {
        if (++waits > ADD_MAX_RATE_LIMIT_WAITS) return stop('rate-limited', index);
        const waitMs = retryAfterMs(response.retry_after, now());
        waitingUntil = now() + waitMs;
        report();
        await sleep(waitMs, signal);
        waitingUntil = null;
        report();
        continue;
      } else return stop(kind, index);
      break;
    }
    report();
  }
  return { added, duplicates, failed, stopped: null, remaining: [] };
}

/**
 * Liste en mémoire après l'envoi : les cartes ajoutées et celles déjà présentes sur le site rejoignent card_ids ;
 * total et rarityCounts (rareté connue de la table cards) ne comptent que les ajoutées.
 */
export function withAddedCards(
  result: WishlistLoadResult,
  send: Pick<WishlistSendResult, 'added' | 'duplicates'>,
  rarities: Readonly<Record<string, Rarity>>,
): WishlistLoadResult {
  const known = new Set(result.card_ids);
  const fresh = send.added.filter((id) => !known.has(id));
  const joined = [...fresh, ...send.duplicates.filter((id) => !known.has(id) && !fresh.includes(id))];
  if (!joined.length) return result;
  const rarityCounts = { ...result.rarityCounts };
  for (const id of fresh) {
    const rarity = rarities[id];
    if (rarity) rarityCounts[rarity] = (rarityCounts[rarity] ?? 0) + 1;
  }
  return {
    ...result,
    card_ids: [...result.card_ids, ...joined],
    total: result.total === null ? null : result.total + fresh.length,
    rarityCounts,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Étape 3 : cartes de la liste de souhaits chargées dans une famille.

/** Nom proposé pour la nouvelle famille. */
export const WISHLIST_FAMILY_DEFAULT_NAME = 'Liste de souhaits';

/** Cartes de la liste (ordre de la liste, sans doublon) qui ne sont dans aucune famille. Pas de tri sur la possession. */
export function cardsOutsideFamilies(wishlistIds: Iterable<string>, families: readonly Pick<WishlistFamily, 'card_ids'>[]): string[] {
  const inFamilies = new Set(families.flatMap((f) => f.card_ids));
  const out: string[] = [];
  for (const id of wishlistIds) {
    if (inFamilies.has(id)) continue;
    inFamilies.add(id);
    out.push(id);
  }
  return out;
}

/** Famille qui reçoit les cartes : une famille existante, ou une nouvelle à créer avec ce nom. */
export type WishlistFamilyTarget = { family_id: string } | { name: string };

export type WishlistIntoFamilyResult = {
  /** Famille remplie ; null : rien à charger, aucune famille créée. */
  family_id: string | null;
  name: string;
  created: boolean;
  added: number;
};

/**
 * Charge dans une famille les cartes de la liste de souhaits qui ne sont dans aucune famille, recalculées ici (au
 * clic) pour ne pas partir d'un état périmé. Famille existante : cartes ajoutées sans doublon, nom et image intacts.
 * Nouvelle famille : créée seulement s'il y a des cartes à charger. Seules les cartes connues de cards sont ajoutées
 * (règle d'addCardsToFamily). Tout se fait dans une transaction.
 */
export function loadWishlistIntoFamily(
  db: WikiMasterDB,
  wishlistIds: readonly string[],
  target: WishlistFamilyTarget,
  now = Date.now(),
): Promise<WishlistIntoFamilyResult> {
  return db.transaction('rw', db.families, db.cards, async () => {
    const existing = 'family_id' in target ? await db.families.get(target.family_id) : null;
    if ('family_id' in target && !existing) throw new Error('Cette famille n’existe plus.');
    const outside = cardsOutsideFamilies(wishlistIds, await db.families.toArray());
    const known = new Set((await db.cards.bulkGet(outside)).flatMap((card) => (card ? [card.card_id] : [])));
    const ids = outside.filter((id) => known.has(id));
    if (existing) {
      const added = ids.length ? await addCardsToFamily(db, existing.family_id, ids, now) : 0;
      return { family_id: existing.family_id, name: existing.name, created: false, added };
    }
    const name = 'name' in target ? target.name : WISHLIST_FAMILY_DEFAULT_NAME;
    if (!ids.length) return { family_id: null, name, created: false, added: 0 };
    const family = await createFamily(db, name, { now });
    const added = await addCardsToFamily(db, family.family_id, ids, now);
    return { family_id: family.family_id, name: family.name, created: true, added };
  });
}
