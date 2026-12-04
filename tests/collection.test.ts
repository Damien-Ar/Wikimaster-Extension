import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NotLoggedInError, RateLimitedError, type FetchLike } from '../src/lib/api/client';
import { collectionPagePath, parseCollectionPage } from '../src/lib/collection/api';
import { loadFirstCollectionPage } from '../src/lib/collection/load';
import { createDb, type WikiMasterDB } from '../src/lib/db';
import realPage from './fixtures/my-collection-page.json';

const CARD = '0b8f3a52-6c1d-4f4e-9a57-2f0c1e7d9b10';

const entry = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  card_id: CARD,
  starred: false,
  is_shiny: false,
  count: 1,
  obtained_at: '2026-11-30T10:00:00.000Z',
  tags: [{ id: 't1', name: 'Échange', color: '#f00' }],
  card: {
    id: CARD,
    wikipedia_title: 'Tour Eiffel',
    rarity: 'SR',
    image_url: 'https://upload.wikimedia.org/eiffel.jpg',
    wikipedia_url: 'https://fr.wikipedia.org/wiki/Tour_Eiffel',
  },
  ...overrides,
});

const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('réponse de /api/my-collection', () => {
  it('construit le chemin de la première page', () => {
    expect(collectionPagePath(0)).toBe('/api/my-collection?sort=added&page=0&stats=1');
    expect(collectionPagePath(3)).toBe('/api/my-collection?sort=added&page=3&stats=0');
  });

  it('convertit les entrées en lignes copies', () => {
    const { copies, rejected, total } = parseCollectionPage({ collection: [entry(1, { is_shiny: true })], total: 120 });
    expect(rejected).toEqual([]);
    expect(total).toBe(120);
    expect(copies).toEqual([
      {
        copy_id: '00000000-0000-4000-8000-000000000001',
        card_id: CARD,
        rarity: 'SR',
        shiny: true,
        starred: false,
        added_at: Date.parse('2026-11-30T10:00:00.000Z'),
        tags: ['t1'],
      },
    ]);
  });

  it('lit une vraie réponse du site (total null avec stats=0)', () => {
    const { copies, tags, rejected, grouped, total } = parseCollectionPage(realPage, 7);
    expect(tags).toEqual([
      { tag_id: 'c1c18222-4d9e-423c-a2ec-c8e8df0b183e', name: 'Personnalité', color: '#a78bfa', updated_at: 7 },
    ]);
    expect(rejected).toEqual([]);
    expect(grouped).toBe(0);
    expect(total).toBeNull();
    expect(copies).toEqual([
      {
        copy_id: '339f133f-3e52-4171-ac66-cd87792a0462',
        card_id: '898cb1f2-ff6c-4aa1-9336-90f8adbfab39',
        rarity: 'C',
        shiny: false,
        starred: false,
        added_at: Date.parse('2026-12-04T19:02:08.099865+00:00'),
        tags: ['c1c18222-4d9e-423c-a2ec-c8e8df0b183e'],
      },
    ]);
  });

  it('extrait chaque carte une seule fois', () => {
    const { cards } = parseCollectionPage(realPage, 42);
    expect(cards).toEqual([
      {
        card_id: '898cb1f2-ff6c-4aa1-9336-90f8adbfab39',
        name: 'Ayala Pines',
        rarity: 'C',
        image_url: realPage.collection[0]!.card.image_url,
        hide_image: false,
        wikipedia_url: 'https://fr.wikipedia.org/wiki/Ayala_Pines',
        category: 'psychologue clinicienne',
        atk: 1729,
        def: 4095,
        updated_at: 42,
      },
    ]);
    expect(parseCollectionPage({ collection: [entry(1), entry(2)] }).cards).toHaveLength(1);
  });

  it('compte les entrées qui regroupent plusieurs exemplaires', () => {
    expect(parseCollectionPage({ collection: [entry(1, { count: 3 })] }).grouped).toBe(1);
  });

  it('accepte les étiquettes imbriquées et une image absente', () => {
    const raw = entry(2, { tags: [{ tag: { id: 't2', name: 'Favori ', color: null } }], card: { ...entry(2).card, image_url: null } });
    const { copies, cards } = parseCollectionPage({ collection: [raw] });
    expect(copies[0]?.tags).toEqual(['t2']);
    expect(cards[0]?.image_url).toBeNull();
  });

  it('collecte les étiquettes des entrées et de tagOptions', () => {
    const { tags } = parseCollectionPage(
      {
        collection: [entry(1), entry(2)],
        tagOptions: [{ id: 't9', name: 'Monuments', color: '#0af', cardCount: 12 }, { name: 'sans id' }],
      },
      42,
    );
    expect(tags).toEqual([
      { tag_id: 't9', name: 'Monuments', color: '#0af', updated_at: 42 },
      { tag_id: 't1', name: 'Échange', color: '#f00', updated_at: 42 },
    ]);
  });

  it('ignore une entrée invalide sans perdre les autres', () => {
    const bad = entry(3, { card: { ...entry(3).card, rarity: 'XX' } });
    const { copies, rejected } = parseCollectionPage({ collection: [entry(1), bad] });
    expect(copies).toHaveLength(1);
    expect(rejected.map((r) => r.index)).toEqual([1]);
  });

  it('rejette une réponse sans tableau collection', () => {
    expect(() => parseCollectionPage({ error: 'oups' })).toThrow();
  });
});

describe('chargement de la première page', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
  });

  afterEach(async () => {
    await db.delete();
  });

  it('appelle le site avec les cookies et écrit les exemplaires', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({ collection: [entry(1), entry(2)], total: 2 });
    };

    const result = await loadFirstCollectionPage(db, fetchImpl);

    expect(calls[0]?.url).toBe('https://www.wiki-masters.com/api/my-collection?sort=added&page=0&stats=1');
    expect(calls[0]?.init?.credentials).toBe('include');
    expect(result).toEqual({ saved: 2, cards: 1, rejected: 0, total: 2 });
    expect((await db.cards.get(CARD))?.name).toBe('Tour Eiffel');
    expect(await db.tags.get('t1')).toMatchObject({ name: 'Échange' });
    expect(await db.copies.where('tags').equals('t1').count()).toBe(2);
    expect(await db.copies.where({ card_id: CARD, rarity: 'SR' }).count()).toBe(2);

    // Relancer ne crée pas de doublons : copy_id est la clé.
    await loadFirstCollectionPage(db, fetchImpl);
    expect(await db.copies.count()).toBe(2);
  });

  it('signale une session absente', async () => {
    const fetchImpl: FetchLike = async () => jsonResponse({ error: 'Non autorisé' }, 401);
    await expect(loadFirstCollectionPage(db, fetchImpl)).rejects.toBeInstanceOf(NotLoggedInError);
  });

  it('signale la limite du site (403 automation_limit) avec 2 min d’attente par défaut', async () => {
    const fetchImpl: FetchLike = async () => jsonResponse({ code: 'automation_limit' }, 403);
    const err = await loadFirstCollectionPage(db, fetchImpl).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitedError);
    expect((err as RateLimitedError).retryAfterMs).toBe(120_000);
  });

  it('utilise Retry-After sur un 429', async () => {
    const fetchImpl: FetchLike = async () => jsonResponse({}, 429, { 'retry-after': '30' });
    const err = await loadFirstCollectionPage(db, fetchImpl).catch((e: unknown) => e);
    expect((err as RateLimitedError).retryAfterMs).toBe(30_000);
  });
});
