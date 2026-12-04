import { isListingCreation, listingIdFromResponse, PAGE_MESSAGE_SOURCE, parseListingPayload, type SiteListingMessage } from '@/lib/market/siteListing';

/**
 * Monde MAIN : observe les mises en vente faites dans l'interface du site (fetch et XHR),
 * comme bridge/intercept.js du legacy. Ne modifie ni la requête ni la réponse.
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

    const originalFetch = window.fetch;
    window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
      const promise = originalFetch.call(this, input, init);
      try {
        const request = input instanceof Request ? input : null;
        const url = request ? request.url : String(input);
        const method = init?.method ?? request?.method;
        if (isListingCreation(method, url, origin)) {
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
        if (info && isListingCreation(info.method, info.url, origin)) {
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
