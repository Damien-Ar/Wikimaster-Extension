import { z } from 'zod';
import { type Price, type Rarity } from '../db/schemas';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * À partir de cet écart, en semaines, entre la semaine retenue et la semaine courante, la moyenne est
 * signalée comme vieille : N-3 et N-4 le sont, N-1 et N-2 non.
 */
export const AVERAGE_OUTDATED_FROM_WEEKS = 3;
/**
 * Un prix chargé il y a moins longtemps n'est pas redemandé, même s'il n'est pas de la semaine visée.
 * Étale les rechargements sur la semaine au lieu de tout recharger le lundi.
 */
export const RELOAD_MIN_AGE_MS = 7 * DAY_MS;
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

/** Lundi de la semaine complète précédente : la semaine dont on vise les prix. */
export function previousWeekStart(now: number): string {
  return isoDay(Date.parse(currentWeekStart(now)) - 7 * DAY_MS);
}

/**
 * Convertit une réponse price-history en ligne prices pour la rareté demandée.
 * Rareté absente de la réponse, ou sans semaine valide : carte invendue (count 0).
 */
export function priceFromHistory(cardId: string, rarity: Rarity, json: unknown, now: number): Price {
  const history = priceHistorySchema.parse(json);
  return toPrice(cardId, rarity, pickRecentWeek(history.by_rarity[rarity]?.weekly, now), now);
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

/**
 * Nombre de semaines (lundis UTC) entre la semaine de `statsDate` et la semaine courante :
 * 1 pour la semaine complète précédente (N-1), 2 pour N-2, etc.
 */
export function weeksBeforeCurrent(statsDate: string, now: number): number {
  const week = Date.parse(currentWeekStart(Date.parse(statsDate)));
  return Math.round((Date.parse(currentWeekStart(now)) - week) / (7 * DAY_MS));
}

/** La semaine retenue est N-3 ou plus ancienne (N-4) : moyenne signalée comme vieille (⏳). */
export function isAverageOutdated(price: Pick<Price, 'stats_date'>, now: number): boolean {
  return price.stats_date !== null && weeksBeforeCurrent(price.stats_date, now) >= AVERAGE_OUTDATED_FROM_WEEKS;
}

/** La moyenne retenue repose sur une seule vente : prix peu fiable. */
export function isSingleSale(price: Pick<Price, 'count'>): boolean {
  return price.count === 1;
}

/**
 * Le prix doit être (re)chargé. On vise la semaine complète précédente : un prix de cette semaine-là
 * est à jour. Un prix plus ancien, ou une carte invendue, est rechargé s'il a été chargé il y a
 * plus de 7 jours (pas de rechargement en masse le lundi, pas de boucle sur les invendues).
 */
export function needsReload(price: Pick<Price, 'loaded_at' | 'stats_date'> | undefined, now: number): boolean {
  if (!price) return true;
  const target = previousWeekStart(now);
  if (price.stats_date !== null && price.stats_date >= target) return false;
  return now - price.loaded_at > RELOAD_MIN_AGE_MS;
}
