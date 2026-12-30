import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FetchLike } from '../src/lib/api/client';
import { createDb, priceSchema, type Price, type WikiMasterDB } from '../src/lib/db';
import {
  currentWeekStart,
  isAverageOutdated,
  isSingleSale,
  needsReload,
  pickRecentWeek,
  previousWeekStart,
  priceFromHistory,
  weeksBeforeCurrent,
} from '../src/lib/prices/history';
import { enqueuePrices, PRIORITY } from '../src/lib/prices/queue';
import { INITIAL_WORKER_STATE, PriceWorker, priceHistoryPath, type WorkerState } from '../src/lib/prices/worker';

// Vendredi 4 décembre 2026, 20 h UTC : semaine courante = lundi 30/11, semaine visée = 23/11.
// Semaines complètes retenues : 02/11, 09/11, 16/11 et 23/11.
const NOW = Date.parse('2026-12-04T20:00:00Z');
const CARD = '898cb1f2-ff6c-4aa1-9336-90f8adbfab39';
const week = (start: string, avg = 100, count = 2) => ({ start, avg, min: avg - 10, max: avg + 10, count });
const price = (over: Partial<Price> = {}): Price => ({
  card_id: 'card-a', rarity: 'C', count: 2, avg: 100, min: 90, max: 110, stats_date: '2026-11-23', loaded_at: NOW, ...over,
});

describe('choix de la semaine', () => {
  it('calcule le lundi de la semaine courante (UTC)', () => {
    expect(currentWeekStart(NOW)).toBe('2026-11-30');
    expect(currentWeekStart(Date.parse('2026-11-30T00:00:00Z'))).toBe('2026-11-30');
    expect(currentWeekStart(Date.parse('2026-12-06T23:59:59Z'))).toBe('2026-11-30');
  });

  it('prend la semaine la plus récente parmi les 4 dernières, quel que soit l’ordre', () => {
    const picked = pickRecentWeek([week('2026-11-09', 50), week('2026-11-23', 80), week('2026-11-16', 60)], NOW);
    expect(picked?.start).toBe('2026-11-23');
    expect(picked?.avg).toBe(80);
  });

  it('exclut la semaine courante', () => {
    expect(pickRecentWeek([week('2026-11-30'), week('2026-11-16')], NOW)?.start).toBe('2026-11-16');
    expect(pickRecentWeek([week('2026-11-30')], NOW)).toBeNull();
  });

  it('ignore les semaines de plus d’un mois', () => {
    expect(pickRecentWeek([week('2026-11-02')], NOW)?.start).toBe('2026-11-02');
    expect(pickRecentWeek([week('2026-10-26'), week('2026-09-07')], NOW)).toBeNull();
  });

  it('ignore les semaines mal formées ou sans vente', () => {
    expect(pickRecentWeek([{ start: '2026-11-23', avg: null }, week('2026-11-23', 10, 0), week('2026-11-16')], NOW)?.start).toBe(
      '2026-11-16',
    );
  });
});

describe('conversion de price-history', () => {
  it('considère invendue une carte qui n’a que des ventes de plus d’un mois (trame de Damien)', () => {
    const json = {
      computed_at: '2026-12-04T13:35:00.062811+00:00',
      by_rarity: {
        C: {
          weekly: [{ start: '2026-09-07', avg: 123, min: 123, max: 123, count: 1 }],
          monthly: [{ start: '2026-09-01', avg: 123, min: 123, max: 123, count: 1 }],
        },
      },
    };
    expect(priceFromHistory(CARD, 'C', json, NOW)).toEqual({
      card_id: CARD, rarity: 'C', count: 0, avg: null, min: null, max: null, stats_date: null, loaded_at: NOW,
    });
  });

  it('ne garde que la rareté demandée', () => {
    const json = { by_rarity: { R: { weekly: [week('2026-11-23', 300, 4)] }, C: { weekly: [week('2026-11-16', 5, 1)] } } };
    const row = priceFromHistory(CARD, 'R', json, NOW);
    expect(row).toEqual({ card_id: CARD, rarity: 'R', count: 4, avg: 300, min: 290, max: 310, stats_date: '2026-11-23', loaded_at: NOW });
    expect(priceSchema.safeParse(row).success).toBe(true);
    expect(priceFromHistory(CARD, 'L', json, NOW).count).toBe(0);
  });

  it('rejette une réponse sans by_rarity', () => {
    expect(() => priceFromHistory(CARD, 'C', { error: 'x' }, NOW)).toThrow();
  });
});

describe('fraîcheur', () => {
  it('vise la semaine précédente', () => {
    expect(previousWeekStart(NOW)).toBe('2026-11-23');
  });

  it('compte les semaines (lundis UTC) avant la semaine courante', () => {
    expect(weeksBeforeCurrent('2026-11-23', NOW)).toBe(1);
    expect(weeksBeforeCurrent('2026-11-16', NOW)).toBe(2);
    expect(weeksBeforeCurrent('2026-11-09', NOW)).toBe(3);
    expect(weeksBeforeCurrent('2026-11-02', NOW)).toBe(4);
  });

  it('signale une moyenne vieille seulement pour N-3 et N-4', () => {
    expect(isAverageOutdated({ stats_date: '2026-11-23' }, NOW)).toBe(false); // N-1
    expect(isAverageOutdated({ stats_date: '2026-11-16' }, NOW)).toBe(false); // N-2
    expect(isAverageOutdated({ stats_date: '2026-11-09' }, NOW)).toBe(true); // N-3
    expect(isAverageOutdated({ stats_date: '2026-11-02' }, NOW)).toBe(true); // N-4
    expect(isAverageOutdated({ stats_date: null }, NOW)).toBe(false);
  });

  it('change de semaine le lundi à 0 h UTC', () => {
    const sundayNight = Date.parse('2026-12-06T23:59:59Z');
    const mondayMorning = Date.parse('2026-12-07T00:00:00Z');
    // Dimanche soir, 16/11 est encore N-2 ; lundi 0 h UTC, il devient N-3.
    expect(isAverageOutdated({ stats_date: '2026-11-16' }, sundayNight)).toBe(false);
    expect(isAverageOutdated({ stats_date: '2026-11-16' }, mondayMorning)).toBe(true);
    expect(isAverageOutdated({ stats_date: '2026-11-23' }, mondayMorning)).toBe(false);
    // Lundi 7/12 à 0 h 30 heure de Paris : encore dimanche en UTC.
    expect(isAverageOutdated({ stats_date: '2026-11-16' }, Date.parse('2026-12-07T00:30:00+01:00'))).toBe(false);
  });

  it('repère une moyenne d’une seule vente', () => {
    expect(isSingleSale({ count: 1 })).toBe(true);
    expect(isSingleSale({ count: 2 })).toBe(false);
    expect(isSingleSale({ count: 0 })).toBe(false);
  });

  it('recharge un prix antérieur à la semaine du 23/11 s’il a été chargé il y a plus de 7 jours', () => {
    const DAY = 24 * 3600_000;
    expect(needsReload(undefined, NOW)).toBe(true);
    // Semaine visée : à jour, quel que soit l'âge du chargement.
    expect(needsReload(price({ stats_date: '2026-11-23', loaded_at: NOW - 20 * DAY }), NOW)).toBe(false);
    // 16/11 ou invendue, chargés il y a plus de 7 jours : à recharger.
    expect(needsReload(price({ stats_date: '2026-11-16', loaded_at: NOW - 8 * DAY }), NOW)).toBe(true);
    expect(needsReload(price({ count: 0, stats_date: null, loaded_at: NOW - 8 * DAY }), NOW)).toBe(true);
    // Chargés il y a moins de 7 jours (même avant lundi) : on attend.
    expect(needsReload(price({ stats_date: '2026-11-16', loaded_at: NOW - 6 * DAY }), NOW)).toBe(false);
    expect(needsReload(price({ count: 0, stats_date: null, loaded_at: NOW - 6 * DAY }), NOW)).toBe(false);
  });
});

describe('file des prix', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
  });

  afterEach(async () => {
    await db.delete();
  });

  it('dédoublonne, ignore les prix à jour et remonte la priorité', async () => {
    await db.prices.put(price({ card_id: 'fresh' }));
    const added = await enqueuePrices(
      db,
      [{ card_id: 'card-a', rarity: 'C' }, { card_id: 'card-a', rarity: 'C' }, { card_id: 'fresh', rarity: 'C' }],
      PRIORITY.collection,
      { now: NOW },
    );
    expect(added).toBe(1);
    expect(await db.price_queue.count()).toBe(1);

    expect(await enqueuePrices(db, [{ card_id: 'card-a', rarity: 'C' }], PRIORITY.collection, { now: NOW + 1 })).toBe(0);
    expect(await enqueuePrices(db, [{ card_id: 'card-a', rarity: 'C' }], PRIORITY.visible, { now: NOW + 2 })).toBe(1);
    expect(await db.price_queue.get(['card-a', 'C'])).toMatchObject({ priority: PRIORITY.visible, enqueued_at: NOW });
  });

});

describe('job des prix', () => {
  let db: WikiMasterDB;
  let state: WorkerState;
  let clock: number;
  let sleeps: number[];
  let wakes: number[];
  let urls: string[];

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  const makeWorker = (respond: (url: string) => Response, isDisabled?: () => Promise<boolean>) =>
    new PriceWorker({
      db,
      isDisabled,
      loadState: async () => ({ ...state }),
      saveState: async (s) => {
        state = { ...s };
      },
      wakeAt: (when) => wakes.push(when),
      fetchImpl: (async (url) => {
        urls.push(url);
        return respond(url);
      }) as FetchLike,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      random: () => 0.5,
    });

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    state = { ...INITIAL_WORKER_STATE };
    clock = NOW;
    sleeps = [];
    wakes = [];
    urls = [];
  });

  afterEach(async () => {
    await db.delete();
  });

  it('coupé : aucune requête, la file est gardée, puis reprend', async () => {
    await enqueuePrices(db, [{ card_id: 'card-a', rarity: 'C' }], PRIORITY.visible, { now: NOW });
    let disabled = true;
    const worker = makeWorker(() => json({ by_rarity: {} }), async () => disabled);

    await worker.kick();
    expect(urls).toEqual([]);
    expect(await worker.status()).toMatchObject({ state: 'disabled', queued: 1 });

    disabled = false;
    await worker.kick();
    expect(urls).toHaveLength(1);
    expect(await db.price_queue.count()).toBe(0);
  });

  it('dépile par priorité, une requête par carte, 4 s entre deux', async () => {
    await enqueuePrices(db, [{ card_id: 'card-b', rarity: 'SR' }], PRIORITY.collection, { now: NOW });
    await enqueuePrices(db, [{ card_id: 'card-a', rarity: 'C' }, { card_id: 'card-a', rarity: 'R' }], PRIORITY.visible, { now: NOW + 5 });

    const worker = makeWorker(() => json({ by_rarity: { C: { weekly: [week('2026-11-23')] } } }));
    await worker.kick();

    expect(urls).toEqual([priceHistoryPath('card-a'), priceHistoryPath('card-b')].map((p) => `https://www.wiki-masters.com${p}`));
    expect(sleeps).toEqual([4000]);
    expect(await db.price_queue.count()).toBe(0);
    expect(await db.prices.get(['card-a', 'C'])).toMatchObject({ count: 2, stats_date: '2026-11-23' });
    expect(await db.prices.get(['card-a', 'R'])).toMatchObject({ count: 0 });
    expect(await db.prices.get(['card-b', 'SR'])).toMatchObject({ count: 0 });
    expect(await db.prices.count()).toBe(3);
  });

  it('montre les 3 prochains prix dans l’ordre de départ', async () => {
    await db.cards.put({ card_id: 'card-b', name: 'Bravo', rarity: 'SR', image_url: null, hide_image: false, wikipedia_url: null, category: null, atk: null, def: null, updated_at: 0 });
    await enqueuePrices(db, [{ card_id: 'card-a', rarity: 'C' }], PRIORITY.collection, { now: NOW });
    await enqueuePrices(db, [{ card_id: 'card-c', rarity: 'R' }], PRIORITY.visible, { now: NOW });
    await enqueuePrices(db, [{ card_id: 'card-d', rarity: 'R' }], PRIORITY.visible, { now: NOW + 1 });
    await enqueuePrices(db, [{ card_id: 'card-b', rarity: 'SR' }], PRIORITY.inspected, { now: NOW + 2 });
    const status = await makeWorker(() => json({ by_rarity: {} })).status();
    expect(status.queued).toBe(4);
    expect(status.next).toEqual([
      { card_id: 'card-b', name: 'Bravo', rarity: 'SR', priority: 0 },
      { card_id: 'card-c', name: null, rarity: 'R', priority: 1 },
      { card_id: 'card-d', name: null, rarity: 'R', priority: 1 },
    ]);
  });

  it('respecte l’espacement d’une exécution précédente', async () => {
    state.lastRequestAt = NOW - 1000;
    await enqueuePrices(db, [{ card_id: 'card-a', rarity: 'C' }], 0, { now: NOW });
    await makeWorker(() => json({ by_rarity: {} })).kick();
    expect(sleeps).toEqual([3000]);
  });

  it('se met en pause 2 min sur automation_limit, programme un réveil et reprend la même carte', async () => {
    await enqueuePrices(db, [{ card_id: 'card-a', rarity: 'C' }], 0, { now: NOW });
    let calls = 0;
    const worker = makeWorker(() => (++calls === 1 ? json({ code: 'automation_limit' }, 403) : json({ by_rarity: {} })));

    await worker.kick();
    expect(state.pausedUntil).toBe(NOW + 120_000);
    expect(wakes).toEqual([NOW + 120_000]);
    expect(await db.price_queue.count()).toBe(1);
    expect((await worker.status()).state).toBe('paused');

    // Réveil trop tôt : rien ne part.
    await worker.kick();
    expect(calls).toBe(1);

    clock = NOW + 120_001;
    await worker.kick();
    expect(calls).toBe(2);
    expect(await db.price_queue.count()).toBe(0);
    expect(await worker.status()).toMatchObject({ state: 'idle', queued: 0 });
  });

  it('se met en pause sans session, et abandonne une demande après 3 erreurs serveur', async () => {
    await enqueuePrices(db, [{ card_id: 'card-a', rarity: 'C' }], 0, { now: NOW });
    await makeWorker(() => json({ error: 'Non autorisé' }, 401)).kick();
    expect(state.pauseReason).toMatch(/Non connecté/);
    expect(await db.price_queue.count()).toBe(1);

    state = { ...INITIAL_WORKER_STATE };
    await makeWorker(() => json({}, 500)).kick();
    expect(urls.length).toBe(4);
    expect(await db.price_queue.count()).toBe(0);
  });
});
