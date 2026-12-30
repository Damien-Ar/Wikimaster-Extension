import { getJson, NotLoggedInError, RATE_LIMIT_WAIT_MS, RateLimitedError, type FetchLike } from '../api/client';
import type { WikiMasterDB } from '../db/db';
import { priceFromHistory } from './history';

/** Espacement entre deux requêtes de prix (règle de l'ancienne extension). */
export const PRICE_GAP_MIN_MS = 3000;
export const PRICE_GAP_MAX_MS = 5000;
/** Pause quand la session du site manque, avant un nouvel essai. */
export const LOGIN_RETRY_MS = 5 * 60 * 1000;
/** Une demande qui échoue autant de fois (erreur serveur, réponse invalide) est abandonnée. */
export const MAX_ATTEMPTS = 3;

/** Nombre de prochains prix montrés dans le popup. */
export const NEXT_SHOWN = 3;

export function priceHistoryPath(cardId: string): string {
  return `/api/marketplace/cards/${encodeURIComponent(cardId)}/price-history`;
}

/** État persistant du job, pour survivre au sommeil du service worker. */
export type WorkerState = {
  pausedUntil: number | null;
  pauseReason: string | null;
  lastRequestAt: number;
};
export const INITIAL_WORKER_STATE: WorkerState = { pausedUntil: null, pauseReason: null, lastRequestAt: 0 };

export type WorkerDeps = {
  db: WikiMasterDB;
  loadState: () => Promise<WorkerState>;
  saveState: (state: WorkerState) => Promise<void>;
  /** Vrai : chargement coupé par le joueur, aucune requête ne part (la file est gardée). */
  isDisabled?: () => Promise<boolean>;
  /** Programme un réveil (alarme) pour reprendre après une pause. */
  wakeAt: (when: number) => void;
  fetchImpl?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

export type WorkerStatus = {
  state: 'idle' | 'running' | 'paused' | 'disabled';
  queued: number;
  pausedUntil: number | null;
  pauseReason: string | null;
  /** Prochains prix de la file, dans l'ordre où ils partiront. */
  next: { card_id: string; name: string | null; rarity: string; priority: number }[];
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Job unique qui dépile la file des prix, une requête à la fois, 3 à 5 s entre deux.
 * Toutes les parties de l'extension passent par la file, donc partagent ce rythme.
 */
export class PriceWorker {
  private current: Promise<void> | null = null;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(private readonly deps: WorkerDeps) {
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? defaultSleep;
    this.random = deps.random ?? Math.random;
  }

  get running(): boolean {
    return this.current !== null;
  }

  /** Lance le job s'il ne tourne pas déjà ; renvoie sa fin. */
  kick(): Promise<void> {
    this.current ??= this.run().finally(() => {
      this.current = null;
    });
    return this.current;
  }

  async status(): Promise<WorkerStatus> {
    const { db } = this.deps;
    const [disabled, state, queued, first] = await Promise.all([
      this.deps.isDisabled?.() ?? false,
      this.deps.loadState(),
      db.price_queue.count(),
      db.price_queue.orderBy('[priority+enqueued_at]').limit(NEXT_SHOWN).toArray(),
    ]);
    const cards = await db.cards.bulkGet(first.map((q) => q.card_id));
    const paused = state.pausedUntil !== null && state.pausedUntil > this.now();
    return {
      state: disabled ? 'disabled' : paused ? 'paused' : this.running ? 'running' : 'idle',
      queued,
      pausedUntil: paused ? state.pausedUntil : null,
      pauseReason: paused ? state.pauseReason : null,
      next: first.map((q, i) => ({ card_id: q.card_id, name: cards[i]?.name ?? null, rarity: q.rarity, priority: q.priority })),
    };
  }

  private async run(): Promise<void> {
    const { db } = this.deps;
    for (;;) {
      const state = await this.deps.loadState();
      if (state.pausedUntil !== null && state.pausedUntil > this.now()) {
        this.deps.wakeAt(state.pausedUntil);
        return;
      }

      const item = await db.price_queue.orderBy('[priority+enqueued_at]').first();
      if (!item) return;

      const gap = PRICE_GAP_MIN_MS + this.random() * (PRICE_GAP_MAX_MS - PRICE_GAP_MIN_MS);
      const wait = state.lastRequestAt + gap - this.now();
      if (wait > 0) await this.sleep(wait);
      // Vérifié juste avant la requête : la case peut avoir été cochée pendant l'attente.
      if (await this.deps.isDisabled?.()) return;

      // Une seule requête sert toutes les raretés en file pour cette carte.
      const sameCard = await db.price_queue.where('card_id').equals(item.card_id).toArray();
      try {
        const json = await getJson(priceHistoryPath(item.card_id), this.deps.fetchImpl);
        const at = this.now();
        await this.deps.saveState({ ...state, pausedUntil: null, pauseReason: null, lastRequestAt: at });
        const prices = sameCard.map((q) => priceFromHistory(q.card_id, q.rarity, json, at));
        await db.transaction('rw', db.prices, db.price_queue, async () => {
          await db.prices.bulkPut(prices);
          await db.price_queue.bulkDelete(sameCard.map((q) => [q.card_id, q.rarity] as [string, typeof q.rarity]));
        });
      } catch (err) {
        const at = this.now();
        if (err instanceof RateLimitedError || err instanceof NotLoggedInError) {
          const pausedUntil =
            at + (err instanceof RateLimitedError ? Math.max(err.retryAfterMs, RATE_LIMIT_WAIT_MS) : LOGIN_RETRY_MS);
          await this.deps.saveState({ pausedUntil, pauseReason: err.message, lastRequestAt: at });
          this.deps.wakeAt(pausedUntil);
          return;
        }
        await this.deps.saveState({ ...state, lastRequestAt: at });
        console.warn(`[WikiMasters] prix de ${item.card_id} (${item.rarity}) indisponible`, err);
        const key: [string, typeof item.rarity] = [item.card_id, item.rarity];
        if (item.attempts + 1 >= MAX_ATTEMPTS) await db.price_queue.delete(key);
        // Retour en fin de file pour sa priorité.
        else await db.price_queue.update(key, { attempts: item.attempts + 1, enqueued_at: at });
      }
    }
  }
}
