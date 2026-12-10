import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotLoggedInError } from '../src/lib/api/client';
import { parseWishlistPage, readWishlistPage, wishlistPath, type WishlistPage, type WishlistPageOutcome } from '../src/lib/cards/catalog';
import { createDb, type WikiMasterDB } from '../src/lib/db';
import {
  cardsOutsideFamilies,
  cardsToAdd,
  classifyWishlistAdd,
  loadWishlist,
  loadWishlistIntoFamily,
  retryAfterMs,
  sendToWishlist,
  WISHLIST_FAMILY_DEFAULT_NAME,
  WISHLIST_NO_ANSWER,
  WishlistAbortedError,
  wishlistAddGap,
  wishlistFamilies,
  withAddedCards,
} from '../src/lib/families/wishlist';
import { parseUserIdFromCookies, userIdFromAuthorization } from '../src/lib/api/user';
import {
  isWishlistAddRequest,
  isWishlistAddResult,
  NO_SUPABASE_SESSION,
  PAGE_MESSAGE_SOURCE,
  WISHLIST_NO_USER,
  wishlistAddRequestInit,
} from '../src/lib/market/siteListing';
import page0 from './fixtures/wishlist-page.json';

const NOW = Date.parse('2026-12-10T08:00:00Z');
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

/** Page de liste de souhaits minimale pour la boucle. */
const page = (n: number, ids: string[], more: boolean, extra: Partial<WishlistPage> = {}): WishlistPageOutcome => ({
  status: 'ok',
  page: {
    page: n,
    cards: ids.map((id) => ({ card_id: id, name: id, rarity: 'R', image_url: null, hide_image: false })),
    hasMore: more,
    total: 4,
    rarityCounts: { R: 4 },
    ownedCardIds: [],
    wishlistCardIds: [],
    ...extra,
  },
});

describe('liste de souhaits : page du site', () => {
  it('construit l’adresse : tri par rareté, wishlist=1, sans q ni rareté', () => {
    expect(wishlistPath(0)).toBe('/api/cards?page=0&sort=rarity&wishlist=1');
    expect(wishlistPath(3)).toBe('/api/cards?page=3&sort=rarity&wishlist=1');
  });

  it('lit cartes, total, rarityCounts, ownedCardIds et wishlistCardIds ; ignore le reste', () => {
    const parsed = parseWishlistPage(page0, 0, NOW);
    expect(parsed.hasMore).toBe(false);
    expect(parsed.total).toBe(3);
    expect(parsed.rarityCounts).toEqual({ C: 1, SR: 1, UR: 1 }); // XX inconnue : ignorée
    expect(parsed.ownedCardIds).toEqual(['card-c-3']);
    expect(parsed.wishlistCardIds).toEqual(['card-ur-1', 'card-sr-2', 'card-c-3']);
    expect(parsed.cards).toEqual([
      { card_id: 'card-ur-1', name: 'Tour Eiffel', rarity: 'UR', image_url: 'https://img.test/card-ur-1.jpg', hide_image: false },
      { card_id: 'card-sr-2', name: 'Victor Hugo', rarity: 'SR', image_url: null, hide_image: true },
      { card_id: 'card-c-3', name: 'Brest', rarity: 'C', image_url: 'https://img.test/card-c-3.jpg', hide_image: false },
    ]);
    expect(parsed.records[0]).toEqual({
      card_id: 'card-ur-1',
      name: 'Tour Eiffel',
      rarity: 'UR',
      image_url: 'https://img.test/card-ur-1.jpg',
      hide_image: false,
      wikipedia_url: 'https://fr.wikipedia.org/wiki/Tour_Eiffel',
      category: 'Monument',
      atk: 812,
      def: 640,
      updated_at: NOW,
    });
  });

  it('tolère une réponse incomplète', () => {
    const parsed = parseWishlistPage({ cards: [{ id: 'x' }], total: 'beaucoup', rarityCounts: null, ownedCardIds: 'non', wishlistCardIds: [1, 'a', ''] }, 2, NOW);
    expect(parsed).toMatchObject({ page: 2, cards: [], hasMore: false, total: null, rarityCounts: {}, ownedCardIds: [], wishlistCardIds: ['a'] });
    expect(parseWishlistPage(null, 0, NOW).cards).toEqual([]);
  });

  describe('lecture par le service worker', () => {
    let db: WikiMasterDB;
    beforeEach(async () => {
      db = createDb(`test-${crypto.randomUUID()}`);
      await db.open();
    });
    afterEach(async () => {
      await db.delete();
    });

    it('enregistre les cartes lues dans cards en écrasant la fiche connue', async () => {
      await db.cards.put({
        card_id: 'card-c-3',
        name: 'Ancien nom',
        rarity: 'C',
        image_url: null,
        hide_image: false,
        wikipedia_url: null,
        category: null,
        atk: null,
        def: null,
        updated_at: 1,
      });
      let url = '';
      const outcome = await readWishlistPage(db, 1, {
        now: NOW,
        fetchImpl: async (input) => {
          url = input;
          return json(page0);
        },
      });
      expect(url).toBe('https://www.wiki-masters.com/api/cards?page=1&sort=rarity&wishlist=1');
      expect(outcome.status).toBe('ok');
      expect(await db.cards.count()).toBe(3);
      expect(await db.cards.get('card-c-3')).toMatchObject({ name: 'Brest', wikipedia_url: 'https://fr.wikipedia.org/wiki/Brest', updated_at: NOW });
      expect(await db.cards.get('card-sr-2')).toMatchObject({ hide_image: true, category: 'Personnalité', atk: 400, def: 380 });
    });

    it('rend la limite du site et l’absence de session comme réponses', async () => {
      expect(await readWishlistPage(db, 0, { fetchImpl: async () => json({}, 429, { 'retry-after': '30' }) })).toEqual({
        status: 'rate-limited',
        retryAfterMs: 30_000,
      });
      expect(await readWishlistPage(db, 0, { fetchImpl: async () => json({ code: 'automation_limit' }, 403) })).toEqual({
        status: 'rate-limited',
        retryAfterMs: 120_000,
      });
      expect(await readWishlistPage(db, 0, { fetchImpl: async () => json({}, 401) })).toEqual({ status: 'not-logged-in' });
      await expect(readWishlistPage(db, 0, { fetchImpl: async () => json({}, 500) })).rejects.toThrow('HTTP 500');
      expect(await db.cards.count()).toBe(0);
    });
  });
});

describe('liste de souhaits : lecture complète', () => {
  let sleeps: number[];
  const sleep = async (ms: number) => {
    sleeps.push(ms);
  };
  beforeEach(() => {
    sleeps = [];
  });

  it('enchaîne les pages tant que searchHasMore, avec 1 à 2 s d’écart', async () => {
    const asked: number[] = [];
    const progress: number[] = [];
    const result = await loadWishlist({
      sleep,
      random: () => 0.5,
      fetchPage: async (n) => {
        asked.push(n);
        return [
          page(0, ['a', 'b'], true, { ownedCardIds: ['a'] }),
          page(1, ['c', 'b'], true),
          page(2, ['d'], false, { ownedCardIds: ['d'], rarityCounts: { R: 3, UR: 1 } }),
        ][n]!;
      },
      onProgress: (p) => progress.push(p.cards.length),
    });
    expect(asked).toEqual([0, 1, 2]);
    expect(sleeps).toEqual([1500, 1500]);
    expect(progress).toEqual([2, 3, 4]);
    expect(result).toMatchObject({
      card_ids: ['a', 'b', 'c', 'd'],
      unreadIds: [],
      total: 4,
      rarityCounts: { R: 3, UR: 1 },
      ownedCardIds: ['a', 'd'],
      pages: 3,
      stoppedOnEmpty: false,
    });
    expect(result.cards.map((c) => c.card_id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('retient l’union avec wishlistCardIds et signale l’écart en console', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await loadWishlist({
      sleep,
      fetchPage: async () => page(0, ['a', 'b'], false, { wishlistCardIds: ['a', 'z'] }),
    });
    expect(result.card_ids).toEqual(['a', 'b', 'z']);
    expect(result.unreadIds).toEqual(['z']);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('pas d’avertissement quand wishlistCardIds correspond', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await loadWishlist({ sleep, fetchPage: async () => page(0, ['a', 'b'], false, { wishlistCardIds: ['b', 'a'] }) });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('s’arrête sur une page vide malgré searchHasMore', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchPage = vi.fn(async (n: number) => (n === 0 ? page(0, ['a'], true) : page(n, [], true)));
    const result = await loadWishlist({ sleep, fetchPage });
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ pages: 2, stoppedOnEmpty: true, card_ids: ['a'] });
    warn.mockRestore();
  });

  it('pause sur limite du site (Retry-After, au moins 2 min) puis relit la même page', async () => {
    const outcomes: WishlistPageOutcome[] = [
      page(0, ['a'], true),
      { status: 'rate-limited', retryAfterMs: 5_000 },
      { status: 'rate-limited', retryAfterMs: 300_000 },
      page(1, ['b'], false),
    ];
    const asked: number[] = [];
    const waits: (number | null)[] = [];
    const result = await loadWishlist({
      sleep,
      random: () => 0,
      now: () => NOW,
      fetchPage: async (n) => (asked.push(n), outcomes.shift()!),
      onProgress: (p) => waits.push(p.waitingUntil),
    });
    expect(asked).toEqual([0, 1, 1, 1]);
    expect(sleeps).toEqual([1000, 120_000, 300_000]);
    expect(waits).toEqual([null, NOW + 120_000, null, NOW + 300_000, null, null]);
    expect(result.card_ids).toEqual(['a', 'b']);
  });

  it('abandonne après 5 pauses de suite', async () => {
    await expect(loadWishlist({ sleep, fetchPage: async () => ({ status: 'rate-limited', retryAfterMs: 0 }) })).rejects.toThrow(
      'limite toujours',
    );
    expect(sleeps).toHaveLength(5);
  });

  it('session absente : message de connexion', async () => {
    await expect(loadWishlist({ sleep, fetchPage: async () => ({ status: 'not-logged-in' }) })).rejects.toBeInstanceOf(NotLoggedInError);
  });

  it('s’arrête quand la fenêtre est fermée, sans lire la page suivante', async () => {
    const controller = new AbortController();
    const fetchPage = vi.fn(async (n: number) => {
      if (n === 0) controller.abort();
      return page(n, ['a'], true);
    });
    await expect(loadWishlist({ sleep, signal: controller.signal, fetchPage })).rejects.toBeInstanceOf(WishlistAbortedError);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('l’arrêt interrompt une pause en cours', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const run = loadWishlist({
        signal: controller.signal,
        fetchPage: async () => ({ status: 'rate-limited', retryAfterMs: 0 }),
      });
      const settled = expect(run).rejects.toBeInstanceOf(WishlistAbortedError);
      await vi.advanceTimersByTimeAsync(1000);
      controller.abort();
      await settled;
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Étape 2 : envoi des cartes des familles vers la liste de souhaits.

const USER = '5d1674d4-7696-4a1c-8931-91853b83f03a';
const CARD = '877a67fd-9090-4498-be16-789d042dc65e';
const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const jwt = (payload: unknown) => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(payload)}.signature`;

describe('liste de souhaits : cartes à ajouter', () => {
  const families = [
    { family_id: 'f1', name: 'Villes', card_ids: ['a', 'b', 'c'] },
    { family_id: 'f2', name: 'Fleuves', card_ids: ['c', 'd', 'a', 'e'] },
    { family_id: 'f3', name: 'Rois', card_ids: ['x', 'y'] },
  ];

  it('union des familles cochées, sans doublon, dans l’ordre des familles', () => {
    expect(cardsToAdd(families, ['f1', 'f2'], [])).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('retire les cartes déjà dans la liste', () => {
    expect(cardsToAdd(families, ['f1', 'f2'], ['b', 'e', 'zz'])).toEqual(['a', 'c', 'd']);
  });

  it('ignore les familles non cochées ; rien de coché, rien à ajouter', () => {
    expect(cardsToAdd(families, new Set(['f3']), ['y'])).toEqual(['x']);
    expect(cardsToAdd(families, [], [])).toEqual([]);
    expect(cardsToAdd(families, ['inconnue'], [])).toEqual([]);
  });

  it('cartes possédées : exclues par défaut, ajoutées si la case est cochée', () => {
    const owned = ['b', 'd'];
    expect(cardsToAdd(families, ['f1', 'f2'], ['e'], { owned })).toEqual(['a', 'c']);
    expect(cardsToAdd(families, ['f1', 'f2'], ['e'], { owned, includeOwned: false })).toEqual(['a', 'c']);
    expect(cardsToAdd(families, ['f1', 'f2'], ['e'], { owned, includeOwned: true })).toEqual(['a', 'b', 'c', 'd']);
  });

  describe('familles lues par le service worker', () => {
    let db: WikiMasterDB;
    beforeEach(async () => {
      db = createDb(`test-${crypto.randomUUID()}`);
      await db.open();
    });
    afterEach(async () => {
      await db.delete();
    });

    it('rend les familles par nom, la rareté des cartes connues (carte inconnue gardée sans rareté) et les possédées', async () => {
      const base = { cover_card_id: null, created_at: 1, updated_at: 1 };
      await db.families.bulkPut([
        { family_id: 'f1', name: 'Villes', card_ids: ['a', 'inconnue'], ...base },
        { family_id: 'f2', name: 'Abbayes', card_ids: ['a'], ...base },
      ]);
      await db.cards.put({ card_id: 'a', name: 'A', rarity: 'SR', image_url: null, hide_image: false, wikipedia_url: null, category: null, atk: null, def: null, updated_at: 1 });
      await db.copies.bulkPut([
        { copy_id: 'c1', card_id: 'a', rarity: 'SR', shiny: false, starred: false, added_at: 1, tags: [] },
        { copy_id: 'c2', card_id: 'a', rarity: 'R', shiny: true, starred: false, added_at: 2, tags: [] },
        { copy_id: 'c3', card_id: 'hors-famille', rarity: 'R', shiny: false, starred: false, added_at: 3, tags: [] },
      ]);
      const found = await wishlistFamilies(db);
      expect(found.families).toEqual([
        { family_id: 'f2', name: 'Abbayes', card_ids: ['a'] },
        { family_id: 'f1', name: 'Villes', card_ids: ['a', 'inconnue'] },
      ]);
      expect(found.rarities).toEqual({ a: 'SR' });
      expect(found.owned).toEqual(['a']);
      // Case décochée (défaut) : la carte possédée n'est pas envoyée ; cochée : elle l'est.
      expect(cardsToAdd(found.families, ['f1'], [], { owned: found.owned })).toEqual(['inconnue']);
      expect(cardsToAdd(found.families, ['f1'], [], { owned: found.owned, includeOwned: true })).toEqual(['a', 'inconnue']);
    });
  });
});

describe('liste de souhaits : requête et messages de page', () => {
  it('construit le POST sur wishlist_items avec la session du site', () => {
    const { url, init } = wishlistAddRequestInit(USER, CARD, { apikey: 'clé', authorization: 'Bearer jeton' });
    expect(url).toBe('https://cyrxjeppjqsxxjayfrur.supabase.co/rest/v1/wishlist_items');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      apikey: 'clé',
      authorization: 'Bearer jeton',
      accept: 'application/json',
      prefer: 'return=minimal',
      'content-type': 'application/json',
    });
    expect(JSON.parse(String(init.body))).toEqual({ user_id: USER, card_id: CARD });
  });

  it('n’accepte que des demandes d’ajout bien formées', () => {
    const ok = { source: PAGE_MESSAGE_SOURCE, type: 'wishlist-add-request', request_id: 'r1', user_id: USER, card_id: CARD };
    expect(isWishlistAddRequest(ok)).toBe(true);
    expect(isWishlistAddRequest({ ...ok, user_id: null })).toBe(true);
    expect(isWishlistAddRequest({ ...ok, user_id: 'pas-un-uuid' })).toBe(false);
    expect(isWishlistAddRequest({ ...ok, user_id: undefined })).toBe(false);
    expect(isWishlistAddRequest({ ...ok, card_id: '' })).toBe(false);
    expect(isWishlistAddRequest({ ...ok, source: 'autre' })).toBe(false);
    expect(isWishlistAddRequest({ ...ok, type: 'tag-copy-request' })).toBe(false);
    expect(isWishlistAddRequest({ ...ok, request_id: 3 })).toBe(false);
    expect(isWishlistAddRequest(null)).toBe(false);
  });

  it('reconnaît les réponses de la page', () => {
    const answer = { source: PAGE_MESSAGE_SOURCE, type: 'wishlist-add-result', request_id: 'r1', status: 201, retry_after: null, error: null };
    expect(isWishlistAddResult(answer)).toBe(true);
    expect(isWishlistAddResult({ ...answer, type: 'tag-copy-result' })).toBe(false);
    expect(isWishlistAddResult({ ...answer, request_id: undefined })).toBe(false);
  });
});

describe('liste de souhaits : classement d’un ajout', () => {
  const r = (status: number | null, error: string | null = null) => ({ status, retry_after: null, error });

  it('201 ajoutée, 409 déjà présente, 401 / 403 session, 429 limite, 500 échec', () => {
    expect(classifyWishlistAdd(r(201))).toBe('added');
    expect(classifyWishlistAdd(r(204))).toBe('added');
    expect(classifyWishlistAdd(r(409, 'duplicate key'))).toBe('duplicate');
    expect(classifyWishlistAdd(r(401, 'JWT expired'))).toBe('session');
    expect(classifyWishlistAdd(r(403))).toBe('session');
    expect(classifyWishlistAdd(r(429))).toBe('rate-limited');
    expect(classifyWishlistAdd(r(500))).toBe('failed');
    expect(classifyWishlistAdd(r(400))).toBe('failed');
  });

  it('rien envoyé : session pas vue, id introuvable, page muette ; erreur réseau en échec', () => {
    expect(classifyWishlistAdd(r(null, NO_SUPABASE_SESSION))).toBe('no-session');
    expect(classifyWishlistAdd(r(null, WISHLIST_NO_USER))).toBe('no-user');
    expect(classifyWishlistAdd(r(null, WISHLIST_NO_ANSWER))).toBe('no-answer');
    expect(classifyWishlistAdd(r(null, 'Failed to fetch'))).toBe('failed');
  });

  it('Retry-After en secondes ou en date ; 1 min à défaut', () => {
    expect(retryAfterMs('30')).toBe(30_000);
    expect(retryAfterMs(null)).toBe(60_000);
    expect(retryAfterMs('0')).toBe(60_000);
    expect(retryAfterMs('n’importe quoi', NOW)).toBe(60_000);
    expect(retryAfterMs(new Date(NOW + 90_000).toUTCString(), NOW)).toBe(90_000);
  });

  it('écart de 0,5 à 1 s entre deux ajouts', () => {
    expect(wishlistAddGap(() => 0)).toBe(500);
    expect(wishlistAddGap(() => 0.999)).toBeCloseTo(999.5);
  });
});

describe('liste de souhaits : id du joueur', () => {
  it('lit user.id dans le cookie de session (base64)', () => {
    const value = `base64-${Buffer.from(JSON.stringify({ user: { id: USER }, access_token: 'secret' })).toString('base64url')}`;
    expect(parseUserIdFromCookies(`theme=dark; sb-cyrxjeppjqsxxjayfrur-auth-token=${value}`)).toBe(USER);
    expect(parseUserIdFromCookies('theme=dark')).toBeNull();
  });

  it('secours : sub du jeton Authorization, uuid seulement', () => {
    expect(userIdFromAuthorization(`Bearer ${jwt({ sub: USER, role: 'authenticated' })}`)).toBe(USER);
    expect(userIdFromAuthorization(jwt({ sub: USER }))).toBe(USER);
    expect(userIdFromAuthorization(`Bearer ${jwt({ role: 'anon', iss: 'supabase' })}`)).toBeNull();
    expect(userIdFromAuthorization(`Bearer ${jwt({ sub: 'pas-un-uuid' })}`)).toBeNull();
    expect(userIdFromAuthorization(`Bearer ${jwt({ sub: 42 })}`)).toBeNull();
    expect(userIdFromAuthorization('Bearer pas.du.json')).toBeNull();
    expect(userIdFromAuthorization('Bearer un-seul-morceau')).toBeNull();
    expect(userIdFromAuthorization(undefined)).toBeNull();
  });
});

describe('liste de souhaits : envoi', () => {
  const ok = { status: 201, retry_after: null, error: null };
  const sleepSpy = () => vi.fn(async (_ms: number, _signal?: AbortSignal) => {});

  it('une requête à la fois, 0,5 à 1 s d’écart, et compte ajoutées / déjà présentes / en échec', async () => {
    const sleep = sleepSpy();
    const statuses: Record<string, number> = { a: 201, b: 409, c: 500, d: 201 };
    let inFlight = 0;
    const add = vi.fn(async (id: string) => {
      inFlight += 1;
      expect(inFlight).toBe(1);
      await Promise.resolve();
      inFlight -= 1;
      return { status: statuses[id] ?? 201, retry_after: null, error: null };
    });
    const onProgress = vi.fn();
    const result = await sendToWishlist({ card_ids: ['a', 'b', 'c', 'd'], add, sleep, random: () => 0.5, onProgress });
    expect(add.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'c', 'd']);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([750, 750, 750]);
    expect(result).toEqual({ added: ['a', 'd'], duplicates: ['b'], failed: ['c'], stopped: null, remaining: [] });
    expect(onProgress).toHaveBeenLastCalledWith({ done: 4, total: 4, added: 2, duplicates: 1, failed: 1, waitingUntil: null });
  });

  it('429 : pause Retry-After puis même carte ; abandon après 3 pauses de suite', async () => {
    const sleep = sleepSpy();
    const add = vi
      .fn()
      .mockResolvedValueOnce({ status: 429, retry_after: '5', error: null })
      .mockResolvedValueOnce(ok)
      .mockResolvedValue({ status: 429, retry_after: null, error: null });
    const result = await sendToWishlist({ card_ids: ['a', 'b', 'c'], add, sleep, random: () => 0, now: () => NOW });
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([5_000, 500, 60_000, 60_000, 60_000]);
    expect(add).toHaveBeenCalledTimes(6);
    expect(result).toEqual({ added: ['a'], duplicates: [], failed: [], stopped: 'rate-limited', remaining: ['b', 'c'] });
  });

  it('401 / 403 : arrêt, aucune autre requête', async () => {
    const add = vi.fn().mockResolvedValueOnce(ok).mockResolvedValue({ status: 401, retry_after: null, error: 'JWT expired' });
    const result = await sendToWishlist({ card_ids: ['a', 'b', 'c'], add, sleep: sleepSpy() });
    expect(add).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ added: ['a'], stopped: 'session', remaining: ['b', 'c'] });
  });

  it('session pas vue ou id introuvable : arrêt dès la première carte, rien d’ajouté', async () => {
    for (const [error, reason] of [
      [NO_SUPABASE_SESSION, 'no-session'],
      [WISHLIST_NO_USER, 'no-user'],
    ] as const) {
      const add = vi.fn().mockResolvedValue({ status: null, retry_after: null, error });
      const result = await sendToWishlist({ card_ids: ['a', 'b'], add, sleep: sleepSpy() });
      expect(add).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ added: [], duplicates: [], failed: [], stopped: reason, remaining: ['a', 'b'] });
    }
  });

  it('fermeture de la fenêtre : plus aucune requête', async () => {
    const controller = new AbortController();
    const add = vi.fn(async () => {
      controller.abort();
      return ok;
    });
    await expect(sendToWishlist({ card_ids: ['a', 'b', 'c'], add, signal: controller.signal })).rejects.toBeInstanceOf(WishlistAbortedError);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('pause interrompue par la fermeture : la carte n’est pas redemandée', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const add = vi.fn().mockResolvedValue({ status: 429, retry_after: '60', error: null });
      const sending = sendToWishlist({ card_ids: ['a'], add, signal: controller.signal });
      const check = expect(sending).rejects.toBeInstanceOf(WishlistAbortedError);
      await vi.advanceTimersByTimeAsync(1_000);
      controller.abort();
      await check;
      await vi.advanceTimersByTimeAsync(120_000);
      expect(add).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('les cartes envoyées rejoignent la liste en mémoire (résumé et cartes à ajouter à jour)', () => {
    const before = {
      card_ids: ['w1'],
      cards: [],
      unreadIds: [],
      total: 1,
      rarityCounts: { R: 1 },
      ownedCardIds: [],
      pages: 1,
      stoppedOnEmpty: false,
    };
    const after = withAddedCards(before, { added: ['a', 'b', 'w1'], duplicates: ['c'] }, { a: 'R', c: 'L' });
    expect(after.card_ids).toEqual(['w1', 'a', 'b', 'c']);
    expect(after.total).toBe(3);
    expect(after.rarityCounts).toEqual({ R: 2 }); // b : rareté inconnue ; c : déjà comptée par le site
    expect(cardsToAdd([{ family_id: 'f', card_ids: ['a', 'b', 'c', 'd'] }], ['f'], after.card_ids)).toEqual(['d']);
    expect(withAddedCards(before, { added: [], duplicates: [] }, {})).toBe(before);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Étape 3 : cartes de la liste de souhaits chargées dans une famille.

describe('liste de souhaits : cartes hors familles', () => {
  it('garde les cartes de la liste qui ne sont dans aucune famille, dans l’ordre de la liste, sans doublon', () => {
    const families = [{ card_ids: ['a', 'b'] }, { card_ids: ['c'] }];
    expect(cardsOutsideFamilies(['x', 'a', 'y', 'c', 'x', 'z'], families)).toEqual(['x', 'y', 'z']);
    expect(cardsOutsideFamilies(['a', 'c'], families)).toEqual([]);
    expect(cardsOutsideFamilies(['a'], [])).toEqual(['a']);
  });

  it('ne trie pas sur la possession', () => {
    // Aucune notion de possession dans le calcul : une carte possédée hors famille est gardée.
    expect(cardsOutsideFamilies(['possedee', 'autre'], [{ card_ids: ['autre'] }])).toEqual(['possedee']);
  });
});

describe('liste de souhaits : chargement dans une famille (service worker)', () => {
  let db: WikiMasterDB;
  const NOW2 = Date.parse('2026-12-10T09:00:00Z');
  const base = { cover_card_id: null, created_at: 1, updated_at: 1 };
  const card = (card_id: string) => ({
    card_id,
    name: card_id,
    rarity: 'R' as const,
    image_url: null,
    hide_image: false,
    wikipedia_url: null,
    category: null,
    atk: null,
    def: null,
    updated_at: 1,
  });

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    await db.cards.bulkPut(['a', 'b', 'c', 'd', 'e'].map(card));
    await db.families.bulkPut([
      { family_id: 'f1', name: 'Villes', card_ids: ['a'], ...base, cover_card_id: 'a' },
      { family_id: 'f2', name: 'Fleuves', card_ids: ['b'], ...base },
    ]);
  });
  afterEach(async () => {
    await db.delete();
  });

  it('famille existante : ajoute les cartes hors familles sans doublon, nom et image intacts', async () => {
    const result = await loadWishlistIntoFamily(db, ['a', 'b', 'c', 'd', 'c'], { family_id: 'f1' }, NOW2);
    expect(result).toEqual({ family_id: 'f1', name: 'Villes', created: false, added: 2 });
    const f1 = await db.families.get('f1');
    expect(f1).toMatchObject({ name: 'Villes', cover_card_id: 'a', card_ids: ['a', 'c', 'd'], updated_at: NOW2 });
    expect((await db.families.get('f2'))?.card_ids).toEqual(['b']);
    // Deuxième clic : plus rien hors famille, rien n'est ajouté ni modifié.
    expect(await loadWishlistIntoFamily(db, ['a', 'b', 'c', 'd'], { family_id: 'f1' }, NOW2 + 1)).toMatchObject({ added: 0 });
    expect((await db.families.get('f1'))?.updated_at).toBe(NOW2);
  });

  it('recalcule « dans aucune famille » au clic (état périmé côté fenêtre)', async () => {
    await db.families.update('f2', { card_ids: ['b', 'c'] });
    const result = await loadWishlistIntoFamily(db, ['c', 'd'], { family_id: 'f1' }, NOW2);
    expect(result.added).toBe(1);
    expect((await db.families.get('f1'))?.card_ids).toEqual(['a', 'd']);
  });

  it('nouvelle famille : créée avec les cartes hors familles ; carte inconnue de cards ignorée', async () => {
    const result = await loadWishlistIntoFamily(db, ['a', 'e', 'inconnue', 'c'], { name: '  Mes   souhaits ' }, NOW2);
    expect(result).toMatchObject({ name: 'Mes souhaits', created: true, added: 2 });
    const created = await db.families.get(result.family_id!);
    expect(created).toMatchObject({ name: 'Mes souhaits', card_ids: ['e', 'c'], cover_card_id: null, created_at: NOW2, updated_at: NOW2 });
    expect(await db.families.count()).toBe(3);
  });

  it('nom par défaut « Liste de souhaits » ; rien à charger : aucune famille créée', async () => {
    expect(WISHLIST_FAMILY_DEFAULT_NAME).toBe('Liste de souhaits');
    const result = await loadWishlistIntoFamily(db, ['d'], { name: WISHLIST_FAMILY_DEFAULT_NAME }, NOW2);
    expect(result).toMatchObject({ name: 'Liste de souhaits', created: true, added: 1 });
    expect(await loadWishlistIntoFamily(db, ['a', 'b', 'd'], { name: 'Autre' }, NOW2)).toEqual({
      family_id: null,
      name: 'Autre',
      created: false,
      added: 0,
    });
    expect(await db.families.count()).toBe(3);
  });

  it('famille disparue ou nom vide : erreur, rien n’est écrit', async () => {
    await expect(loadWishlistIntoFamily(db, ['c'], { family_id: 'disparue' }, NOW2)).rejects.toThrow('Cette famille n’existe plus.');
    await expect(loadWishlistIntoFamily(db, ['c'], { name: '   ' }, NOW2)).rejects.toThrow('Donne un nom à la famille.');
    expect(await db.families.count()).toBe(2);
  });
});
