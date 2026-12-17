import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type WikiMasterDB } from '../src/lib/db';
import { createListing, type ListingRequest } from '../src/lib/market/listing';
import { buildSaleData, closeSale, forgetCard, openSale, readSalePage, recordListing, SALE_PAGE_SIZE, saleTagOptions, SALE_SESSION_TTL_MS, UNTAGGED } from '../src/lib/market/sale';

const NOW = Date.parse('2026-12-04T20:00:00Z');
const copy = (copy_id: string, card_id: string, over: Partial<{ starred: boolean; tags: string[] }> = {}) => ({
  copy_id, card_id, rarity: 'R' as const, shiny: false, starred: false, added_at: 0, tags: [] as string[], ...over,
});
const card = (card_id: string, name: string) => ({
  card_id, name, rarity: 'R' as const, image_url: `https://img/${card_id}.jpg`, hide_image: false,
  wikipedia_url: null, category: null, atk: null, def: null, updated_at: 0,
});
const price = (card_id: string, avg: number | null) => ({
  card_id, rarity: 'R' as const, count: avg === null ? 0 : 3, avg, min: avg, max: avg,
  stats_date: avg === null ? null : '2026-11-23', loaded_at: NOW,
});

describe('données de la vente rapide', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    await db.tags.put({ tag_id: 't1', name: 'Échange', color: '#f00', updated_at: 0 });
    await db.cards.bulkPut([card('a', 'Alpha'), card('b', 'Bravo'), card('c', 'Charlie'), card('d', 'Delta')]);
    await db.copies.bulkPut([
      copy('a1', 'a', { starred: true }),
      copy('a2', 'a', { tags: ['t1'] }),
      copy('b1', 'b'),
      copy('c1', 'c'),
      copy('d1', 'd'),
    ]);
    await db.prices.bulkPut([price('a', 100), price('b', 500), price('c', null)]);
  });

  afterEach(async () => {
    await db.delete();
  });

  it('filtre avant la lecture : sans étiquette, une étiquette, favoris', async () => {
    const ids = async (filter: { tag: string; starredOnly: boolean }) => (await buildSaleData(db, NOW, filter)).rows.map((r) => r.card_id).sort();
    expect(await ids({ tag: UNTAGGED, starredOnly: false })).toEqual(['b', 'c', 'd']);
    expect(await ids({ tag: 't1', starredOnly: false })).toEqual(['a']);
    expect(await ids({ tag: '', starredOnly: true })).toEqual(['a']);
    expect(await ids({ tag: UNTAGGED, starredOnly: true })).toEqual([]);
    // Seuls les prix des cartes filtrées sont mis en file.
    await db.price_queue.clear();
    expect((await buildSaleData(db, NOW, { tag: 't1', starredOnly: false })).pricesQueued).toBe(0);
  });

  it('envoie le classement par pages : résumé, rang absolu, expiration', async () => {
    await db.cards.bulkPut(Array.from({ length: 120 }, (_, i) => card(`z${i}`, `Zeta ${String(i).padStart(3, '0')}`)));
    await db.copies.bulkPut(Array.from({ length: 120 }, (_, i) => copy(`zc${i}`, `z${i}`)));
    await db.prices.bulkPut(Array.from({ length: 120 }, (_, i) => price(`z${i}`, 1000 + i)));

    const opened = await openSale(db, NOW, undefined, { id: 's1' });
    // Classement : 120 + a (100) + b (500) + c (invendue) = 123 cartes avec un prix ; d sans prix n'y est pas.
    expect(opened.summary).toEqual({ visible: 123, ranked: 123, priced: 122, all: 124 });
    expect(opened.rows).toHaveLength(SALE_PAGE_SIZE);
    expect(opened.rows[0]).toMatchObject({ card_id: 'z119', rank: 0 });

    const second = readSalePage('s1', SALE_PAGE_SIZE, NOW)!;
    expect(second[0]!.rank).toBe(SALE_PAGE_SIZE);
    expect(readSalePage('s1', 100, NOW)).toHaveLength(23);
    expect(readSalePage('inconnue', 0, NOW)).toBeNull();

    // Avec un filtre : toutes les cartes qui le passent, sans prix comprises.
    const untagged = await openSale(db, NOW, { tag: UNTAGGED, starredOnly: false }, { id: 's2' });
    expect(untagged.summary.visible).toBe(untagged.summary.all);
    expect(readSalePage('s1', 0, NOW)).toBeNull(); // remplacée par la nouvelle ouverture

    expect(readSalePage('s2', 0, NOW + SALE_SESSION_TTL_MS + 1)).toBeNull();
    await openSale(db, NOW, undefined, { id: 's3' });
    closeSale('s3');
    expect(readSalePage('s3', 0, NOW)).toBeNull();
  });

  it('liste les étiquettes portées, avec leur nombre d’exemplaires', async () => {
    await db.tags.put({ tag_id: 't2', name: 'Vide', color: null, updated_at: 0 });
    expect(await saleTagOptions(db)).toEqual([{ tag_id: 't1', name: 'Échange', color: '#f00', updated_at: 0, copies: 1 }]);
  });

  it('regroupe par carte, trie par prix décroissant et met les prix manquants en file', async () => {
    const data = await buildSaleData(db, NOW);
    expect(data.rows.map((r) => [r.card_id, r.average, r.priced])).toEqual([
      ['b', 500, true],
      ['a', 100, true],
      ['c', null, true],
      ['d', null, false],
    ]);
    // Le prix enregistré suit la ligne : infobulle, ⏳ et « une seule vente » dans la fenêtre.
    expect(data.rows.map((r) => r.price?.avg ?? null)).toEqual([500, 100, null, null]);
    expect(data.rows[3]!.price).toBeNull();
    const alpha = data.rows[1]!;
    expect(alpha).toMatchObject({ count: 2, starred: true, image_url: 'https://img/a.jpg' });
    // Non favori d'abord.
    expect(alpha.copies.map((c) => c.copy_id)).toEqual(['a2', 'a1']);
    expect(alpha.tags.map((t) => t.name)).toEqual(['Échange']);
    expect(data.pricesQueued).toBe(1);
    expect(await db.price_queue.get(['d', 'R'])).toBeDefined();
  });

  it('retire l’exemplaire vendu et les exemplaires périmés', async () => {
    await recordListing(db, { copy_id: 'a2', stale: [] });
    expect(await db.copies.get('a2')).toBeUndefined();
    // L'autre exemplaire, non concerné, reste.
    expect(await db.copies.get('a1')).toBeDefined();

    // Les exemplaires qui se sont révélés périmés partent aussi.
    await recordListing(db, { copy_id: 'b1', stale: ['a1'] });
    expect(await db.copies.get('a1')).toBeUndefined();
    expect(await db.copies.get('b1')).toBeUndefined();
    await forgetCard(db, 'c');
    expect(await db.copies.get('c1')).toBeUndefined();
    expect(await db.copies.get('d1')).toBeDefined();
  });
});

describe('mise en vente', () => {
  type Call = { url: string; method: string; body?: unknown };
  /** Faux site : ventes en cours, recherche de collection, et POST /api/marketplace. */
  function site(opts: {
    mine?: string[];
    search?: { id: string; card_id: string; starred?: boolean }[];
    post?: (body: { card_id: string }) => Response;
  }) {
    const calls: Call[] = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url: url.replace('https://www.wiki-masters.com', ''), method, body });
      if (url.endsWith('/api/marketplace/mine')) {
        return new Response(JSON.stringify({ selling: (opts.mine ?? []).map((id) => ({ user_card_id: id })) }));
      }
      if (url.includes('/api/my-collection')) {
        const rows = opts.search ?? [];
        return new Response(JSON.stringify({ collection: rows, total: rows.length }));
      }
      if (method === 'POST') return opts.post?.(body) ?? new Response(JSON.stringify({ auction: { id: 'L9' } }));
      return new Response('{}', { status: 404 });
    };
    return { calls, fetchImpl };
  }
  const request = (over: Partial<ListingRequest> = {}): ListingRequest => ({
    card_id: 'a', name: 'Alpha', copies: [{ copy_id: 'a2', starred: false }, { copy_id: 'a1', starred: true }],
    amount: 150, durationMinutes: 60, ...over,
  });

  it('met en vente l’exemplaire connu non favori, avec le prix et la durée', async () => {
    const s = site({});
    const outcome = await createListing(request(), { fetchImpl: s.fetchImpl });
    expect(outcome).toEqual({ kind: 'listed', copy_id: 'a2', stale: [] });
    expect(s.calls.at(-1)).toEqual({ url: '/api/marketplace', method: 'POST', body: { card_id: 'a2', base_amount: 150, duration_minutes: 60 } });
  });

  it('demande confirmation quand le seul exemplaire disponible est en favori, sans rien envoyer', async () => {
    const s = site({ mine: ['a2'] });
    const outcome = await createListing(request(), { fetchImpl: s.fetchImpl });
    expect(outcome).toEqual({ kind: 'needs-starred', copy_id: 'a1', stale: ['a2'] });
    expect(s.calls.some((c) => c.method === 'POST')).toBe(false);

    const confirmed = await createListing(request({ allowStarred: true, copy_id: 'a1' }), { fetchImpl: s.fetchImpl });
    expect(confirmed).toMatchObject({ kind: 'listed', copy_id: 'a1' });
  });

  it('cherche un autre exemplaire sur le site quand l’identifiant est périmé, et réessaie une fois', async () => {
    const s = site({
      search: [{ id: 'a3', card_id: 'a' }],
      post: (body) =>
        body.card_id === 'a2'
          ? new Response(JSON.stringify({ error: 'Vous ne possédez pas cette carte' }), { status: 400 })
          : new Response(JSON.stringify({ id: 'L3' })),
    });
    const outcome = await createListing(request({ copies: [{ copy_id: 'a2', starred: false }] }), { fetchImpl: s.fetchImpl });
    expect(outcome).toEqual({ kind: 'listed', copy_id: 'a3', stale: ['a2'] });
    expect(s.calls.filter((c) => c.method === 'POST')).toHaveLength(2);
  });

  it('signale une carte plus possédée ou déjà en vente', async () => {
    const gone = site({ search: [] });
    expect((await createListing(request({ copies: [] }), { fetchImpl: gone.fetchImpl })).kind).toBe('not-owned');

    const listed = site({ mine: ['a3'], search: [{ id: 'a3', card_id: 'a' }] });
    expect((await createListing(request({ copies: [] }), { fetchImpl: listed.fetchImpl })).kind).toBe('already-listed');
  });

  it('refuse un prix ou une durée invalide sans appeler le site', async () => {
    const s = site({});
    expect((await createListing(request({ amount: 0 }), { fetchImpl: s.fetchImpl })).kind).toBe('error');
    expect(s.calls).toHaveLength(0);
  });

  it('reconnaît la limite d’enchères actives', async () => {
    const message = "Limite de 5 enchères actives atteinte. Annulez ou attendez la fin d'une vente pour en lancer une nouvelle.";
    const s = site({ post: () => new Response(JSON.stringify({ error: message }), { status: 400 }) });
    expect(await createListing(request(), { fetchImpl: s.fetchImpl })).toEqual({ kind: 'auction-limit', limit: 5, message });
  });

  it('remonte l’erreur du site', async () => {
    const s = site({ post: () => new Response(JSON.stringify({ error: 'Solde insuffisant' }), { status: 400 }) });
    expect(await createListing(request(), { fetchImpl: s.fetchImpl })).toEqual({
      kind: 'error', message: 'Solde insuffisant', ownershipError: false, stale: [],
    });
  });
});
