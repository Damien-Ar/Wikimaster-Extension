import { describe, expect, it } from 'vitest';
import {
  applyBidResult,
  bidAmountFor,
  bidBlocker,
  bidPriceRequests,
  bidsAsMarketResponse,
  BidsSessionError,
  bidStatus,
  currentPrice,
  extractBids,
  extractSales,
  fetchMyBids,
  formatRemaining,
  hasActiveBids,
  hasNoBid,
  MY_BIDS_PATH,
  nextBidAmount,
  nextRefreshDelay,
  parseBalance,
  parseMinimumFromError,
  parseUserIdFromCookies,
  placeBid,
  rateLimitPause,
  REFRESH_HIDDEN_MS,
  REFRESH_VISIBLE_MS,
  remainingMs,
  sellingKeys,
  sortBids,
  type MyBid,
} from '../src/lib/market/myBids';
import { RateLimitedError } from '../src/lib/api/client';

// Tests repris de tests/my-bids-logic.test.js de l'ancienne extension (sans ceux de l'alerte sonore),
// plus le parsing Zod, le blocage du bouton, le rythme des relectures et les requêtes.
const NOW = Date.parse('2026-10-02T08:00:00Z');
const USER = '06bcbd09-e357-4b96-a738-0483b189a3a2';
const OTHER = 'd3f19870-9c93-40ea-8845-7dd49354be61';
const CARD = '2d0e5c1a-7b7e-4a8f-8c11-5d2f4b9e6a70';

function auction(overrides: Partial<MyBid> = {}): MyBid {
  return {
    id: 'a1',
    status: 'active',
    card_id: CARD,
    name: 'Tour Eiffel',
    rarity: 'SR',
    image_url: null,
    current_bid: 10,
    effective_bid: 10,
    listing_base_amount: null,
    base_amount: 5,
    current_bidder_id: USER,
    end_at: new Date(NOW + 5 * 60 * 1000).toISOString(),
    owned: null,
    ...overrides,
  };
}

/** Entrée brute de `bidding`, telle que le site la renvoie (forme lue par le legacy). */
function raw(overrides: Record<string, unknown> = {}) {
  return {
    id: 'a1',
    status: 'active',
    card_id: CARD,
    snapshot_rarity: 'SR',
    current_bid: 10,
    effective_bid: 10,
    base_amount: 5,
    current_bidder_id: USER,
    end_at: new Date(NOW + 5 * 60 * 1000).toISOString(),
    card: { id: CARD, wikipedia_title: 'Tour Eiffel', rarity: 'R', image_url: 'https://img.test/eiffel.png' },
    ...overrides,
  };
}

function cookieFor(payload: unknown, { chunks = 1 } = {}) {
  const encoded = 'base64-' + Buffer.from(JSON.stringify(payload)).toString('base64url');
  if (chunks === 1) return `sb-abcdef-auth-token=${encoded}`;
  const size = Math.ceil(encoded.length / chunks);
  const parts = [];
  for (let i = 0; i < chunks; i += 1) parts.push(`sb-abcdef-auth-token.${i}=${encoded.slice(i * size, (i + 1) * size)}`);
  return parts.reverse().join('; ');
}

const jsonResponse = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('id du joueur dans le cookie', () => {
  it('lit user.id dans un cookie en un morceau', () => {
    const cookie = `theme=dark; ${cookieFor({ user: { id: USER }, access_token: 'x' })}; other=1`;
    expect(parseUserIdFromCookies(cookie)).toBe(USER);
  });

  it("recolle les morceaux .0 .1 dans l'ordre", () => {
    const cookie = cookieFor({ user: { id: USER }, access_token: 'x'.repeat(200) }, { chunks: 2 });
    expect(parseUserIdFromCookies(cookie)).toBe(USER);
  });

  it('renvoie null si absent, illisible ou sans user.id', () => {
    expect(parseUserIdFromCookies('')).toBeNull();
    expect(parseUserIdFromCookies('a=1; b=2')).toBeNull();
    expect(parseUserIdFromCookies('sb-abcdef-auth-token=base64-@@@')).toBeNull();
    expect(parseUserIdFromCookies(cookieFor({ user: {} }))).toBeNull();
    expect(parseUserIdFromCookies(cookieFor({ user: { id: 'pas-un-uuid' } }))).toBeNull();
    expect(parseUserIdFromCookies(undefined)).toBeNull();
  });
});

describe('lecture de la réponse mine=1', () => {
  it('lit le champ owned du site (carte déjà possédée)', () => {
    const entry = (id: string, owned: unknown) => ({ id, status: 'active', card_id: `c-${id}`, snapshot_rarity: 'SR', current_bid: 43, owned });
    const bids = extractBids({ bidding: [entry('a', true), entry('b', false), entry('c', undefined), entry('d', 'oui')] });
    expect(bids.map((b) => [b.id, b.owned])).toEqual([
      ['a', true],
      ['b', false],
      ['c', null],
      ['d', null],
    ]);
  });

  it('tolère une réponse invalide', () => {
    expect(extractBids(null)).toEqual([]);
    expect(extractBids({})).toEqual([]);
    expect(extractBids({ bidding: 'oops' })).toEqual([]);
  });

  it('garde les enchères actives avec un id', () => {
    const json = { bidding: [raw({ id: 'ok' }), raw({ id: undefined }), raw({ id: 'fini', status: 'settled' }), null] };
    expect(extractBids(json).map((a) => a.id)).toEqual(['ok']);
  });

  it('ignore une entrée invalide sans faire tomber les autres, et tolère les champs secondaires faux', () => {
    const json = {
      bidding: [
        raw({ id: 42 }),
        raw({ id: 'sans-statut', status: undefined }),
        raw({ id: 'bizarre', snapshot_rarity: 'XX', current_bid: 'n/a', card: 'oops', end_at: 12 }),
      ],
    };
    const bids = extractBids(json);
    expect(bids.map((b) => b.id)).toEqual(['sans-statut', 'bizarre']);
    expect(bids[1]).toMatchObject({ card_id: CARD, rarity: null, name: 'Carte', current_bid: null, end_at: null });
  });

  it('lit carte, rareté de l’exemplaire vendu, image et montants', () => {
    const [bid] = extractBids({ bidding: [raw({ current_bid: '120', effective_bid: 130 })] });
    expect(bid).toEqual({
      id: 'a1',
      status: 'active',
      card_id: CARD,
      name: 'Tour Eiffel',
      rarity: 'SR',
      image_url: 'https://img.test/eiffel.png',
      current_bid: 120,
      effective_bid: 130,
      listing_base_amount: null,
      base_amount: 5,
      current_bidder_id: USER,
      end_at: raw().end_at,
      owned: null,
    });
  });

  it('rareté et id de la carte du catalogue à défaut ; pas d’image si la carte la masque', () => {
    const [bid] = extractBids({
      bidding: [raw({ card_id: undefined, snapshot_rarity: null, card: { id: 'c2', wikipedia_title: 'X', rarity: 'UR', image_url: 'u', hide_image: true } })],
    });
    expect(bid).toMatchObject({ card_id: 'c2', rarity: 'UR', image_url: null });
  });

  it('présente les mises comme une liste du marché, et donne les clés de prix sans doublon', () => {
    const json = { bidding: [raw(), raw({ id: 'a2' }), raw({ id: 'a3', snapshot_rarity: 'L' })] };
    expect(bidsAsMarketResponse(json).auctions).toHaveLength(3);
    expect(bidsAsMarketResponse({}).auctions).toEqual([]);
    expect(bidPriceRequests(extractBids(json))).toEqual([
      { card_id: CARD, rarity: 'SR' },
      { card_id: CARD, rarity: 'L' },
    ]);
    expect(bidPriceRequests([auction({ card_id: null }), auction({ rarity: null })])).toEqual([]);
  });
});

describe('statut, prix et montant', () => {
  it('bidStatus', () => {
    expect(bidStatus(auction(), USER)).toBe('leading');
    expect(bidStatus(auction({ current_bidder_id: OTHER }), USER)).toBe('outbid');
    expect(bidStatus(auction(), null)).toBe('unknown');
    expect(bidStatus(auction({ current_bidder_id: null }), USER)).toBe('unknown');
  });

  it("currentPrice suit l'ordre effective_bid, current_bid, listing_base_amount, base_amount", () => {
    expect(currentPrice({ effective_bid: 30, current_bid: 20, base_amount: 5 })).toBe(30);
    expect(currentPrice({ effective_bid: null, current_bid: 20, base_amount: 5 })).toBe(20);
    expect(currentPrice({ listing_base_amount: 7, base_amount: 5 })).toBe(7);
    expect(currentPrice({ base_amount: 5 })).toBe(5);
    expect(currentPrice({})).toBe(0);
  });

  it('nextBidAmount mise le minimum du site : mise courante + 10 % arrondi au supérieur', () => {
    const cases = [[1000, 1100], [100, 110], [300, 330], [700, 770], [10, 11], [5, 6], [6, 7], [111, 123], [123, 136], [40, 44]] as const;
    for (const [current, expected] of cases) {
      expect(nextBidAmount(auction({ current_bid: current, effective_bid: current })), `${current}`).toBe(expected);
    }
  });

  it("nextBidAmount mise la mise de départ si personne n'a misé", () => {
    expect(nextBidAmount(auction({ current_bid: null, effective_bid: 50, base_amount: 50 }))).toBe(50);
  });

  it('parseMinimumFromError lit le minimum du message du site', () => {
    expect(parseMinimumFromError('Mise trop basse (minimum 1100 wikibidous)')).toBe(1100);
    expect(parseMinimumFromError('Mise trop basse (minimum 1 100 wikibidous)')).toBe(1100);
    expect(parseMinimumFromError('Mise trop basse (minimum 1 100 wikibidous)')).toBe(1100);
    expect(parseMinimumFromError('Mise trop basse (minimum 1 100 wikibidous)')).toBe(1100);
    expect(parseMinimumFromError('Mise trop basse (minimum 1.100 wikibidous)')).toBe(1100);
  });

  it('parseMinimumFromError renvoie null pour les autres messages', () => {
    expect(parseMinimumFromError('Erreur réseau')).toBeNull();
    expect(parseMinimumFromError('')).toBeNull();
    expect(parseMinimumFromError(undefined)).toBeNull();
    expect(parseMinimumFromError(null)).toBeNull();
    expect(parseMinimumFromError('minimum 0 wikibidous')).toBeNull();
  });

  it('bidAmountFor retient le minimum du site tant que le prix n’a pas bougé', () => {
    const bid = auction({ current_bid: 1000, effective_bid: 1000 });
    expect(bidAmountFor(bid)).toBe(1100);
    expect(bidAmountFor(bid, { price: 1000, amount: 1150 })).toBe(1150);
    expect(bidAmountFor(bid, { price: 1000, amount: 900 })).toBe(1100);
    expect(bidAmountFor(bid, { price: 800, amount: 1150 })).toBe(1100);
  });
});

describe('temps restant et tri', () => {
  it('remainingMs et end_at invalide', () => {
    expect(remainingMs(auction(), NOW)).toBe(5 * 60 * 1000);
    expect(remainingMs(auction({ end_at: 'n/a' }), NOW)).toBe(0);
    expect(remainingMs(auction({ end_at: null }), NOW)).toBe(0);
    expect(remainingMs(auction({ end_at: new Date(NOW - 1000).toISOString() }), NOW)).toBe(-1000);
  });

  it('formatRemaining', () => {
    expect(formatRemaining(0)).toBe('Terminée');
    expect(formatRemaining(-5)).toBe('Terminée');
    expect(formatRemaining(45 * 1000)).toBe('45s');
    expect(formatRemaining((59 * 60 + 47) * 1000)).toBe('59m 47s');
    expect(formatRemaining((5 * 3600 + 59 * 60 + 10) * 1000)).toBe('5h 59m');
  });

  it("sortBids : fin imminente d'abord, terminées à la fin, sans muter l'entrée", () => {
    const list = [
      auction({ id: 'tard', end_at: new Date(NOW + 600000).toISOString() }),
      auction({ id: 'fini', end_at: new Date(NOW - 1000).toISOString() }),
      auction({ id: 'bientot', end_at: new Date(NOW + 30000).toISOString() }),
    ];
    expect(sortBids(list, NOW).map((a) => a.id)).toEqual(['bientot', 'tard', 'fini']);
    expect(list.map((a) => a.id)).toEqual(['tard', 'fini', 'bientot']);
  });
});

describe('résultat d’une mise', () => {
  it('applyBidResult met à jour la mise et le meneur', () => {
    const before = auction({ current_bid: 10, effective_bid: 10, current_bidder_id: OTHER });
    const after = applyBidResult(before, { current_bid: 14 }, 13, USER);
    expect(after.current_bid).toBe(14);
    expect(after.effective_bid).toBe(14);
    expect(after.current_bidder_id).toBe(USER);
    expect(before.current_bid).toBe(10);
  });

  it("applyBidResult retombe sur le montant misé si la réponse n'a pas current_bid", () => {
    expect(applyBidResult(auction({ current_bidder_id: OTHER }), {}, 13, USER).current_bid).toBe(13);
  });

  it("applyBidResult garde le meneur existant si l'id utilisateur est inconnu", () => {
    expect(applyBidResult(auction({ current_bidder_id: OTHER }), {}, 13, null).current_bidder_id).toBe(OTHER);
  });
});

describe('bouton de mise', () => {
  const base = { now: NOW, userId: USER, pending: false, balance: 1000, amount: 11 };

  it('désactivé si mise en cours, enchère terminée, déjà en tête ou solde insuffisant', () => {
    const outbid = auction({ current_bidder_id: OTHER });
    expect(bidBlocker(outbid, base)).toBeNull();
    expect(bidBlocker(outbid, { ...base, pending: true })).toBe('pending');
    expect(bidBlocker(auction({ current_bidder_id: OTHER, end_at: new Date(NOW - 1).toISOString() }), base)).toBe('ended');
    expect(bidBlocker(auction(), base)).toBe('leading');
    expect(bidBlocker(outbid, { ...base, balance: 10 })).toBe('balance');
    expect(bidBlocker(outbid, { ...base, balance: 11 })).toBeNull();
  });

  it('solde ou joueur inconnus : on laisse miser', () => {
    expect(bidBlocker(auction({ current_bidder_id: OTHER }), { ...base, balance: null })).toBeNull();
    expect(bidBlocker(auction(), { ...base, userId: null })).toBeNull();
  });
});

describe('mes ventes en cours (`selling`, forme supposée identique à `bidding`)', () => {
  const at = (minutes: number) => new Date(NOW + minutes * 60 * 1000).toISOString();

  it('lit les champs comme les mises, plus le nombre de mises et le meneur s’ils existent', () => {
    const sales = extractSales(
      { bidding: [], selling: [raw({ id: 's1', bid_count: 3, current_bidder: { username: 'bob', display_name: 'Bob' } })] },
      NOW,
    );
    expect(sales).toEqual([
      {
        id: 's1',
        status: 'active',
        card_id: CARD,
        name: 'Tour Eiffel',
        rarity: 'SR',
        image_url: 'https://img.test/eiffel.png',
        current_bid: 10,
        effective_bid: 10,
        listing_base_amount: null,
        base_amount: 5,
        end_at: at(5),
        bid_count: 3,
        leader: 'bob',
      },
    ]);
  });

  it('tolérance : entrée sans id ignorée seule, champs absents ou mal typés → null', () => {
    const sales = extractSales(
      {
        selling: [
          { status: 'active', card_id: CARD },
          'n’importe quoi',
          { id: 's2', bids_count: 0, current_bidder: { display_name: 'Alice' }, card: 42 },
          { id: 's3', bid_count: '2', current_bidder: 'bob', snapshot_rarity: 'XX', current_bid: 'abc' },
        ],
      },
      NOW,
    );
    expect(sales.map((s) => s.id)).toEqual(['s2', 's3']);
    expect(sales[0]).toMatchObject({ card_id: null, name: 'Carte', rarity: null, image_url: null, current_bid: null, end_at: null, bid_count: 0, leader: 'Alice' });
    expect(sales[1]).toMatchObject({ rarity: null, current_bid: null, bid_count: null, leader: null });
    expect(extractSales(null, NOW)).toEqual([]);
    expect(extractSales({ selling: 'x' }, NOW)).toEqual([]);
    expect(extractSales({ bidding: [raw()] }, NOW)).toEqual([]);
  });

  it('garde les ventes au statut absent ou active ; tri par fin la plus proche', () => {
    const sales = extractSales(
      {
        selling: [
          raw({ id: 'loin', end_at: at(60) }),
          raw({ id: 'vendue', status: 'sold', end_at: at(1) }),
          raw({ id: 'proche', status: undefined, end_at: at(2) }),
          raw({ id: 'annulee', status: 'cancelled', end_at: at(3) }),
          raw({ id: 'milieu', end_at: at(10) }),
        ],
      },
      NOW,
    );
    expect(sales.map((s) => s.id)).toEqual(['proche', 'milieu', 'loin']);
  });

  it('aucune mise : current_bid absent (prix de départ affiché)', () => {
    const [sale] = extractSales({ selling: [raw({ current_bid: null, effective_bid: null, base_amount: 500 })] }, NOW);
    expect(hasNoBid(sale!)).toBe(true);
    expect(currentPrice(sale)).toBe(500);
    expect(hasNoBid({ current_bid: 10 })).toBe(false);
  });

  it('clés de la première vente, sans valeurs (journal de débogage)', () => {
    expect(sellingKeys({ selling: [{ id: 's1', card_id: CARD, end_at: 'x' }, { other: 1 }] })).toEqual(['card_id', 'end_at', 'id']);
    expect(sellingKeys({ selling: [] })).toBeNull();
    expect(sellingKeys({})).toBeNull();
    expect(sellingKeys({ selling: ['x'] })).toBeNull();
  });

  it('les cartes des ventes rejoignent aussi `cards`', () => {
    expect(bidsAsMarketResponse({ bidding: [raw()], selling: [raw({ id: 's1' })] }).auctions).toHaveLength(2);
  });
});

describe('rythme des relectures (fenêtre ouverte)', () => {
  const active = [auction()];
  const state = { now: NOW, hidden: false, lastReadAt: NOW, pausedUntil: null, stopped: false, loaded: true, bids: active };

  it('10 s onglet visible, 30 s onglet caché, comptés depuis la dernière lecture', () => {
    expect(nextRefreshDelay(state)).toBe(REFRESH_VISIBLE_MS);
    expect(REFRESH_VISIBLE_MS).toBe(10_000);
    expect(nextRefreshDelay({ ...state, hidden: true })).toBe(REFRESH_HIDDEN_MS);
    expect(REFRESH_HIDDEN_MS).toBe(30_000);
    expect(nextRefreshDelay({ ...state, now: NOW + 4000 })).toBe(6000);
    // Retour sur l'onglet après une longue absence : relecture immédiate.
    expect(nextRefreshDelay({ ...state, now: NOW + 60_000 })).toBe(0);
  });

  it('arrêt quand il ne reste aucune enchère active', () => {
    expect(nextRefreshDelay({ ...state, bids: [] })).toBeNull();
    expect(nextRefreshDelay({ ...state, bids: [auction({ end_at: new Date(NOW - 1000).toISOString() })] })).toBeNull();
    expect(hasActiveBids([auction({ end_at: 'n/a' })], NOW)).toBe(false);
    // Ventes terminées seulement : arrêt aussi.
    expect(nextRefreshDelay({ ...state, bids: [], sales: [auction({ end_at: new Date(NOW - 1000).toISOString() })] })).toBeNull();
    // Aucune liste encore lue (erreur au premier essai) : on réessaie au rythme normal.
    expect(nextRefreshDelay({ ...state, loaded: false, bids: [] })).toBe(REFRESH_VISIBLE_MS);
  });

  it('une vente active suffit à continuer, même sans mise active', () => {
    const ended = [auction({ end_at: new Date(NOW - 1000).toISOString() })];
    expect(nextRefreshDelay({ ...state, bids: [], sales: [auction()] })).toBe(REFRESH_VISIBLE_MS);
    expect(nextRefreshDelay({ ...state, bids: ended, sales: [auction()], hidden: true })).toBe(REFRESH_HIDDEN_MS);
    expect(nextRefreshDelay({ ...state, bids: [], sales: [auction()], stopped: true })).toBeNull();
  });

  it('pause sur limite du site : Retry-After, au moins 2 min ; arrêt si la session a expiré', () => {
    expect(rateLimitPause(null)).toBe(120_000);
    expect(rateLimitPause(30_000)).toBe(120_000);
    expect(rateLimitPause(300_000)).toBe(300_000);
    expect(nextRefreshDelay({ ...state, pausedUntil: NOW + 90_000 })).toBe(90_000);
    // La pause compte même sans enchère active : la liste est relue une fois à sa fin.
    expect(nextRefreshDelay({ ...state, bids: [], pausedUntil: NOW + 90_000 })).toBe(90_000);
    expect(nextRefreshDelay({ ...state, pausedUntil: NOW - 1 })).toBe(REFRESH_VISIBLE_MS);
    expect(nextRefreshDelay({ ...state, stopped: true })).toBeNull();
  });
});

describe('requêtes', () => {
  it('lit la liste à l’URL du legacy', async () => {
    const urls: string[] = [];
    const { bids, sales } = await fetchMyBids(async (url) => {
      urls.push(url);
      return jsonResponse(200, { selling: [raw({ id: 's1' })], bidding: [raw()], won: [] });
    }, NOW);
    // Mises et ventes dans la même réponse : une seule requête.
    expect(urls).toEqual([`https://www.wiki-masters.com${MY_BIDS_PATH}`]);
    expect(MY_BIDS_PATH).toBe('/api/marketplace?page=1&limit=1&mine=1');
    expect(bids).toHaveLength(1);
    expect(sales.map((s) => s.id)).toEqual(['s1']);
  });

  it('limite du site et session absente', async () => {
    await expect(fetchMyBids(async () => jsonResponse(429, {}, { 'retry-after': '30' }))).rejects.toBeInstanceOf(RateLimitedError);
    await expect(fetchMyBids(async () => jsonResponse(403, { code: 'automation_limit' }))).rejects.toBeInstanceOf(RateLimitedError);
    await expect(fetchMyBids(async () => jsonResponse(401, { error: 'Non autorisé' }))).rejects.toBeInstanceOf(BidsSessionError);
    await expect(fetchMyBids(async () => jsonResponse(403, {}))).rejects.toBeInstanceOf(BidsSessionError);
  });

  it('solde', () => {
    expect(parseBalance({ balance: 1234 })).toBe(1234);
    expect(parseBalance({ balance: '50' })).toBe(50);
    expect(parseBalance({})).toBeNull();
    expect(parseBalance(null)).toBeNull();
  });

  it('mise : même corps que le legacy, puis résultat', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const outcome = await placeBid('a/1', 1100, async (url, init) => {
      calls.push({ url, init });
      return jsonResponse(200, { current_bid: 1100, bidder_balance: 900 });
    });
    expect(calls[0]!.url).toBe('https://www.wiki-masters.com/api/marketplace/a%2F1/bid');
    expect(calls[0]!.init).toMatchObject({ method: 'POST', credentials: 'include', body: JSON.stringify({ amount: 1100 }) });
    expect(outcome).toEqual({ kind: 'placed', result: { current_bid: 1100, bidder_balance: 900 }, balance: 900 });
  });

  it('mise refusée, limitée, sans session ou sans réseau', async () => {
    expect(await placeBid('a1', 1000, async () => jsonResponse(400, { error: 'Mise trop basse (minimum 1 100 wikibidous)' }))).toEqual({
      kind: 'refused',
      message: 'Mise trop basse (minimum 1 100 wikibidous)',
      minimum: 1100,
    });
    expect(await placeBid('a1', 1000, async () => jsonResponse(500, null))).toMatchObject({ kind: 'refused', message: 'Mise refusée (HTTP 500).', minimum: null });
    expect(await placeBid('a1', 1000, async () => jsonResponse(429, {}, { 'retry-after': '600' }))).toEqual({ kind: 'rate-limited', waitMs: 600_000 });
    expect(await placeBid('a1', 1000, async () => jsonResponse(403, { code: 'automation_limit' }))).toEqual({ kind: 'rate-limited', waitMs: 120_000 });
    expect(await placeBid('a1', 1000, async () => jsonResponse(401, {}))).toEqual({ kind: 'logged-out' });
    expect(
      await placeBid('a1', 1000, async () => {
        throw new TypeError('Failed to fetch');
      }),
    ).toEqual({ kind: 'error', message: 'Erreur réseau, réessaie.' });
  });
});
