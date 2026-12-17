import {
  isListingCreation,
  isPackOpening,
  inspectedCardId,
  type CardInspectedMessage,
  cardRowUrl,
  cardRowsUrl,
  isFetchCardRequest,
  isFetchCardsRequest,
  NO_SUPABASE_SESSION,
  type CardsFetchedMessage,
  isTagCopyRequest,
  tagCopyRequestInit,
  type TagCopyResult,
  isWishlistAddRequest,
  wishlistAddRequestInit,
  type WishlistAddResult,
  WISHLIST_NO_USER,
  supabaseAuthHeaders,
  SUPABASE_ORIGIN,
  type CardFetchedMessage,
  marketRead,
  type MarketSeenMessage,
  isDiscardRequest,
  parseDiscard,
  type CardsDiscardedMessage,
  isTagRequest,
  parseTagChanges,
  type TagsChangedMessage,
  listingIdFromResponse,
  PAGE_MESSAGE_SOURCE,
  parseListingPayload,
  type PackOpenedMessage,
  type SiteListingMessage,
  isTradesRead,
  isTradesReplayRequest,
  type TradesSeenMessage,
  cancelledListingId,
  type ListingCancelledMessage,
} from '@/lib/market/siteListing';
import { userIdFromAuthorization } from '@/lib/api/user';

/**
 * Monde MAIN : observe certains appels du site (fetch et XHR), comme bridge/intercept.js du legacy,
 * sans modifier ni la requête ni la réponse :
 * - POST /api/marketplace : mise en vente faite dans l'interface du site ;
 * - DELETE /api/marketplace/{id} : vente annulée, la carte revient dans la collection ;
 * - /api/packs/open : paquet ouvert, ses cartes rejoignent la collection ;
 * - Supabase /rest/v1/user_card_tags et /rest/v1/tags : étiquettes ajoutées, retirées, créées ;
 * - POST /api/user-cards/{id}/discard et /api/user-cards/bulk-discard : exemplaires défaussés ;
 * - GET /api/marketplace et /api/marketplace/{id} : cartes vues sur le marché (et enchère inspectée) ;
 * - Supabase GET /rest/v1/cards?select=summary&id=eq.… : carte inspectée dans la collection ;
 * - GET /api/trades : échanges affichés sur /trades (cartes enregistrées, prix et mini-cartes).
 * Il lit aussi, à la demande du script de contenu, des cartes sur Supabase avec la session du site
 * (carte inspectée inconnue, cartes d'un fichier de familles importé), pose des étiquettes et ajoute des cartes
 * à la liste de souhaits (familles → liste de souhaits).
 * Les ventes faites par le bouton de l'extension partent du monde isolé et ne passent pas ici.
 */
export default defineContentScript({
  matches: ['https://www.wiki-masters.com/*'],
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    const origin = location.origin;

    function report(body: unknown, responseJson: unknown) {
      const payload = parseListingPayload(body);
      if (!payload) return;
      const message: SiteListingMessage = {
        source: PAGE_MESSAGE_SOURCE,
        type: 'listing-created',
        ...payload,
        listing_id: listingIdFromResponse(responseJson),
      };
      window.postMessage(message, origin);
    }

    function reportCancelled(listing_id: string) {
      const message: ListingCancelledMessage = { source: PAGE_MESSAGE_SOURCE, type: 'listing-cancelled', listing_id };
      window.postMessage(message, origin);
    }

    function reportPack(responseJson: unknown) {
      if (!responseJson) return;
      const message: PackOpenedMessage = { source: PAGE_MESSAGE_SOURCE, type: 'packs-opened', response: responseJson };
      window.postMessage(message, origin);
    }

    function reportTags(method: string | undefined, url: string, body: unknown, responseJson: unknown) {
      const changes = parseTagChanges(method, url, body, responseJson);
      if (!changes) return;
      const message: TagsChangedMessage = { source: PAGE_MESSAGE_SOURCE, type: 'tags-changed', changes };
      window.postMessage(message, origin);
    }

    function reportDiscard(url: string, body: unknown, responseJson: unknown) {
      const copy_ids = parseDiscard(url, origin, body, responseJson);
      if (!copy_ids.length) return;
      const message: CardsDiscardedMessage = { source: PAGE_MESSAGE_SOURCE, type: 'cards-discarded', copy_ids };
      window.postMessage(message, origin);
    }

    function reportMarket(inspect: boolean, responseJson: unknown) {
      if (!responseJson) return;
      const message: MarketSeenMessage = { source: PAGE_MESSAGE_SOURCE, type: 'market-seen', inspect, response: responseJson };
      window.postMessage(message, origin);
    }

    // Dernière réponse de /api/trades : la page peut la lire avant que le script de contenu (document_idle) écoute.
    let lastTrades: unknown = null;
    function reportTrades(responseJson: unknown) {
      if (!responseJson) return;
      lastTrades = responseJson;
      const message: TradesSeenMessage = { source: PAGE_MESSAGE_SOURCE, type: 'trades-seen', response: responseJson };
      window.postMessage(message, origin);
    }

    function reportInspected(card_id: string) {
      console.debug('[WikiMasters] inspection de carte repérée', card_id);
      const message: CardInspectedMessage = { source: PAGE_MESSAGE_SOURCE, type: 'card-inspected', card_id };
      window.postMessage(message, origin);
    }

    const originalFetch = window.fetch;

    // Dernière session Supabase vue (apikey + Authorization) : sert à lire une carte que l'extension ne connaît pas.
    let supabaseHeaders: Record<string, string> | null = null;
    window.addEventListener('message', (event) => {
      if (event.source !== window || event.origin !== origin || !isFetchCardRequest(event.data)) return;
      const { card_id } = event.data;
      const answer = (row: unknown) => {
        const message: CardFetchedMessage = { source: PAGE_MESSAGE_SOURCE, type: 'card-fetched', card_id, row };
        window.postMessage(message, origin);
      };
      if (!supabaseHeaders) return answer(null);
      originalFetch(cardRowUrl(card_id), { headers: { ...supabaseHeaders, accept: 'application/json' } })
        .then((res) => (res.ok ? res.json() : null))
        .then(answer, () => answer(null));
    });

    // Lecture groupée de cartes (import des familles) : un lot à la fois, le rythme est tenu par le script de contenu.
    window.addEventListener('message', (event) => {
      if (event.source !== window || event.origin !== origin || !isFetchCardsRequest(event.data)) return;
      const { request_id, card_ids } = event.data;
      const answer = (rows: unknown[] | null, error: string | null) => {
        const message: CardsFetchedMessage = { source: PAGE_MESSAGE_SOURCE, type: 'cards-fetched', request_id, rows, error };
        window.postMessage(message, origin);
      };
      if (!supabaseHeaders) return answer(null, NO_SUPABASE_SESSION);
      originalFetch(cardRowsUrl(card_ids), { headers: { ...supabaseHeaders, accept: 'application/json' } })
        .then(async (res) => {
          if (!res.ok) return answer(null, `Supabase : HTTP ${res.status}`);
          const json: unknown = await res.json();
          answer(Array.isArray(json) ? json : null, Array.isArray(json) ? null : 'Réponse Supabase inattendue.');
        })
        .catch((err: unknown) => answer(null, err instanceof Error ? err.message : String(err)));
    });

    // Le script de contenu redemande les échanges déjà lus par la page (réponse arrivée avant qu'il écoute).
    window.addEventListener('message', (event) => {
      if (event.source !== window || event.origin !== origin || !isTradesReplayRequest(event.data)) return;
      if (lastTrades) reportTrades(lastTrades);
    });

    // Étiquette posée ou retirée depuis une fenêtre de l'extension, avec la session Supabase du site.
    window.addEventListener('message', (event) => {
      if (event.source !== window || event.origin !== origin || !isTagCopyRequest(event.data)) return;
      const { request_id, op, user_card_id, tag_id } = event.data;
      const answer = (status: number | null, error: string | null, retry_after: string | null = null) => {
        const ok = status !== null && status >= 200 && status < 300;
        const message: TagCopyResult = { source: PAGE_MESSAGE_SOURCE, type: 'tag-copy-result', request_id, ok, error, status, retry_after };
        window.postMessage(message, origin);
      };
      if (!supabaseHeaders) return answer(null, NO_SUPABASE_SESSION);
      const { url, init } = tagCopyRequestInit(op, user_card_id, tag_id, supabaseHeaders);
      originalFetch(url, init)
        .then(async (res) => {
          if (res.ok) return answer(res.status, null);
          const body = (await res.json().catch(() => null)) as { message?: string } | null;
          answer(res.status, body?.message ?? `Supabase : HTTP ${res.status}`, res.headers.get('retry-after'));
        })
        .catch((err: unknown) => answer(null, err instanceof Error ? err.message : String(err)));
    });

    // Carte ajoutée à la liste de souhaits depuis la fenêtre des familles, avec la session Supabase du site.
    // Une requête par message ; le rythme, les pauses et l'arrêt sont tenus par le script de contenu.
    window.addEventListener('message', (event) => {
      if (event.source !== window || event.origin !== origin || !isWishlistAddRequest(event.data)) return;
      const { request_id, card_id } = event.data;
      const answer = (status: number | null, retry_after: string | null, error: string | null) => {
        const message: WishlistAddResult = { source: PAGE_MESSAGE_SOURCE, type: 'wishlist-add-result', request_id, status, retry_after, error };
        window.postMessage(message, origin);
      };
      if (!supabaseHeaders) return answer(null, null, NO_SUPABASE_SESSION);
      // Secours : id du joueur tiré du jeton (champ sub) ; le jeton lui-même ne quitte pas la page.
      const user_id = event.data.user_id ?? userIdFromAuthorization(supabaseHeaders.authorization);
      if (!user_id) return answer(null, null, WISHLIST_NO_USER);
      const { url, init } = wishlistAddRequestInit(user_id, card_id, supabaseHeaders);
      originalFetch(url, init)
        .then(async (res) => {
          if (res.ok) return answer(res.status, null, null);
          const body = (await res.json().catch(() => null)) as { message?: string } | null;
          answer(res.status, res.headers.get('retry-after'), body?.message ?? `Supabase : HTTP ${res.status}`);
        })
        .catch((err: unknown) => answer(null, null, err instanceof Error ? err.message : String(err)));
    });

    window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
      const promise = originalFetch.call(this, input, init);
      try {
        const request = input instanceof Request ? input : null;
        const url = request ? request.url : String(input);
        if (url.startsWith(SUPABASE_ORIGIN)) supabaseHeaders = supabaseAuthHeaders(init?.headers ?? request?.headers) ?? supabaseHeaders;
        const method = init?.method ?? request?.method;
        const market = marketRead(method, url, origin);
        const inspected = inspectedCardId(method, url);
        // DELETE sur la même URL qu'une enchère inspectée (GET) : jamais traité comme une lecture du marché.
        const cancelled = cancelledListingId(method, url, origin);
        if (cancelled) {
          promise
            .then((response) => {
              if (response.ok) reportCancelled(cancelled);
            })
            .catch(() => {});
        } else if (inspected) {
          promise
            .then((response) => {
              if (response.ok) reportInspected(inspected);
            })
            .catch(() => {});
        } else if (market) {
          promise
            .then(async (response) => {
              if (response.ok) reportMarket(market.inspect, await response.clone().json().catch(() => null));
            })
            .catch(() => {});
        } else if (isTradesRead(method, url, origin)) {
          promise
            .then(async (response) => {
              if (response.ok) reportTrades(await response.clone().json().catch(() => null));
            })
            .catch(() => {});
        } else if (isDiscardRequest(method, url, origin)) {
          const bodyPromise: Promise<unknown> =
            init?.body !== undefined ? Promise.resolve(init.body) : request ? request.clone().text() : Promise.resolve(null);
          promise
            .then(async (response) => {
              if (!response.ok) return;
              const [body, json] = await Promise.all([bodyPromise, response.clone().json().catch(() => null)]);
              reportDiscard(url, body, json);
            })
            .catch(() => {});
        } else if (isTagRequest(method, url)) {
          const bodyPromise: Promise<unknown> =
            init?.body !== undefined ? Promise.resolve(init.body) : request ? request.clone().text() : Promise.resolve(null);
          promise
            .then(async (response) => {
              if (!response.ok) return;
              const [body, json] = await Promise.all([bodyPromise, response.clone().json().catch(() => null)]);
              reportTags(method, url, body, json);
            })
            .catch(() => {});
        } else if (isPackOpening(url, origin)) {
          promise
            .then(async (response) => {
              if (response.ok) reportPack(await response.clone().json().catch(() => null));
            })
            .catch(() => {});
        } else if (isListingCreation(method, url, origin)) {
          const bodyPromise: Promise<unknown> =
            init?.body !== undefined ? Promise.resolve(init.body) : request ? request.clone().text() : Promise.resolve(null);
          promise
            .then(async (response) => {
              if (!response.ok) return;
              const [body, json] = await Promise.all([bodyPromise, response.clone().json().catch(() => null)]);
              report(body, json);
            })
            .catch(() => {});
        }
      } catch {
        // Ne jamais gêner le site.
      }
      return promise;
    };

    const proto = XMLHttpRequest.prototype;
    const originalOpen = proto.open;
    const originalSend = proto.send;
    const meta = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
    proto.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
      meta.set(this, { method, url: String(url) });
      return (originalOpen as (...args: unknown[]) => void).call(this, method, url, ...rest);
    } as typeof proto.open;
    proto.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
      try {
        const info = meta.get(this);
        const market = info ? marketRead(info.method, info.url, origin) : null;
        const inspected = info ? inspectedCardId(info.method, info.url) : null;
        const cancelled = info ? cancelledListingId(info.method, info.url, origin) : null;
        if (cancelled) {
          this.addEventListener(
            'load',
            () => {
              if (this.status >= 200 && this.status < 300) reportCancelled(cancelled);
            },
            { once: true },
          );
        } else if (inspected) {
          this.addEventListener(
            'load',
            () => {
              if (this.status >= 200 && this.status < 300) reportInspected(inspected);
            },
            { once: true },
          );
        } else if (market) {
          this.addEventListener(
            'load',
            () => {
              if (this.status < 200 || this.status >= 300) return;
              try {
                reportMarket(market.inspect, JSON.parse(this.responseText));
              } catch {
                // réponse non JSON
              }
            },
            { once: true },
          );
        } else if (info && isTradesRead(info.method, info.url, origin)) {
          this.addEventListener(
            'load',
            () => {
              if (this.status < 200 || this.status >= 300) return;
              try {
                reportTrades(JSON.parse(this.responseText));
              } catch {
                // réponse non JSON
              }
            },
            { once: true },
          );
        } else if (info && isDiscardRequest(info.method, info.url, origin)) {
          this.addEventListener(
            'load',
            () => {
              if (this.status < 200 || this.status >= 300) return;
              let json: unknown = null;
              try {
                json = JSON.parse(this.responseText);
              } catch {
                // réponse vide ou non JSON
              }
              reportDiscard(info.url, body, json);
            },
            { once: true },
          );
        } else if (info && isTagRequest(info.method, info.url)) {
          this.addEventListener(
            'load',
            () => {
              if (this.status < 200 || this.status >= 300) return;
              let json: unknown = null;
              try {
                json = JSON.parse(this.responseText);
              } catch {
                // réponse vide (204) ou non JSON
              }
              reportTags(info.method, info.url, body, json);
            },
            { once: true },
          );
        } else if (info && isPackOpening(info.url, origin)) {
          this.addEventListener(
            'load',
            () => {
              if (this.status < 200 || this.status >= 300) return;
              try {
                reportPack(JSON.parse(this.responseText));
              } catch {
                // réponse non JSON
              }
            },
            { once: true },
          );
        } else if (info && isListingCreation(info.method, info.url, origin)) {
          this.addEventListener(
            'load',
            () => {
              if (this.status < 200 || this.status >= 300) return;
              let json: unknown = null;
              try {
                json = JSON.parse(this.responseText);
              } catch {
                // réponse non JSON
              }
              report(body, json);
            },
            { once: true },
          );
        }
      } catch {
        // Ne jamais gêner le site.
      }
      return originalSend.call(this, body);
    };
  },
});
