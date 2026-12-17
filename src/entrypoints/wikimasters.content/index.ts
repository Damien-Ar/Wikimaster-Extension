import '@/lib/zodConfig';
import './style.css';
import './legacy-styles.css';
import './legacy-ui.css';
import './families.css';
import './trades.css';
import './my-bids.css';
import { mount, unmount } from 'svelte';
import { browser } from 'wxt/browser';
import CollectionModal from './CollectionModal.svelte';
import FamiliesPage from './FamiliesPage.svelte';
import { familiesUrl, goToFamilies, isFamiliesRoute, REFRESH_EVENT, ROUTE_EVENT } from './familiesRoute';
import SaleModal from './SaleModal.svelte';
import DuplicatesModal from './DuplicatesModal.svelte';
import MyBidsModal from './MyBidsModal.svelte';
import { refreshDuplicates } from './duplicates.svelte';
import { followSaleCancelled, onCollectionLoaded, refreshCollection, stopCollectionPolling } from './collectionJob.svelte';
import Toolbar from './Toolbar.svelte';
import PullStatsPanel from './PullStatsPanel.svelte';
import { refreshPullStats } from './pullStats.svelte';
import { applyDisplay, watchDisplay } from './displaySettings';
import { createTradesView, isTradesPage, tradeDetailModal } from './trades';
import { RARITIES, type Rarity } from '@/lib/db/schemas';
import type { MarketSeenResponse, PricesForCardsResponse, Request, Response } from '@/lib/messages';
import {
  isCardFetchedMessage,
  isCardInspectedMessage,
  PAGE_MESSAGE_SOURCE,
  type FetchCardRequest,
  isCardsDiscardedMessage,
  isListingCancelledMessage,
  isMarketSeenMessage,
  isPackOpenedMessage,
  isSiteListingMessage,
  isTagsChangedMessage,
  isTradesSeenMessage,
} from '@/lib/market/siteListing';
import { wikipediaUrlFor } from '@/lib/cards/wikipedia';
import { applySingleSale, badgeView } from '@/lib/prices/display';
import { normalizeTitle } from '@/lib/prices/lookup';
import type { ShownCard, ShownCardPrice } from '@/lib/prices/lookup';

/** Carte du site : bloc cliquable arrondi qui contient le titre en h3 (même repère que l'ancienne extension). */
const CARD_SELECTOR = 'div[class*="rounded-2xl"][class*="overflow-hidden"][class*="cursor-pointer"]';
const BADGE_CLASS = 'wm-price-badge';
/** Tant qu'un prix est en file, on redemande son état à ce rythme. */
const PENDING_POLL_MS = 5000;

/** Page collection du site ; la page Familles (/collection?wm=familles) n'en fait pas partie. */
const isCollectionPage = () =>
  (location.pathname === '/collection' || location.pathname.startsWith('/collection/')) && !isFamiliesRoute();
const isMarketplacePage = () => location.pathname === '/marketplace' || location.pathname.startsWith('/marketplace/');
/** Page d'ouverture des paquets (même test que isPullsPage du legacy). */
const isPullsPage = () => location.pathname === '/pulls' || location.pathname.startsWith('/pulls/');
const isAuctionPage = () => /^\/marketplace\/[0-9a-f-]{36}\/?$/i.test(location.pathname);
/**
 * Le prix d'une carte affichée est demandé à l'affichage dans la collection et dans le détail d'un échange ;
 * sur le marché, à l'inspection.
 */
const enqueueOnDisplay = () => isCollectionPage() || isTradesPage();
const NOT_LOADED_ON_MARKET = 'Prix pas encore chargé : ouvre l’enchère pour le charger.';

function readRarity(card: Element): Rarity | null {
  for (const el of card.querySelectorAll('div, span')) {
    const text = el.textContent?.trim();
    if (text && (RARITIES as readonly string[]).includes(text)) return text as Rarity;
  }
  return null;
}

function readShownCard(card: Element): ShownCard | null {
  const name = card.querySelector('h3')?.textContent?.trim();
  return name ? { name, rarity: readRarity(card) } : null;
}

/** Barre d'action placée sous l'en-tête « Collection », comme dans l'ancienne extension. */
function placeToolbar(host: HTMLElement) {
  if (host.isConnected) return;
  const h1 = [...document.querySelectorAll('h1')].find((el) => el.textContent?.trim() === 'Collection');
  const header = h1?.parentElement;
  if (header?.parentElement) header.insertAdjacentElement('afterend', host);
}

const PULL_STATS_ID = 'wm-pull-stats';

/**
 * Panneau « Vos statistiques » de /pulls. Le legacy le plaçait juste après son bloc #wm-pulls-info, lui-même inséré
 * après le sous-titre de l'en-tête « Ouvrir un paquet » ; ce bloc n'existe plus, le panneau prend donc sa place.
 */
function placePullStats(host: HTMLElement) {
  const h1 =
    [...document.querySelectorAll('h1')].find((el) => el.textContent?.replace(/\s+/g, ' ').trim() === 'Ouvrir un paquet') ??
    document.querySelector('main h1');
  const header = h1?.parentElement;
  if (!header) return;
  const subtitle = [...header.children].find((el) => el.tagName === 'P');
  if (subtitle) {
    if (subtitle.nextElementSibling !== host) subtitle.insertAdjacentElement('afterend', host);
  } else if (host.parentElement !== header) header.append(host);
}

/** Cartes du site sur toutes les pages (repère du legacy pour le bouton Wikipédia). */
const ANY_CARD_SELECTOR = 'div[class*="glow-"]';
const WIKI_CLASS = 'wm-wikipedia-card-button';

/** Bouton « W » en haut à droite de la carte, qui ouvre l'article dans un nouvel onglet sans ouvrir la carte. */
function ensureWikipediaButton(card: Element): HTMLAnchorElement | null {
  const title = card.querySelector('h3')?.textContent?.trim();
  if (!title) return null;
  let button = card.querySelector<HTMLAnchorElement>(`:scope > .${WIKI_CLASS}`);
  if (button && button.dataset.title === title) return null;
  const url = wikipediaUrlFor(title);
  if (!url) return null;
  if (!button) {
    button = document.createElement('a');
    button.className = WIKI_CLASS;
    button.target = '_blank';
    button.rel = 'noopener noreferrer';
    button.referrerPolicy = 'no-referrer';
    button.textContent = 'W';
    button.title = 'Ouvrir l’article Wikipédia';
    const stop = (event: Event) => event.stopPropagation();
    button.addEventListener('pointerdown', stop);
    button.addEventListener('mousedown', stop);
    button.addEventListener('click', stop);
    card.append(button);
  }
  // Carte réutilisée par le site pour un autre titre : le lien suit.
  button.dataset.title = title;
  button.href = url;
  button.setAttribute('aria-label', `Ouvrir Wikipédia : ${title}`);
  return button;
}

const FAMILIES_NAV_ID = 'wm-families-nav';
const FAMILIES_PAGE_ID = 'wm-families-page';
const FAMILIES_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="7" height="7" rx="2"></rect>' +
  '<rect x="14" y="4" width="7" height="7" rx="2"></rect><rect x="3" y="14" width="7" height="7" rx="2"></rect>' +
  '<rect x="14" y="14" width="7" height="7" rx="2"></rect></svg>';

/** Lien « Familles » dans le menu du site, après « Collection » (comme l'ancienne extension). */
function ensureFamiliesNav() {
  let link = document.getElementById(FAMILIES_NAV_ID) as HTMLAnchorElement | null;
  if (!link) {
    const anchor = document.querySelector('nav a[href="/collection"]') ?? document.querySelector('nav a[href="/global-collection"]');
    if (!anchor?.parentElement) return;
    link = document.createElement('a');
    link.id = FAMILIES_NAV_ID;
    link.href = familiesUrl();
    link.className = 'wm-family-nav flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-medium transition-all duration-200';
    const icon = document.createElement('span');
    icon.className = 'wm-family-nav-icon';
    icon.innerHTML = FAMILIES_ICON;
    const label = document.createElement('span');
    label.textContent = 'Familles';
    link.append(icon, label);
    // Clic simple : la page s'ouvre sans recharger le site ; clic du milieu ou Ctrl : nouvel onglet.
    link.addEventListener('click', (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      goToFamilies(null);
    });
    anchor.insertAdjacentElement('afterend', link);
  }
  const active = isFamiliesRoute();
  link.classList.toggle('is-active', active);
  if (active) link.setAttribute('aria-current', 'page');
  else link.removeAttribute('aria-current');
}

/** Bloc « Prix moyen » sous le titre d'une enchère (legacy : #wm-marketplace-average). */
function renderAuctionAverage(result: ShownCardPrice) {
  const h1 = document.querySelector('main h1') ?? document.querySelector('h1');
  const titleBlock = h1?.parentElement?.parentElement;
  if (!titleBlock) return;
  let wrap = document.getElementById('wm-marketplace-average');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.id = 'wm-marketplace-average';
    wrap.className = 'wm-marketplace-average-wrap';
    wrap.innerHTML =
      '<div class="wm-marketplace-average-card"><div class="wm-marketplace-average-label-wrap">' +
      '<span class="wm-marketplace-average-label">Prix moyen</span>' +
      '<span class="wm-marketplace-average-rarity" data-role="rarity"></span></div>' +
      '<span class="wm-marketplace-average-value" data-role="value"></span></div>';
  }
  if (titleBlock.nextElementSibling !== wrap) titleBlock.insertAdjacentElement('afterend', wrap);

  const rarity = wrap.querySelector<HTMLElement>('[data-role="rarity"]')!;
  rarity.textContent = result.rarity ? `Rareté ${result.rarity}` : '';
  const value = wrap.querySelector<HTMLElement>('[data-role="value"]')!;
  const view = badgeView(result, Date.now());
  value.title = view.title;
  applySingleSale(value, view);
  if (view.variant === 'loading') {
    value.className = 'wm-marketplace-average-value wm-marketplace-average-loading';
    value.textContent = 'Chargement…';
  } else {
    value.className = 'wm-marketplace-average-value';
    value.textContent = view.variant === 'price' || view.variant === 'stale' ? view.text.replace(/^Moy\. /, '') : view.variant === 'unsold' ? 'Invendue' : '—';
  }
}

function renderBadge(card: Element, result: ShownCardPrice) {
  const title = card.querySelector('h3');
  let badge = card.querySelector<HTMLElement>(`.${BADGE_CLASS}`);
  if (!badge) {
    badge = document.createElement('div');
    badge.className = BADGE_CLASS;
  }
  if (title && title.nextElementSibling !== badge) title.insertAdjacentElement('afterend', badge);
  else if (!title && !badge.parentElement) card.append(badge);

  const view = badgeView(result, Date.now(), isMarketplacePage() ? NOT_LOADED_ON_MARKET : undefined);
  badge.dataset.variant = view.variant;
  applySingleSale(badge, view);
  badge.title = view.title;
  if (badge.textContent !== view.text) badge.textContent = view.text;
}

export default defineContentScript({
  matches: ['https://www.wiki-masters.com/*'],
  runAt: 'document_idle',
  main(ctx) {
    // Mises en vente faites dans l'interface du site, repérées par le script du monde MAIN.
    // et paquets ouverts, dont les cartes rejoignent la collection.
    const onPageMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== location.origin) return;
      let message: Request | null = null;
      if (isSiteListingMessage(event.data)) {
        message = { type: 'sale:listed-by-site', sale: { copy_id: event.data.copy_id } };
      } else if (isListingCancelledMessage(event.data)) {
        // La carte revient avec un nouvel id : le service worker relance un chargement incrémental.
        followSaleCancelled(event.data.listing_id).catch((err) => console.warn('[WikiMasters] suivi du site impossible', err));
        return;
      } else if (isPackOpenedMessage(event.data)) {
        packOpened(event.data.response);
        return;
      } else if (isTagsChangedMessage(event.data)) {
        message = { type: 'tags:changed', changes: event.data.changes };
      } else if (isCardInspectedMessage(event.data)) {
        inspectCard(event.data.card_id);
        return;
      } else if (isCardFetchedMessage(event.data)) {
        // Carte inconnue lue par la page : on la donne à l'extension, qui l'enregistre et met son prix en file.
        if (event.data.row) inspectCard(event.data.card_id, event.data.row);
        return;
      } else if (isCardsDiscardedMessage(event.data)) {
        message = { type: 'cards:discarded', copy_ids: event.data.copy_ids };
      } else if (isMarketSeenMessage(event.data)) {
        marketSeen(event.data.inspect, event.data.response);
        return;
      } else if (isTradesSeenMessage(event.data)) {
        tradesView.seen(event.data.response);
        return;
      }
      if (message) browser.runtime.sendMessage(message).catch((err) => console.warn('[WikiMasters] suivi du site impossible', err));
    };
    window.addEventListener('message', onPageMessage);

    // Page /trades : valeur des échanges et mini-cartes (module à part).
    const tradesView = createTradesView();

    /** Paquet ouvert : ses cartes rejoignent la collection et le journal des tirages, puis le panneau de /pulls se met à jour. */
    function packOpened(response: unknown) {
      const message: Request = { type: 'packs:opened', response };
      browser.runtime
        .sendMessage(message)
        .then(() => {
          if (pullStatsPanel) return refreshPullStats();
        })
        .catch((err) => console.warn('[WikiMasters] suivi du site impossible', err));
    }

    /** Carte inspectée : son prix passe en tête de file ; si l'extension ne la connaît pas, la page la lit d'abord. */
    function inspectCard(card_id: string, row?: unknown) {
      const message: Request = { type: 'cards:inspected', card_id, row };
      browser.runtime
        .sendMessage(message)
        .then((res: Response<{ enqueued: number; known: boolean }>) => {
          // Prix en file : on redemande les badges affichés, pour que celui de la carte passe en « Prix… »
          // puis suive le chargement (avant, une carte inconnue gardait « Prix ? » sans être suivie).
          if (res?.ok && res.data.enqueued) {
            seen = new WeakMap();
            scan();
          }
          if (res?.ok && !res.data.known && row === undefined) {
            const ask: FetchCardRequest = { source: PAGE_MESSAGE_SOURCE, type: 'fetch-card-request', card_id };
            window.postMessage(ask, location.origin);
          }
        })
        .catch((err) => console.warn('[WikiMasters] prix de la carte inspectée impossible', err));
    }

    /** Réponse du marché (lue par la page, ou par nous) : cartes enregistrées, prix de l'enchère inspectée suivi. */
    function marketSeen(inspect: boolean, response: unknown) {
      const message: Request = { type: 'market:seen', inspect, response };
      browser.runtime
        .sendMessage(message)
        .then((res: MarketSeenResponse) => {
          if (!res?.ok) return;
          // Les cartes du marché sont maintenant connues : on redemande leurs badges.
          seen = new WeakMap();
          scan();
          const auction = inspect ? res.data.auctions[0] : undefined;
          if (auction) {
            currentAuction = { name: auction.name, rarity: auction.rarity, path: location.pathname };
            void refreshAuction();
          }
        })
        .catch((err) => console.warn('[WikiMasters] lecture du marché impossible', err));
    }

    // Page d'enchère affichée sans appel du site à /api/marketplace/{id} (rendu serveur) :
    // on lit l'enchère nous-mêmes, une fois, comme le legacy.
    let auctionRequestedFor: string | null = null;
    function ensureAuctionRead() {
      const path = location.pathname;
      if (!isAuctionPage() || currentAuction?.path === path || auctionRequestedFor === path) return;
      auctionRequestedFor = path;
      setTimeout(() => {
        if (location.pathname !== path || currentAuction?.path === path) return;
        fetch(`/api${path.replace(/\/$/, '')}`, { credentials: 'include', headers: { accept: '*/*' } })
          .then((res) => (res.ok ? res.json() : null))
          .then((json) => json && marketSeen(true, json))
          .catch(() => {});
      }, 2500);
    }

    /** Cartes visibles en attente d'une demande au service worker. */
    const queued = new Set<Element>();
    /** Cartes dont le prix est en cours de chargement. */
    const pending = new Set<Element>();
    let flushTimer: ReturnType<typeof setTimeout> | null = null;

    async function request(cards: Element[]) {
      const shown: { el: Element; card: ShownCard }[] = [];
      for (const el of cards) {
        const card = el.isConnected ? readShownCard(el) : null;
        if (card) shown.push({ el, card });
      }
      if (!shown.length) return;
      const message: Request = { type: 'prices:for-cards', cards: shown.map((s) => s.card), enqueue: enqueueOnDisplay() };
      const res = (await browser.runtime.sendMessage(message)) as PricesForCardsResponse;
      if (!res?.ok) {
        console.warn('[WikiMasters] prix des cartes indisponibles', res?.error);
        return;
      }
      res.data.results.forEach((result, i) => {
        const { el } = shown[i]!;
        renderBadge(el, result);
        if (result.pending) pending.add(el);
        else pending.delete(el);
      });
    }

    function schedule(el: Element) {
      queued.add(el);
      flushTimer ??= setTimeout(() => {
        flushTimer = null;
        const batch = [...queued];
        queued.clear();
        void request(batch);
      }, 200);
    }

    // On ne demande le prix que des cartes proches de l'écran.
    const visibility = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          visibility.unobserve(entry.target);
          schedule(entry.target);
        }
      },
      { rootMargin: '320px 0px' },
    );

    let seen = new WeakMap<Element, string>();

    // Enchère inspectée : son prix est en file depuis la lecture de /api/marketplace/{id}.
    let currentAuction: { name: string; rarity: Rarity; path: string } | null = null;
    let auctionPending = false;
    async function refreshAuction() {
      if (!currentAuction || currentAuction.path !== location.pathname) return;
      const message: Request = {
        type: 'prices:for-cards',
        cards: [{ name: currentAuction.name, rarity: currentAuction.rarity }],
        enqueue: false,
      };
      const res = (await browser.runtime.sendMessage(message)) as PricesForCardsResponse;
      const result = res?.ok ? res.data.results[0] : undefined;
      if (!result) return;
      renderAuctionAverage(result);
      auctionPending = result.pending;
    }

    // Une seule barre ; si le site redessine l'en-tête, on replace le même élément (son état est gardé).
    const toolbarHost = document.createElement('div');
    toolbarHost.id = 'wm-tools-bar';
    toolbarHost.className = 'wm-tools-bar wm-workspace-toolbar';
    let modal: ReturnType<typeof mount> | null = null;
    const modalHost = document.createElement('div');
    function closeModal() {
      if (modal) void unmount(modal);
      modal = null;
      modalHost.remove();
    }
    function openModal(component: typeof CollectionModal | typeof SaleModal | typeof DuplicatesModal | typeof MyBidsModal) {
      if (modal) return;
      document.body.append(modalHost);
      modal = mount(component, { target: modalHost, props: { onClose: closeModal } });
    }

    // Page Familles, rendue dans le <main> du site ; le reste du <main> est masqué par families.css.
    const familiesHost = document.createElement('section');
    familiesHost.id = FAMILIES_PAGE_ID;
    familiesHost.className = 'wm-family-page';
    let familiesPage: ReturnType<typeof mount> | null = null;
    function syncFamiliesPage() {
      const active = isFamiliesRoute();
      document.documentElement.classList.toggle('wm-families-route', active);
      if (!active) {
        if (familiesPage) void unmount(familiesPage);
        familiesPage = null;
        familiesHost.remove();
        return;
      }
      const main = document.querySelector('main');
      if (!main) return;
      if (familiesHost.parentElement !== main) main.append(familiesHost);
      familiesPage ??= mount(FamiliesPage, { target: familiesHost });
    }

    // Statistiques de tirage, seulement sur /pulls ; relues à chaque retour sur la page.
    const pullStatsHost = document.createElement('section');
    pullStatsHost.id = PULL_STATS_ID;
    pullStatsHost.className = 'wm-pull-stats';
    let pullStatsPanel: ReturnType<typeof mount> | null = null;
    function syncPullStats() {
      if (!isPullsPage()) {
        if (pullStatsPanel) void unmount(pullStatsPanel);
        pullStatsPanel = null;
        pullStatsHost.remove();
        return;
      }
      placePullStats(pullStatsHost);
      if (pullStatsHost.isConnected) pullStatsPanel ??= mount(PullStatsPanel, { target: pullStatsHost });
    }

    const toolbar = mount(Toolbar, {
      target: toolbarHost,
      props: {
        version: browser.runtime.getManifest().version,
        onOpen: () => openModal(CollectionModal),
        onOpenSale: () => openModal(SaleModal),
        onOpenDuplicates: () => openModal(DuplicatesModal),
        // Mes enchères : relectures seulement fenêtre ouverte, arrêtées par closeModal (aussi dans ctx.onInvalidated).
        onOpenBids: () => openModal(MyBidsModal),
      },
    });
    // Un chargement déjà en cours (lancé avant un rechargement de page) reste suivi.
    void refreshCollection().catch(() => {});
    // Nombre de doublons affiché sur le bouton de la barre.
    void refreshDuplicates().catch(() => {});
    // Les cartes qui viennent d'entrer dans la base ont maintenant un prix : on redemande tout.
    const offLoaded = onCollectionLoaded(() => {
      void refreshDuplicates().catch(() => {});
      seen = new WeakMap();
      scan();
      window.dispatchEvent(new Event(REFRESH_EVENT));
    });

    // Liens connus du site (cards.wikipedia_url) : ils remplacent le lien construit depuis le titre.
    const wikiPending = new Map<string, HTMLAnchorElement[]>();
    let wikiTimer: ReturnType<typeof setTimeout> | null = null;
    function upgradeWikipediaLinks() {
      wikiTimer = null;
      const batch = new Map(wikiPending);
      wikiPending.clear();
      const message: Request = { type: 'cards:wikipedia-urls', names: [...batch.keys()] };
      browser.runtime
        .sendMessage(message)
        .then((res: Response<Record<string, string>>) => {
          if (!res?.ok) return;
          for (const [name, buttons] of batch) {
            const url = res.data[name];
            if (url) for (const b of buttons) if (b.isConnected && normalizeTitle(b.dataset.title ?? '') === name) b.href = url;
          }
        })
        .catch(() => {});
    }

    function scan() {
      for (const card of document.querySelectorAll(ANY_CARD_SELECTOR)) {
        const button = ensureWikipediaButton(card);
        if (!button) continue;
        const key = normalizeTitle(button.dataset.title ?? '');
        wikiPending.set(key, [...(wikiPending.get(key) ?? []), button]);
        wikiTimer ??= setTimeout(upgradeWikipediaLinks, 200);
      }

      if (!isAuctionPage() || currentAuction?.path !== location.pathname) {
        document.getElementById('wm-marketplace-average')?.remove();
        if (!isAuctionPage()) currentAuction = null;
      }

      ensureAuctionRead();
      ensureFamiliesNav();
      syncFamiliesPage();
      syncPullStats();
      tradesView.sync();
      if (isCollectionPage()) placeToolbar(toolbarHost);
      else toolbarHost.remove();
      if (!isCollectionPage() && !isMarketplacePage() && !isTradesPage()) return;
      // Sur /trades, seules les cartes de la fenêtre « Détail de l'échange » reçoivent un badge (comme le legacy).
      const root = isTradesPage() ? tradeDetailModal() : document;
      if (!root) return;

      for (const h3 of root.querySelectorAll('h3')) {
        const card = h3.closest(CARD_SELECTOR) ?? h3.closest(ANY_CARD_SELECTOR);
        if (!card) continue;
        const name = h3.textContent?.trim();
        if (!name || seen.get(card) === name) continue;
        // Nouvelle carte, ou carte réutilisée par le site pour un autre titre.
        seen.set(card, name);
        visibility.observe(card);
      }
    }

    // Masquer ATK / DEF et mode compact : réglages lus dans chrome.storage, suivis en direct.
    const offDisplay = watchDisplay();

    const mutations = new MutationObserver(() => scan());
    mutations.observe(document.body, { childList: true, subtree: true, characterData: true });
    scan();

    // Changements d'adresse sans changement du DOM (lien Familles, retour arrière, lien du site vers la page masquée).
    let lastHref = location.href;
    const onRoute = () => {
      lastHref = location.href;
      applyDisplay();
      scan();
    };
    window.addEventListener(ROUTE_EVENT, onRoute);
    window.addEventListener('popstate', onRoute);
    const routeWatch = ctx.setInterval(() => {
      if (location.href !== lastHref) onRoute();
    }, 500);

    const poll = ctx.setInterval(() => {
      const still = [...pending].filter((el) => el.isConnected);
      pending.clear();
      if (still.length) void request(still);
      if (auctionPending) void refreshAuction();
      tradesView.poll();
    }, PENDING_POLL_MS);

    ctx.onInvalidated(() => {
      window.removeEventListener('message', onPageMessage);
      window.removeEventListener(ROUTE_EVENT, onRoute);
      window.removeEventListener('popstate', onRoute);
      clearInterval(routeWatch);
      if (familiesPage) void unmount(familiesPage);
      familiesHost.remove();
      if (pullStatsPanel) void unmount(pullStatsPanel);
      pullStatsHost.remove();
      tradesView.destroy();
      document.getElementById(FAMILIES_NAV_ID)?.remove();
      document.documentElement.classList.remove('wm-families-route');
      mutations.disconnect();
      visibility.disconnect();
      clearInterval(poll);
      void unmount(toolbar);
      closeModal();
      offLoaded();
      offDisplay();
      stopCollectionPolling();
      toolbarHost.remove();
      document.querySelectorAll(`.${BADGE_CLASS}, .${WIKI_CLASS}, #wm-marketplace-average`).forEach((b) => b.remove());
    });
  },
});
