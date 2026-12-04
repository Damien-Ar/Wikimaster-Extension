import { z } from 'zod';
import { RARITIES, raritySchema, type Price, type Rarity } from '../db/schemas';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Au-delà, la moyenne est signalée comme trop vieille (date de la semaine retenue). */
export const AVERAGE_OUTDATED_AFTER_MS = 14 * DAY_MS;
/** Au-delà, un prix affiché doit être rechargé (date du chargement). Valeur provisoire. */
export const PRICE_RELOAD_AFTER_MS = 3 * DAY_MS;
/** Nombre de semaines complètes regardées avant la semaine courante. */
export const WEEKS_WINDOW = 4;

/**
 * Réponse de GET /api/marketplace/cards/{uuid}/price-history.
 * Seul by_rarity[r].weekly est utilisé ; monthly est ignoré. Chaque semaine est validée à part.
 */
export const priceHistorySchema = z.object({
  computed_at: z.string().nullish(),
  by_rarity: z.record(z.string(), z.object({ weekly: z.array(z.unknown()).nullish() }).nullable()),
});

export const weekSchema = z.object({
  start: z.iso.date(),
  avg: z.number().nonnegative(),
  min: z.number().nonnegative(),
  max: z.number().nonnegative(),
  count: z.number().int().positive(),
});
export type Week = z.infer<typeof weekSchema>;

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Lundi (UTC) de la semaine qui contient `now`, au format AAAA-MM-JJ. */
export function currentWeekStart(now: number): string {
  const d = new Date(now);
  const sinceMonday = (d.getUTCDay() + 6) % 7;
  return isoDay(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - sinceMonday * DAY_MS);
}

/**
 * Semaine retenue : la plus récente parmi les 4 semaines complètes avant la semaine courante.
 * Renvoie null s'il n'y en a pas (que des ventes de plus d'un mois, ou aucune).
 */
export function pickRecentWeek(weekly: readonly unknown[] | null | undefined, now: number): Week | null {
  const thisWeek = currentWeekStart(now);
  const oldest = isoDay(Date.parse(thisWeek) - WEEKS_WINDOW * 7 * DAY_MS);
  let best: Week | null = null;
  for (const raw of weekly ?? []) {
    const parsed = weekSchema.safeParse(raw);
    if (!parsed.success) continue;
    const week = parsed.data;
    if (week.start < oldest || week.start >= thisWeek) continue;
    if (!best || week.start > best.start) best = week;
  }
  return best;
}

/**
 * Convertit une réponse price-history en lignes prices.
 * Une ligne par rareté renvoyée par le site, plus une pour chaque rareté de `alsoRarities`
 * absente de la réponse (invendue).
 */
export function pricesFromHistory(
  cardId: string,
  json: unknown,
  { now, alsoRarities = [] }: { now: number; alsoRarities?: readonly Rarity[] },
): Price[] {
  const history = priceHistorySchema.parse(json);
  const rows = new Map<Rarity, Price>();

  for (const [key, value] of Object.entries(history.by_rarity)) {
    const rarity = raritySchema.safeParse(key);
    if (!rarity.success) continue;
    rows.set(rarity.data, toPrice(cardId, rarity.data, pickRecentWeek(value?.weekly, now), now));
  }
  for (const rarity of alsoRarities) {
    if (!rows.has(rarity)) rows.set(rarity, toPrice(cardId, rarity, null, now));
  }
  return RARITIES.filter((r) => rows.has(r)).map((r) => rows.get(r)!);
}

function toPrice(card_id: string, rarity: Rarity, week: Week | null, loaded_at: number): Price {
  if (!week) {
    return { card_id, rarity, count: 0, avg: null, min: null, max: null, stats_date: null, loaded_at };
  }
  return {
    card_id,
    rarity,
    count: week.count,
    avg: week.avg,
    min: week.min,
    max: week.max,
    stats_date: week.start,
    loaded_at,
  };
}

/** La moyenne date de plus de deux semaines (début de la semaine retenue). */
export function isAverageOutdated(price: Pick<Price, 'stats_date'>, now: number): boolean {
  return price.stats_date !== null && now - Date.parse(price.stats_date) > AVERAGE_OUTDATED_AFTER_MS;
}

/** Le prix doit être (re)chargé avant d'être affiché. */
export function needsReload(price: Pick<Price, 'loaded_at'> | undefined, now: number): boolean {
  return !price || now - price.loaded_at > PRICE_RELOAD_AFTER_MS;
}
