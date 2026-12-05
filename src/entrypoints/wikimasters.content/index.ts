import './style.css';
import './legacy-styles.css';
import './legacy-ui.css';
import { mount, unmount } from 'svelte';
import { browser } from 'wxt/browser';
import CollectionModal from './CollectionModal.svelte';
import SaleModal from './SaleModal.svelte';
import { onCollectionLoaded, refreshCollection, stopCollectionPolling } from './collectionJob.svelte';
import Toolbar from './Toolbar.svelte';
import { RARITIES, type Rarity } from '@/lib/db/schemas';
import type { PricesForCardsResponse, Request } from '@/lib/messages';
import { isCardsDiscardedMessage, isPackOpenedMessage, isSiteListingMessage, isTagsChangedMessage } from '@/lib/market/siteListing';
import { badgeView } from '@/lib/prices/display';
import type { ShownCard, ShownCardPrice } from '@/lib/prices/lookup';

/** Carte du site : bloc cliquable arrondi qui contient le titre en h3 (même repère que l'ancienne extension). */
const CARD_SELECTOR = 'div[class*="rounded-2xl"][class*="overflow-hidden"][class*="cursor-pointer"]';
const BADGE_CLASS = 'wm-price-badge';
/** Tant qu'un prix est en file, on redemande son état à ce rythme. */
const PENDING_POLL_MS = 5000;

const isCollectionPage = () => location.pathname === '/collection' || location.pathname.startsWith('/collection/');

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

function renderBadge(card: Element, result: ShownCardPrice) {
  const title = card.querySelector('h3');
  let badge = card.querySelector<HTMLElement>(`.${BADGE_CLASS}`);
  if (!badge) {
    badge = document.createElement('div');
    badge.className = BADGE_CLASS;
  }
  if (title && title.nextElementSibling !== badge) title.insertAdjacentElement('afterend', badge);
  else if (!title && !badge.parentElement) card.append(badge);

  const view = badgeView(result, Date.now());
  badge.dataset.variant = view.variant;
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
        const { copy_id, amount, listing_id } = event.data;
        message = { type: 'sale:listed-by-site', sale: { copy_id, amount, listing_id } };
      } else if (isPackOpenedMessage(event.data)) {
        message = { type: 'packs:opened', response: event.data.response };
      } else if (isTagsChangedMessage(event.data)) {
        message = { type: 'tags:changed', changes: event.data.changes };
      } else if (isCardsDiscardedMessage(event.data)) {
        message = { type: 'cards:discarded', copy_ids: event.data.copy_ids };
      }
      if (message) browser.runtime.sendMessage(message).catch((err) => console.warn('[WikiMasters] suivi du site impossible', err));
    };
    window.addEventListener('message', onPageMessage);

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
      const message: Request = { type: 'prices:for-cards', cards: shown.map((s) => s.card) };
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
    function openModal(component: typeof CollectionModal | typeof SaleModal) {
      if (modal) return;
      document.body.append(modalHost);
      modal = mount(component, { target: modalHost, props: { onClose: closeModal } });
    }

    const toolbar = mount(Toolbar, {
      target: toolbarHost,
      props: {
        version: browser.runtime.getManifest().version,
        onOpen: () => openModal(CollectionModal),
        onOpenSale: () => openModal(SaleModal),
      },
    });
    // Un chargement déjà en cours (lancé avant un rechargement de page) reste suivi.
    void refreshCollection().catch(() => {});
    // Les cartes qui viennent d'entrer dans la base ont maintenant un prix : on redemande tout.
    const offLoaded = onCollectionLoaded(() => {
      seen = new WeakMap();
      scan();
    });

    function scan() {
      if (!isCollectionPage()) {
        toolbarHost.remove();
        return;
      }
      placeToolbar(toolbarHost);
      for (const card of document.querySelectorAll(CARD_SELECTOR)) {
        const name = card.querySelector('h3')?.textContent?.trim();
        if (!name || seen.get(card) === name) continue;
        // Nouvelle carte, ou carte réutilisée par le site pour un autre titre.
        seen.set(card, name);
        visibility.observe(card);
      }
    }

    const mutations = new MutationObserver(() => scan());
    mutations.observe(document.body, { childList: true, subtree: true, characterData: true });
    scan();

    const poll = ctx.setInterval(() => {
      const still = [...pending].filter((el) => el.isConnected);
      pending.clear();
      if (still.length) void request(still);
    }, PENDING_POLL_MS);

    ctx.onInvalidated(() => {
      window.removeEventListener('message', onPageMessage);
      mutations.disconnect();
      visibility.disconnect();
      clearInterval(poll);
      void unmount(toolbar);
      closeModal();
      offLoaded();
      stopCollectionPolling();
      toolbarHost.remove();
      document.querySelectorAll(`.${BADGE_CLASS}`).forEach((b) => b.remove());
    });
  },
});
