import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPackOpening, parsePackOpening } from '../src/lib/collection/packs';
import { formatPullPercent, pullDistribution, readPullStats, recordPulls, resetPullStats } from '../src/lib/collection/pullStats';
import { createDb, pullSchema, type Pull, type WikiMasterDB } from '../src/lib/db';
import pack from './fixtures/packs-open.json';

const NOW = Date.parse('2026-12-04T21:00:00Z');

const pull = (pull_id: string, rarity: Pull['rarity'], shiny = false): Pull => ({ pull_id, card_id: `card-${pull_id}`, rarity, shiny, pulled_at: NOW });

describe('tirages lus dans la réponse de /api/packs/open', () => {
  it('donne une ligne par carte tirée, clé = id de l’exemplaire', () => {
    const { pulls } = parsePackOpening(pack, NOW);
    expect(pulls).toHaveLength(5);
    expect(pulls[0]).toEqual({
      pull_id: '89cb9394-270f-416b-ac2e-2c88c611d9a4',
      card_id: 'c5388055-d95a-4e2a-991d-4ff8830901fe',
      rarity: 'C',
      shiny: false,
      pulled_at: NOW,
    });
    for (const p of pulls) expect(pullSchema.safeParse(p).success).toBe(true);
  });

  it('prend la brillance dans owned_copies et ignore les anciens exemplaires', () => {
    const json = {
      cards: [{ id: 'card-1', wikipedia_title: 'Un', rarity: 'SR', user_card_id: 'new' }],
      owned_copies: [
        { id: 'new', card_id: 'card-1', is_shiny: true },
        { id: 'old', card_id: 'card-1', is_shiny: false },
      ],
    };
    expect(parsePackOpening(json, NOW).pulls.map((p) => [p.pull_id, p.rarity, p.shiny])).toEqual([['new', 'SR', true]]);
  });

  it('sans id d’exemplaire : clé tirée de l’état des paquets, ou tirage ignoré', () => {
    const cards = [
      { id: 'card-1', wikipedia_title: 'Un', rarity: 'C' },
      { id: 'card-1', wikipedia_title: 'Un', rarity: 'C' },
    ];
    const withState = { cards, packs_remaining: 8, packs_last_regen_at: '2026-12-04T20:58:13.983Z' };
    expect(parsePackOpening(withState, NOW).pulls.map((p) => p.pull_id)).toEqual([
      'pack:2026-12-04T20:58:13.983Z:8:0',
      'pack:2026-12-04T20:58:13.983Z:8:1',
    ]);
    expect(parsePackOpening({ cards }, NOW).pulls).toEqual([]);
  });
});

describe('journal des tirages', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
  });

  afterEach(async () => {
    await db.delete();
  });

  it('enregistre le paquet de la trame et ne compte pas deux fois une réponse rejouée', async () => {
    expect((await applyPackOpening(db, pack, NOW)).pulled).toBe(5);
    expect(await db.pulls.count()).toBe(5);
    expect(await db.pulls.where('rarity').equals('C').count()).toBe(5);

    expect((await applyPackOpening(db, pack, NOW + 60_000)).pulled).toBe(0);
    expect(await db.pulls.count()).toBe(5);
    // La date du tirage reste celle de la première réception.
    expect((await db.pulls.get('89cb9394-270f-416b-ac2e-2c88c611d9a4'))?.pulled_at).toBe(NOW);
    expect(await db.pulls.where('pulled_at').above(NOW).count()).toBe(0);

    const stats = await readPullStats(db);
    expect(stats.total).toBe(5);
    expect(stats.counts).toEqual({ C: 5, PC: 0, R: 0, SR: 0, UR: 0, L: 0 });
    expect(stats.percents.C).toBe(100);
  });

  it('ignore les doublons d’un même lot', async () => {
    expect(await recordPulls(db, [pull('a', 'C'), pull('a', 'C'), pull('b', 'R')])).toBe(2);
    expect(await recordPulls(db, [])).toBe(0);
  });

  it('calcule la répartition par rareté', async () => {
    await recordPulls(db, [pull('1', 'C'), pull('2', 'C'), pull('3', 'C'), pull('4', 'C'), pull('5', 'PC'), pull('6', 'UR', true)]);
    const stats = await readPullStats(db);
    expect(stats.total).toBe(6);
    expect(stats.counts).toEqual({ C: 4, PC: 1, R: 0, SR: 0, UR: 1, L: 0 });
    expect(stats.percents.C).toBeCloseTo(66.667, 2);
    expect(stats.percents.PC).toBeCloseTo(16.667, 2);
    expect(stats.percents.R).toBe(0);
  });

  it('se réinitialise', async () => {
    await applyPackOpening(db, pack, NOW);
    await resetPullStats(db);
    expect(await db.pulls.count()).toBe(0);
    expect(await readPullStats(db)).toEqual(pullDistribution({}));
    // Les exemplaires du paquet restent dans la collection.
    expect(await db.copies.count()).toBe(5);
  });
});

describe('répartition et affichage', () => {
  it('vaut 0 partout sans tirage', () => {
    expect(pullDistribution({})).toEqual({
      counts: { C: 0, PC: 0, R: 0, SR: 0, UR: 0, L: 0 },
      total: 0,
      percents: { C: 0, PC: 0, R: 0, SR: 0, UR: 0, L: 0 },
    });
  });

  it('donne des pourcentages dont la somme fait 100', () => {
    const stats = pullDistribution({ C: 1, R: 1, L: 1 });
    expect(stats.total).toBe(3);
    expect(Object.values(stats.percents).reduce((a, b) => a + b, 0)).toBeCloseTo(100, 10);
  });

  it('formate comme le legacy (fr-FR, 0 à 1 décimale)', () => {
    expect(formatPullPercent(100)).toBe('100 %');
    expect(formatPullPercent(100 / 3)).toBe('33,3 %');
    expect(formatPullPercent(12.5)).toBe('12,5 %');
    expect(formatPullPercent(0)).toBe('0 %');
  });
});
