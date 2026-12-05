import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FetchLike } from '../src/lib/api/client';
import { collectionPagePath } from '../src/lib/collection/api';
import { loadSummary, progressLabel } from '../src/lib/collection/format';
import { loadCollection } from '../src/lib/collection/loadAll';
import { createDb, type Rarity, type WikiMasterDB } from '../src/lib/db';

const NOW = Date.parse('2026-12-04T20:00:00Z');
const PAGE = 3;

/** Exemplaire n°n, d'autant plus ancien que n est grand (tri « added »). */
const entry = (n: number, rarity: Rarity = 'R') => ({
  id: `copy-${n}`,
  card_id: `card-${n}`,
  is_shiny: false,
  starred: false,
  count: 1,
  obtained_at: new Date(NOW - n * 60_000).toISOString(),
  tags: [],
  card: { id: `card-${n}`, wikipedia_title: `Carte ${n}`, rarity, image_url: null },
});

/** Faux site : pages de 3, total renvoyé avec stats=1. */
function fakeSite(rows: ReturnType<typeof entry>[]) {
  const urls: string[] = [];
  let failFirst: Response | null = null;
  const fetchImpl: FetchLike = async (url) => {
    urls.push(url);
    if (failFirst) {
      const res = failFirst;
      failFirst = null;
      return res;
    }
    const params = new URL(url).searchParams;
    const page = Number(params.get('page'));
    const filter = params.getAll('rarity');
    const matching = filter.length ? rows.filter((r) => filter.includes(r.card.rarity)) : rows;
    const body = {
      collection: matching.slice(page * PAGE, (page + 1) * PAGE),
      total: params.get('stats') === '1' ? matching.length : null,
    };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  return { urls, fetchImpl, failNext: (res: Response) => (failFirst = res) };
}

describe('chemin de collection avec filtres', () => {
  it('ajoute un paramètre rarity par rareté, aucun si toutes sont choisies', () => {
    expect(collectionPagePath(0, { rarities: ['UR', 'L'] })).toBe('/api/my-collection?sort=added&rarity=UR&rarity=L&page=0&stats=1');
    expect(collectionPagePath(2, { rarities: ['C', 'PC', 'R', 'SR', 'UR', 'L'] })).toBe(
      '/api/my-collection?sort=added&page=2&stats=0',
    );
  });
});

describe('chargement complet de la collection', () => {
  let db: WikiMasterDB;
  let sleeps: number[];
  const deps = (fetchImpl: FetchLike) => ({
    fetchImpl,
    now: () => NOW,
    random: () => 0.5,
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
  });

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    sleeps = [];
  });

  afterEach(async () => {
    await db.delete();
  });

  it('lit toutes les pages des raretés choisies, 1,5 s entre deux, et met les prix en file', async () => {
    const site = fakeSite([...Array.from({ length: 7 }, (_, i) => entry(i)), entry(50, 'C')]);
    const result = await loadCollection(db, { rarities: ['R'], fullReload: false }, deps(site.fetchImpl));

    expect(site.urls.map((u) => new URL(u).search)).toEqual([
      '?sort=added&rarity=R&page=0&stats=1',
      '?sort=added&rarity=R&page=1&stats=0',
      '?sort=added&rarity=R&page=2&stats=0',
    ]);
    expect(sleeps).toEqual([1500, 1500]);
    expect(result).toMatchObject({ loadedPages: 3, totalPages: 3, newCopies: 7, saved: 7, reachedEnd: true, pricesQueued: 7 });
    expect(await db.copies.count()).toBe(7);
    expect(await db.cards.count()).toBe(7);
    expect(await db.price_queue.count()).toBe(7);
  });

  it('s’arrête aux exemplaires déjà connus quand le compte tombe juste', async () => {
    const rows = Array.from({ length: 9 }, (_, i) => entry(i));
    await loadCollection(db, { rarities: ['R'], fullReload: false }, deps(fakeSite(rows.slice(2)).fetchImpl));
    expect(await db.copies.count()).toBe(7);

    // Deux nouvelles cartes en tête : la page 0 se termine par des connues, 2 + 7 = 9 = total.
    const site = fakeSite(rows);
    const result = await loadCollection(db, { rarities: ['R'], fullReload: false }, deps(site.fetchImpl));
    expect(result).toMatchObject({ loadedPages: 1, newCopies: 2, stoppedOnKnown: true, reachedEnd: false, removed: 0 });
    expect(await db.copies.count()).toBe(9);
  });

  it('relit tout et retire les exemplaires disparus quand le compte ne tombe pas juste', async () => {
    const rows = Array.from({ length: 6 }, (_, i) => entry(i));
    await loadCollection(db, { rarities: ['R'], fullReload: false }, deps(fakeSite(rows).fetchImpl));
    await db.copies.add({ copy_id: 'vendu', card_id: 'x', rarity: 'R', shiny: false, starred: false, added_at: 0, tags: [] });
    await db.copies.add({ copy_id: 'autre-rarete', card_id: 'y', rarity: 'L', shiny: false, starred: false, added_at: 0, tags: [] });

    const result = await loadCollection(db, { rarities: ['R'], fullReload: false }, deps(fakeSite(rows).fetchImpl));
    expect(result).toMatchObject({ reachedEnd: true, stoppedOnKnown: false, removed: 1 });
    expect(await db.copies.get('vendu')).toBeUndefined();
    expect(await db.copies.get('autre-rarete')).toBeDefined();
  });

  it('attend 2 min sur automation_limit puis relit la même page', async () => {
    const site = fakeSite([entry(1)]);
    site.failNext(new Response(JSON.stringify({ code: 'automation_limit' }), { status: 403 }));
    const progress: (number | null)[] = [];
    const result = await loadCollection(db, { rarities: ['R'], fullReload: true }, {
      ...deps(site.fetchImpl),
      onProgress: (p) => progress.push(p.waitingUntil),
    });
    expect(sleeps[0]).toBe(120_000);
    expect(progress).toContain(NOW + 120_000);
    expect(site.urls).toHaveLength(2);
    expect(result.saved).toBe(1);
  });

  it('lit au-delà de 200 pages (collection de 237 pages)', async () => {
    const rows = Array.from({ length: 237 * PAGE }, (_, i) => entry(i));
    const site = fakeSite(rows);
    const result = await loadCollection(db, { rarities: ['R'], fullReload: true }, deps(site.fetchImpl));
    expect(result).toMatchObject({ loadedPages: 237, totalPages: 237, saved: 237 * PAGE, reachedEnd: true });
    expect(await db.copies.count()).toBe(237 * PAGE);
  });

  it('refuse une sélection vide', async () => {
    await expect(loadCollection(db, { rarities: [], fullReload: false })).rejects.toThrow(/au moins une rareté/);
  });
});

describe('textes de progression', () => {
  const p = { loadedPages: 3, totalPages: 12, newCopies: 14, saved: 30, waitingUntil: null };

  it('formate le bouton et le résumé', () => {
    expect(progressLabel(p, NOW)).toBe('Collection 3/12');
    expect(progressLabel({ ...p, waitingUntil: NOW + 90_000 }, NOW)).toBe('Limite du site, reprise dans 2 min…');
    expect(
      loadSummary({ ...p, rarities: ['R'], total: 36, stoppedOnKnown: false, reachedEnd: true, removed: 1, pricesQueued: 20 }),
    ).toBe('3 pages lues, 14 nouveaux exemplaires, 1 exemplaire vendu ou échangé retiré, 20 prix en file.');
  });
});
