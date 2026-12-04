import { getJson, RateLimitedError, NotLoggedInError, RATE_LIMIT_WAIT_MS, type FetchLike } from '../api/client';
import type { WikiMasterDB } from '../db/db';
import type { Rarity } from '../db/schemas';
import { needsReload, pricesFromHistory } from './history';

/** Espacement entre deux requêtes de prix (règle de l'ancienne extension). */
export const PRICE_GAP_MIN_MS = 3000;
export const PRICE_GAP_MAX_MS = 5000;
/** Nombre d'attentes de suite sur une limite du site avant d'abandonner. */
export const MAX_RATE_LIMIT_WAITS = 5;

export function priceHistoryPath(cardId: string): string {
  return `/api/marketplace/cards/${encodeURIComponent(cardId)}/price-history`;
}

export type PriceProgress = {
  /** Cartes à charger (celles dont le prix manque ou doit être rechargé). */
  total: number;
  done: number;
  failed: number;
  /** Fin d'une attente imposée par le site (ms epoch), sinon null. */
  waitingUntil: number | null;
};

export type PriceLoadOptions = {
  fetchImpl?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onProgress?: (p: PriceProgress) => void;
  /** Recharger même les prix récents. */
  force?: boolean;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Cartes possédées avec les raretés de leurs exemplaires. */
async function ownedRarities(db: WikiMasterDB): Promise<Map<string, Rarity[]>> {
  const byCard = new Map<string, Set<Rarity>>();
  await db.copies.each((copy) => {
    let set = byCard.get(copy.card_id);
    if (!set) byCard.set(copy.card_id, (set = new Set()));
    set.add(copy.rarity);
  });
  return new Map([...byCard].map(([id, set]) => [id, [...set]]));
}

/**
 * Charge les prix des cartes possédées, une requête à la fois, avec 3 à 5 s entre deux.
 * Sur 429 / 403 automation_limit : attente (Retry-After, 2 min au moins) puis même carte.
 * Une session absente arrête tout ; une autre erreur passe à la carte suivante.
 */
export async function loadOwnedCardPrices(db: WikiMasterDB, options: PriceLoadOptions = {}): Promise<PriceProgress> {
  const { fetchImpl, now = Date.now, sleep = defaultSleep, random = Math.random, onProgress, force = false } = options;

  const owned = await ownedRarities(db);
  // Une carte est sautée si chacune de ses raretés possédées a un prix encore frais.
  const stored = await db.prices.where('card_id').anyOf([...owned.keys()]).toArray();
  const storedByKey = new Map(stored.map((p) => [`${p.card_id}|${p.rarity}`, p]));
  const queue = [...owned].filter(
    ([cardId, rarities]) => force || rarities.some((r) => needsReload(storedByKey.get(`${cardId}|${r}`), now())),
  );

  const progress: PriceProgress = { total: queue.length, done: 0, failed: 0, waitingUntil: null };
  onProgress?.({ ...progress });

  for (let i = 0; i < queue.length; i++) {
    const [cardId, rarities] = queue[i]!;
    if (i > 0) await sleep(PRICE_GAP_MIN_MS + random() * (PRICE_GAP_MAX_MS - PRICE_GAP_MIN_MS));

    let waits = 0;
    for (;;) {
      try {
        const json = await getJson(priceHistoryPath(cardId), fetchImpl);
        await db.prices.bulkPut(pricesFromHistory(cardId, json, { now: now(), alsoRarities: rarities }));
        progress.done += 1;
        break;
      } catch (err) {
        if (err instanceof NotLoggedInError) throw err;
        if (err instanceof RateLimitedError && waits < MAX_RATE_LIMIT_WAITS) {
          waits += 1;
          const waitMs = Math.max(err.retryAfterMs, RATE_LIMIT_WAIT_MS);
          progress.waitingUntil = now() + waitMs;
          onProgress?.({ ...progress });
          await sleep(waitMs);
          progress.waitingUntil = null;
          continue;
        }
        if (err instanceof RateLimitedError) throw err;
        console.warn(`[WikiMasters] prix de ${cardId} indisponible`, err);
        progress.failed += 1;
        break;
      }
    }
    onProgress?.({ ...progress });
  }
  return progress;
}
