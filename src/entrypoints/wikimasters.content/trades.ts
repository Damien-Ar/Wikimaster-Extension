import { browser } from 'wxt/browser';
import { parseUserIdFromCookies } from '@/lib/api/user';
import type { CardPreviewInfo, Request, Response, Trade, TradePrice, TradePricesResponse } from '@/lib/messages';
import { PAGE_MESSAGE_SOURCE, type TradesReplayRequest } from '@/lib/market/siteListing';
import { applySingleSale, badgeView, formatW } from '@/lib/prices/display';
import { normalizeTitle } from '@/lib/prices/lookup';
import { sideValue, tradeMatchScore, type TradeSide } from '@/lib/trades/trades';

/**
 * Page /trades : valeur des échanges et mini-cartes, repris de features/trades.js du legacy.
 * - « Valeurs » : bouton sous chaque échange ; il ouvre un panneau à deux colonnes (un côté par joueur) avec le prix
 *   moyen de chaque carte, les WikiBidous ajoutés et le total. Les prix passent en file en p1 à l'ouverture.
 * - Mini-cartes : chaque nom de carte tronqué de la liste (pastille colorée par rareté) est précédé d'une mini-carte
 *   (image, rareté, titre complet) ; le CSS du legacy masque alors la pastille.
 * Les échanges viennent de GET /api/trades lu par la page ; ils restent en mémoire de l'onglet.
 */

export const isTradesPage = () => location.pathname === '/trades' || location.pathname.startsWith('/trades/');

const DETAIL_LABEL = "Voir le détail de l'échange";
const CONTROLS_CLASS = 'wm-trade-values-controls';
const PANEL_CLASS = 'wm-trade-values-panel';
const PREVIEW_CLASS = 'wm-trade-preview-card';
/** Pastille d'une carte dans la liste des échanges : titre complet en attribut, couleur de rareté en variable CSS. */
const CHIP_SELECTOR = 'span[title][style*="--color-rarity-"]';
/** Sans réponse de /api/trades vue par la page après ce délai, l'extension la lit une fois elle-même (comme le legacy). */
const READ_DELAY_MS = 2500;

const sameText = (a: string | null | undefined, b: string) => normalizeTitle(a ?? '').replace(/[’]/g, "'") === b;

/** Fenêtre « Détail de l'échange » du site (ses cartes reçoivent les badges de prix ordinaires). */
export function tradeDetailModal(): Element | null {
  if (!isTradesPage()) return null;
  const heading = [...document.querySelectorAll('h2')].find((el) => sameText(el.textContent, "Détail de l'échange"));
  if (!heading) return null;
  return heading.closest('div[class*="fixed"][class*="inset-0"]') ?? heading.parentElement?.parentElement ?? null;
}

/** Blocs d'échange de la liste : un .card-frame qui contient le bouton « Voir le détail de l'échange ». */
function tradeElements(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.card-frame')].filter((el) =>
    [...el.querySelectorAll('button[aria-label]')].some((b) => sameText(b.getAttribute('aria-label'), DETAIL_LABEL)),
  );
}

const priceKey = (item: { card_id: string; rarity: string }) => `${item.card_id}|${item.rarity}`;
const plural = (n: number, word: string) => `${n.toLocaleString('fr-FR')} ${word}${n > 1 ? 's' : ''}`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const spinner = () => el('span', 'wm-average-spinner');

function rarityOfChip(chip: Element): string {
  const match = (chip.getAttribute('style') ?? '').match(/--color-rarity-([a-z]+)\)/i);
  return match ? match[1]!.toUpperCase() : '';
}

function createPreview(title: string, rarity: string, imageUrl: string | null): HTMLElement {
  const preview = el('div', PREVIEW_CLASS);
  preview.dataset.rarity = rarity;
  const art = el('div', 'wm-trade-preview-art');
  if (imageUrl) {
    const image = el('img', 'wm-trade-preview-image');
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.src = imageUrl;
    image.addEventListener(
      'error',
      () => {
        image.remove();
        art.classList.add('is-fallback');
      },
      { once: true },
    );
    art.append(image);
  } else {
    art.classList.add('is-fallback');
  }
  const initials = title
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0] ?? '')
    .join('')
    .toUpperCase();
  art.append(el('span', 'wm-trade-preview-fallback', initials), el('span', 'wm-trade-preview-rarity', rarity || '—'));
  preview.append(art, el('span', 'wm-trade-preview-title', title));
  return preview;
}

export function createTradesView() {
  let trades: Trade[] = [];
  const byId = new Map<string, Trade>();
  /** Échanges dont le panneau « Valeurs » est ouvert. */
  const open = new Set<string>();
  /** Prix connus, clé card_id|rareté. */
  const prices = new Map<string, TradePrice>();
  /** Fiches lues dans la base pour les pastilles absentes des échanges en mémoire (null : aucune). */
  const previews = new Map<string, CardPreviewInfo[] | null>();
  const previewAsk = new Set<string>();
  let previewTimer: ReturnType<typeof setTimeout> | null = null;
  /** Réponse de /api/trades reçue depuis l'arrivée sur /trades. */
  let seenOnPage = false;
  let readTimer: ReturnType<typeof setTimeout> | null = null;

  const send = <T>(message: Request) => browser.runtime.sendMessage(message) as Promise<T>;

  /** Réponse de /api/trades (lue par la page, ou par nous) : cartes enregistrées, échanges gardés en mémoire. */
  function seen(response: unknown) {
    if (isTradesPage()) seenOnPage = true;
    send<Response<Trade[]>>({ type: 'trades:seen', response, user_id: parseUserIdFromCookies(document.cookie) })
      .then((res) => {
        if (!res?.ok) return;
        trades = res.data;
        byId.clear();
        for (const t of trades) byId.set(t.trade_id, t);
        for (const id of [...open]) if (!byId.has(id)) open.delete(id);
        // De nouvelles cartes sont dans la base : les mini-cartes sans image peuvent en trouver une.
        previews.clear();
        sync();
        if (open.size) void loadPrices([...open], false);
      })
      .catch((err) => console.warn('[WikiMasters] lecture des échanges impossible', err));
  }

  /**
   * La page lit normalement /api/trades elle-même. Si sa réponse est arrivée avant que ce script écoute, le hook la renvoie ;
   * sinon (page rendue côté serveur), une seule lecture par visite, comme le legacy (fetchTrades).
   */
  function ensureRead() {
    if (seenOnPage || readTimer) return;
    const ask: TradesReplayRequest = { source: PAGE_MESSAGE_SOURCE, type: 'trades-replay-request' };
    window.postMessage(ask, location.origin);
    readTimer = setTimeout(() => {
      if (!isTradesPage() || seenOnPage) return;
      fetch('/api/trades', { credentials: 'include', headers: { accept: '*/*' } })
        .then((res) => (res.ok ? res.json() : null))
        .then((json) => json && seen(json))
        .catch(() => {});
    }, READ_DELAY_MS);
  }

  async function loadPrices(tradeIds: string[], enqueue: boolean) {
    const requests = tradeIds
      .map((id) => byId.get(id))
      .flatMap((t) => (t ? [...t.initiator.items, ...t.recipient.items] : []))
      .map(({ card_id, rarity }) => ({ card_id, rarity }));
    if (!requests.length) return;
    const res = await send<TradePricesResponse>({ type: 'trades:prices', requests, enqueue });
    if (!res?.ok) {
      console.warn('[WikiMasters] prix des échanges indisponibles', res?.error);
      return;
    }
    for (const p of res.data.prices) prices.set(priceKey(p), p);
    for (const id of open) renderPanel(id);
  }

  /** Une colonne du panneau : joueur, cartes et prix, WikiBidous, total (même rendu que createTradeSide du legacy). */
  function sideElement(side: TradeSide, fallbackName: string): HTMLElement {
    const section = el('div', 'wm-trade-side');
    const heading = el('div', 'wm-trade-side-heading');
    heading.append(el('strong', undefined, side.username || fallbackName), el('span', undefined, plural(side.items.length, 'carte')));

    const list = el('div', 'wm-trade-value-list');
    if (!side.items.length) list.append(el('div', 'wm-trade-empty', 'Aucune carte'));
    const now = Date.now();
    const itemPrices = side.items.map((item) => prices.get(priceKey(item)));
    side.items.forEach((item, i) => {
      const row = el('div', 'wm-trade-value-row');
      const info = el('div', 'wm-trade-value-info');
      const title = el('span', 'wm-trade-value-title', item.name);
      title.title = item.name;
      info.append(title, el('span', 'wm-trade-value-rarity', item.rarity));
      const value = el('span', 'wm-trade-value-price');
      const p = itemPrices[i];
      const view = badgeView({ card_id: item.card_id, price: p?.price ?? null, pending: p ? p.pending : true }, now);
      value.dataset.variant = view.variant;
      applySingleSale(value, view);
      value.title = view.title;
      if (view.variant === 'loading') {
        value.classList.add('is-loading');
        value.append(spinner(), document.createTextNode('…'));
      } else if (view.variant === 'price' || view.variant === 'stale') {
        value.textContent = view.text.replace(/^Moy\. /, '');
      } else {
        value.classList.add('is-empty');
        value.textContent = view.variant === 'unsold' ? 'Invendue' : '—';
      }
      row.append(info, value);
      list.append(row);
    });
    if (side.wikibidous > 0) {
      const row = el('div', 'wm-trade-value-row wm-trade-currency-row');
      row.append(el('span', 'wm-trade-value-title', 'WikiBidous'), el('span', 'wm-trade-value-price', formatW(side.wikibidous)));
      list.append(row);
    }

    const value = sideValue(itemPrices, side.wikibidous);
    const totalRow = el('div', 'wm-trade-total');
    const totalValue = el('strong');
    if (!value.priced && !side.wikibidous) {
      if (value.pending) {
        totalValue.className = 'is-loading';
        totalValue.append(spinner(), document.createTextNode(' …'));
      } else totalValue.textContent = '—';
    } else {
      if (value.pending) {
        totalValue.className = 'is-loading';
        totalValue.append(spinner(), document.createTextNode(' '));
      }
      totalValue.append(document.createTextNode(formatW(value.total)));
    }
    totalRow.title = 'Somme des prix moyens des cartes de ce côté, plus les WikiBidous ajoutés.';
    totalRow.append(el('strong', undefined, value.unpriced ? 'Total connu' : 'Total'), totalValue);
    section.append(heading, list, totalRow);
    if (value.unpriced) {
      // Même formulation que la valeur des familles.
      const note =
        `${plural(value.unpriced, 'carte')} sans prix moyen, non comptée${value.unpriced > 1 ? 's' : ''}` +
        (value.pending ? ` • ${value.pending} prix en cours de chargement` : ' (invendues sur le dernier mois)');
      section.append(el('div', 'wm-trade-missing-note', note));
    }
    return section;
  }

  function renderPanel(tradeId: string) {
    const trade = byId.get(tradeId);
    const frame = tradeElements().find((e) => e.dataset.wmTradeId === tradeId);
    if (!trade || !frame || !open.has(tradeId)) return;
    // Le panneau n'est redessiné que si son contenu change (le MutationObserver du script relance scan()).
    const key = JSON.stringify(
      [...trade.initiator.items, ...trade.recipient.items].map((i) => {
        const p = prices.get(priceKey(i));
        return [i.card_id, i.rarity, p?.pending ?? null, p?.price?.avg ?? null, p?.price?.count ?? null, p?.price?.stats_date ?? null, p?.price?.loaded_at ?? null];
      }),
    );
    let panel = frame.querySelector<HTMLElement>(`:scope > .${PANEL_CLASS}`);
    if (panel?.dataset.wmKey === key) return;
    if (!panel) {
      panel = el('div', PANEL_CLASS);
      frame.append(panel);
    }
    panel.dataset.wmKey = key;
    panel.replaceChildren(sideElement(trade.initiator, 'Initiateur'), sideElement(trade.recipient, 'Destinataire'));
  }

  function setButtonState(frame: HTMLElement, tradeId: string) {
    const button = frame.querySelector<HTMLButtonElement>('.wm-trade-values-button');
    const label = open.has(tradeId) ? 'Masquer les valeurs' : 'Valeurs';
    if (button && button.textContent !== label) button.textContent = label;
  }

  function toggle(frame: HTMLElement) {
    const tradeId = frame.dataset.wmTradeId;
    if (!tradeId || !byId.has(tradeId)) return;
    if (open.has(tradeId)) {
      open.delete(tradeId);
      frame.querySelector(`:scope > .${PANEL_CLASS}`)?.remove();
      setButtonState(frame, tradeId);
      return;
    }
    open.add(tradeId);
    setButtonState(frame, tradeId);
    renderPanel(tradeId);
    void loadPrices([tradeId], true).catch((err) => console.warn('[WikiMasters] prix de l’échange impossibles', err));
  }

  function ensureButton(frame: HTMLElement, trade: Trade) {
    if (frame.dataset.wmTradeId !== trade.trade_id) {
      // Bloc réutilisé par le site pour un autre échange : l'ancien panneau ne lui correspond plus.
      frame.querySelector(`:scope > .${PANEL_CLASS}`)?.remove();
      frame.dataset.wmTradeId = trade.trade_id;
    }
    if (!frame.querySelector(`:scope > .${CONTROLS_CLASS}`)) {
      const controls = el('div', CONTROLS_CLASS);
      const button = el('button', 'wm-tool-button wm-trade-values-button');
      button.type = 'button';
      button.title = 'Prix moyen de chaque carte et total de chaque côté';
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggle(frame);
      });
      controls.append(button);
      frame.append(controls);
    }
    setButtonState(frame, trade.trade_id);
    if (open.has(trade.trade_id)) renderPanel(trade.trade_id);
  }

  /** Associe chaque bloc affiché à un échange (id déjà posé, sinon meilleur score titres + joueurs). */
  function renderButtons() {
    if (!byId.size) return;
    const used = new Set<string>();
    for (const frame of tradeElements()) {
      const preset = frame.dataset.wmTradeId;
      let best: Trade | null = preset && byId.has(preset) && !used.has(preset) ? byId.get(preset)! : null;
      if (!best) {
        const titles = new Set(
          [...frame.querySelectorAll('[title]')].map((e) => normalizeTitle(e.getAttribute('title') ?? '')).filter(Boolean),
        );
        let bestScore = 0;
        for (const trade of trades) {
          if (used.has(trade.trade_id)) continue;
          const score = tradeMatchScore(trade, titles, frame.textContent ?? '');
          if (score > bestScore) {
            bestScore = score;
            best = trade;
          }
        }
      }
      if (!best) continue;
      used.add(best.trade_id);
      ensureButton(frame, best);
    }
  }

  /** Image d'une pastille : cartes des échanges en mémoire, sinon fiche de la base (demandée par lot). */
  function previewImage(title: string, rarity: string): string | null | undefined {
    const items = trades.flatMap((t) => [...t.initiator.items, ...t.recipient.items]).filter((i) => normalizeTitle(i.name) === title);
    const item = items.find((i) => i.rarity === rarity) ?? items[0];
    if (item) return item.hide_image ? null : item.image_url;
    if (!previews.has(title)) {
      previewAsk.add(title);
      previewTimer ??= setTimeout(askPreviews, 200);
      return undefined;
    }
    const known = previews.get(title) ?? [];
    const card = known.find((c) => c.rarity === rarity) ?? known[0];
    return card && !card.hide_image ? card.image_url : null;
  }

  function askPreviews() {
    previewTimer = null;
    const names = [...previewAsk];
    previewAsk.clear();
    send<Response<Record<string, CardPreviewInfo[]>>>({ type: 'cards:previews', names })
      .then((res) => {
        if (!res?.ok) return;
        for (const name of names) previews.set(name, res.data[name] ?? null);
        renderPreviews();
      })
      .catch(() => {});
  }

  function renderPreviews() {
    for (const chip of document.querySelectorAll(CHIP_SELECTOR)) {
      const title = normalizeTitle(chip.getAttribute('title') ?? '');
      const rarity = rarityOfChip(chip);
      if (!title || !rarity) continue;
      const imageUrl = previewImage(title, rarity) ?? null;
      const key = [title, rarity, imageUrl ?? ''].join('|');
      const previous = chip.previousElementSibling as HTMLElement | null;
      const isPreview = previous?.classList.contains(PREVIEW_CLASS) ?? false;
      if (isPreview && previous!.dataset.wmTradePreviewKey === key) continue;
      const preview = createPreview(title, rarity, imageUrl);
      preview.dataset.wmTradePreviewKey = key;
      if (isPreview) previous!.replaceWith(preview);
      else chip.parentElement?.insertBefore(preview, chip);
    }
  }

  /** Retire tout ce que l'extension a ajouté sur /trades. */
  function cleanup() {
    document.querySelectorAll(`.${CONTROLS_CLASS}, .${PANEL_CLASS}, .${PREVIEW_CLASS}`).forEach((e) => e.remove());
    document.querySelectorAll<HTMLElement>('[data-wm-trade-id]').forEach((e) => delete e.dataset.wmTradeId);
    open.clear();
    seenOnPage = false;
    if (readTimer) clearTimeout(readTimer);
    readTimer = null;
  }

  let active = false;
  /** Appelé par scan() à chaque changement du DOM ou d'adresse. */
  function sync() {
    if (!isTradesPage()) {
      if (active) cleanup();
      active = false;
      return;
    }
    active = true;
    ensureRead();
    renderButtons();
    renderPreviews();
  }

  /** Relecture périodique tant que des prix d'un panneau ouvert sont en attente. */
  function poll() {
    if (!isTradesPage() || !open.size) return;
    const waiting = [...open].some((id) => {
      const t = byId.get(id);
      return t && [...t.initiator.items, ...t.recipient.items].some((i) => prices.get(priceKey(i))?.pending !== false);
    });
    if (waiting) void loadPrices([...open], false).catch(() => {});
  }

  function destroy() {
    cleanup();
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = null;
  }

  return { seen, sync, poll, destroy };
}
