import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NotLoggedInError, type FetchLike } from '../src/lib/api/client';
import { createDb, priceSchema, type WikiMasterDB } from '../src/lib/db';
import {
  currentWeekStart,
  isAverageOutdated,
  needsReload,
  pickRecentWeek,
  pricesFromHistory,
} from '../src/lib/prices/history';
import { loadOwnedCardPrices, priceHistoryPath } from '../src/lib/prices/load';

// Vendredi 4 décembre 2026, 20 h UTC : semaine courante = lundi 30/11.
// Semaines complètes retenues : 02/11, 09/11, 16/11 et 23/11.
const NOW = Date.parse('2026-12-04T20:00:00Z');
const CARD = '898cb1f2-ff6c-4aa1-9336-90f8adbfab39';
const week = (start: string, avg = 100, count = 2) => ({ start, avg, min: avg - 10, max: avg + 10, count });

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
    expect(pricesFromHistory(CARD, json, { now: NOW })).toEqual([
      { card_id: CARD, rarity: 'C', count: 0, avg: null, min: null, max: null, stats_date: null, loaded_at: NOW },
    ]);
  });

  it('garde chaque rareté renvoyée et ajoute les raretés possédées absentes', () => {
    const json = { by_rarity: { R: { weekly: [week('2026-11-23', 300, 4)] }, ZZ: { weekly: [] } } };
    const rows = pricesFromHistory(CARD, json, { now: NOW, alsoRarities: ['C'] });
    expect(rows).toEqual([
      { card_id: CARD, rarity: 'C', count: 0, avg: null, min: null, max: null, stats_date: null, loaded_at: NOW },
      { card_id: CARD, rarity: 'R', count: 4, avg: 300, min: 290, max: 310, stats_date: '2026-11-23', loaded_at: NOW },
    ]);
    for (const row of rows) expect(priceSchema.safeParse(row).success).toBe(true);
  });

  it('rejette une réponse sans by_rarity', () => {
    expect(() => pricesFromHistory(CARD, { error: 'x' }, { now: NOW })).toThrow();
  });
});

describe('fraîcheur', () => {
  it('signale une moyenne de plus de deux semaines', () => {
    expect(isAverageOutdated({ stats_date: '2026-11-23' }, NOW)).toBe(false);
    expect(isAverageOutdated({ stats_date: '2026-11-16' }, NOW)).toBe(true);
    expect(isAverageOutdated({ stats_date: null }, NOW)).toBe(false);
  });

  it('recharge un prix absent ou trop vieux', () => {
    expect(needsReload(undefined, NOW)).toBe(true);
    expect(needsReload({ loaded_at: NOW - 60_000 }, NOW)).toBe(false);
    expect(needsReload({ loaded_at: NOW - 4 * 24 * 3600_000 }, NOW)).toBe(true);
  });
});

describe('chargement des prix des cartes possédées', () => {
  let db: WikiMasterDB;
  const sleeps: number[] = [];
  const sleep = async (ms: number) => {
    sleeps.push(ms);
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  beforeEach(async () => {
    sleeps.length = 0;
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    const copy = { shiny: false, starred: false, added_at: 0, tags: [] };
    await db.copies.bulkAdd([
      { ...copy, copy_id: 'a1', card_id: 'card-a', rarity: 'C' },
      { ...copy, copy_id: 'a2', card_id: 'card-a', rarity: 'C' },
      { ...copy, copy_id: 'b1', card_id: 'card-b', rarity: 'SR' },
    ]);
  });

  afterEach(async () => {
    await db.delete();
  });

  it('fait une requête par carte, espacées de 3 à 5 s, et écrit les prix', async () => {
    const urls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      urls.push(url);
      return json({ by_rarity: url.includes('card-a') ? { C: { weekly: [week('2026-11-23')] } } : {} });
    };
    const result = await loadOwnedCardPrices(db, { fetchImpl, sleep, now: () => NOW, random: () => 0.5 });

    expect(urls).toEqual([`https://www.wiki-masters.com${priceHistoryPath('card-a')}`, `https://www.wiki-masters.com${priceHistoryPath('card-b')}`]);
    expect(sleeps).toEqual([4000]);
    expect(result).toEqual({ total: 2, done: 2, failed: 0, waitingUntil: null });
    expect(await db.prices.get(['card-a', 'C'])).toMatchObject({ count: 2, avg: 100, stats_date: '2026-11-23' });
    expect(await db.prices.get(['card-b', 'SR'])).toMatchObject({ count: 0, avg: null });

    // Relancé tout de suite : rien à recharger.
    urls.length = 0;
    expect((await loadOwnedCardPrices(db, { fetchImpl, sleep, now: () => NOW })).total).toBe(0);
    expect(urls).toEqual([]);
  });

  it('attend 2 min sur automation_limit puis reprend la même carte', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      return calls === 1 ? json({ code: 'automation_limit' }, 403) : json({ by_rarity: {} });
    };
    const result = await loadOwnedCardPrices(db, { fetchImpl, sleep, now: () => NOW, random: () => 0 });
    expect(sleeps[0]).toBe(120_000);
    expect(calls).toBe(3);
    expect(result.done).toBe(2);
  });

  it('passe à la carte suivante sur une erreur serveur, s’arrête si la session manque', async () => {
    const failing: FetchLike = async (url) => (url.includes('card-a') ? json({}, 500) : json({ by_rarity: {} }));
    expect(await loadOwnedCardPrices(db, { fetchImpl: failing, sleep, now: () => NOW })).toMatchObject({ done: 1, failed: 1 });

    const loggedOut: FetchLike = async () => json({ error: 'Non autorisé' }, 401);
    await expect(loadOwnedCardPrices(db, { fetchImpl: loggedOut, sleep, now: () => NOW, force: true })).rejects.toBeInstanceOf(
      NotLoggedInError,
    );
  });
});
