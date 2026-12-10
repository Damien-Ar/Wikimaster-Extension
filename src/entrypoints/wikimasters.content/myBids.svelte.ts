import { browser } from 'wxt/browser';
import { RateLimitedError } from '@/lib/api/client';
import type { Request, TradePrice, TradePricesResponse } from '@/lib/messages';
import {
  applyBidResult,
  bidAmountFor,
  bidPriceRequests,
  bidsAsMarketResponse,
  BidsSessionError,
  currentPrice,
  fetchBalance,
  fetchMyBids,
  nextRefreshDelay,
  parseUserIdFromCookies,
  placeBid,
  priceKey,
  rateLimitPause,
  sellingKeys,
  type MinimumHint,
  type MyBid,
  type MySale,
} from '@/lib/market/myBids';

/** Tant qu'un prix est en file, on redemande son état à ce rythme (comme les badges). */
const PRICE_POLL_MS = 5000;

/** Clés de la première vente déjà journalisées (une fois par page) : forme de `selling` à confirmer. */
let sellingKeysLogged = false;

/**
 * État de la fenêtre « Mes enchères », en mémoire seulement : rien n'est gardé en base pour les enchères
 * (les cartes vues vont dans `cards`, comme pour le marché). Les relectures automatiques n'existent que
 * pendant que la fenêtre est ouverte : destroy() arrête tout (minuteries, écouteur visibilitychange).
 */
export class MyBidsState {
  bids = $state<MyBid[]>([]);
  /** Mes ventes en cours (`selling` de la même réponse). */
  sales = $state<MySale[]>([]);
  userId = $state<string | null>(null);
  balance = $state<number | null>(null);
  loaded = $state(false);
  loading = $state(false);
  error = $state<string | null>(null);
  updatedAt = $state(0);
  /** Limite du site (429, 403 automation_limit) : plus de relecture avant cette date. */
  pausedUntil = $state<number | null>(null);
  /** Session absente : relecture automatique arrêtée jusqu'à « Actualiser ». */
  stopped = $state(false);
  /** Horloge des comptes à rebours, avancée chaque seconde. */
  now = $state(Date.now());
  pending = $state<Record<string, true>>({});
  rowErrors = $state<Record<string, string>>({});
  minHints = $state<Record<string, MinimumHint>>({});
  /** Prix moyens, par clé card_id|rareté. */
  prices = $state<Record<string, TradePrice>>({});

  #destroyed = false;
  #lastReadAt = 0;
  #queued = false;
  /** Change à chaque mise acceptée : une liste lue pendant la mise est périmée. */
  #generation = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #tick: ReturnType<typeof setInterval> | null = null;
  #asked = new Set<string>();
  #lastPricePoll = 0;
  #onVisibility = () => this.#schedule();

  start() {
    document.addEventListener('visibilitychange', this.#onVisibility);
    this.#tick = setInterval(() => {
      this.now = Date.now();
      if (this.now - this.#lastPricePoll >= PRICE_POLL_MS && Object.values(this.prices).some((p) => p.pending)) {
        this.#lastPricePoll = this.now;
        void this.#loadPrices(false);
      }
    }, 1000);
    void this.refresh();
    void this.#readBalance();
  }

  destroy() {
    this.#destroyed = true;
    document.removeEventListener('visibilitychange', this.#onVisibility);
    if (this.#timer) clearTimeout(this.#timer);
    if (this.#tick) clearInterval(this.#tick);
    this.#timer = this.#tick = null;
  }

  /** Relecture automatique désactivée : liste lue sans mise ni vente active, ou session absente. */
  get autoStopped() {
    return this.#delay(this.now) === null;
  }

  /** Relit la liste ; manual : clic sur « Actualiser » (relance aussi après une session expirée). */
  async refresh(manual = false) {
    if (this.#destroyed) return;
    if (manual) this.stopped = false;
    if (this.loading) {
      this.#queued = true;
      return;
    }
    this.loading = true;
    const generation = this.#generation;
    try {
      const { bids, sales, json } = await fetchMyBids();
      if (this.#destroyed || generation !== this.#generation) return;
      this.bids = bids;
      this.sales = sales;
      this.#logSellingKeys(json);
      const ids = new Set(bids.map((b) => b.id));
      for (const id of Object.keys(this.minHints)) if (!ids.has(id)) delete this.minHints[id];
      // Seul l'id du joueur est lu dans le cookie de session, jamais gardé ailleurs qu'ici.
      this.userId = parseUserIdFromCookies(document.cookie);
      this.error = null;
      this.pausedUntil = null;
      this.loaded = true;
      this.updatedAt = Date.now();
      this.#recordCards(json);
      void this.#loadPrices(true);
    } catch (err) {
      if (err instanceof RateLimitedError) this.#pause(err.retryAfterMs);
      else if (err instanceof BidsSessionError) {
        this.stopped = true;
        this.error = err.message;
      } else this.error = `Actualisation impossible : ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      this.#lastReadAt = Date.now();
      this.loading = false;
      if (this.#queued && !this.#destroyed) {
        this.#queued = false;
        void this.refresh();
      } else this.#schedule();
    }
  }

  /** Mise en un clic du minimum, sans confirmation, puis relecture. */
  async bid(auctionId: string) {
    const bid = this.bids.find((b) => b.id === auctionId);
    if (!bid || this.pending[auctionId] || this.#destroyed) return;
    const amount = bidAmountFor(bid, this.minHints[auctionId]);
    this.pending[auctionId] = true;
    delete this.rowErrors[auctionId];
    try {
      const outcome = await placeBid(auctionId, amount);
      if (this.#destroyed) return;
      switch (outcome.kind) {
        case 'placed':
          this.#generation++;
          this.bids = this.bids.map((b) => (b.id === auctionId ? applyBidResult(b, outcome.result, amount, this.userId) : b));
          if (outcome.balance !== null) this.balance = outcome.balance;
          break;
        case 'refused':
          this.rowErrors[auctionId] = outcome.message;
          if (outcome.minimum) this.minHints[auctionId] = { price: currentPrice(bid), amount: outcome.minimum };
          break;
        case 'rate-limited':
          this.rowErrors[auctionId] = 'Limite du site atteinte : mise non envoyée, réessaie plus tard.';
          this.#pause(outcome.waitMs);
          break;
        case 'logged-out':
          this.stopped = true;
          this.error = 'Session expirée, reconnecte-toi à WikiMasters.';
          break;
        case 'error':
          this.rowErrors[auctionId] = outcome.message;
          break;
      }
    } finally {
      delete this.pending[auctionId];
    }
    if (this.#destroyed || this.stopped || this.isPaused) return;
    void this.#readBalance();
    void this.refresh();
  }

  get isPaused() {
    return this.pausedUntil !== null && this.pausedUntil > this.now;
  }

  #pause(retryAfterMs: number) {
    this.pausedUntil = Date.now() + rateLimitPause(retryAfterMs);
    this.error = null;
    this.#schedule();
  }

  #delay(now = Date.now()) {
    return nextRefreshDelay({
      now,
      hidden: document.hidden,
      lastReadAt: this.#lastReadAt,
      pausedUntil: this.pausedUntil,
      stopped: this.stopped,
      loaded: this.loaded,
      bids: this.bids,
      sales: this.sales,
    });
  }

  /** Prochaine relecture : 10 s (onglet visible) ou 30 s (caché) après la dernière, fin de pause, ou rien. */
  #schedule() {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#destroyed || this.loading) return;
    const delay = this.#delay();
    if (delay === null) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.refresh();
    }, delay);
  }

  /** Débogage : noms des clés de la première vente reçue, une seule fois (aucune valeur). */
  #logSellingKeys(json: unknown) {
    if (sellingKeysLogged) return;
    const keys = sellingKeys(json);
    if (!keys) return;
    sellingKeysLogged = true;
    console.info('[WikiMasters] clés de « selling » (Mes ventes en cours) :', keys.join(', '));
  }

  async #readBalance() {
    const balance = await fetchBalance();
    if (balance !== null && !this.#destroyed) this.balance = balance;
  }

  /** Cartes des mises et des ventes enregistrées dans `cards`, comme une liste du marché. */
  #recordCards(json: unknown) {
    const message: Request = { type: 'market:seen', inspect: false, response: bidsAsMarketResponse(json) };
    browser.runtime.sendMessage(message).catch((err) => console.warn('[WikiMasters] cartes des enchères non enregistrées', err));
  }

  /** Prix moyens (clé card_id + snapshot_rarity) ; enqueue : les nouveaux passent en file en priorité écran (p1). */
  async #loadPrices(enqueue: boolean) {
    const requests = bidPriceRequests([...this.bids, ...this.sales]);
    const fresh = requests.filter((r) => !this.#asked.has(priceKey(r.card_id, r.rarity)));
    const wanted = enqueue ? requests : requests.filter((r) => this.prices[priceKey(r.card_id, r.rarity)]?.pending);
    if (!wanted.length) return;
    const message: Request = { type: 'prices:for-keys', requests: wanted, enqueue: enqueue && fresh.length > 0 };
    try {
      const res = (await browser.runtime.sendMessage(message)) as TradePricesResponse;
      if (!res?.ok || this.#destroyed) return;
      for (const r of fresh) this.#asked.add(priceKey(r.card_id, r.rarity));
      for (const p of res.data.prices) this.prices[priceKey(p.card_id, p.rarity)] = p;
    } catch (err) {
      console.warn('[WikiMasters] prix des enchères indisponibles', err);
    }
  }
}
