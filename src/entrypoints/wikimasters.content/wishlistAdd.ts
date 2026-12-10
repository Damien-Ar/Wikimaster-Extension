import { WISHLIST_NO_ANSWER, type WishlistAddResponse } from '@/lib/families/wishlist';
import { isWishlistAddResult, PAGE_MESSAGE_SOURCE, type WishlistAddRequest } from '@/lib/market/siteListing';

/**
 * Ajoute une carte à la liste de souhaits du site : la requête part de la page (session Supabase du site, monde MAIN).
 * user_id null : la page tire l'id du joueur du jeton Supabase capturé. Ne rejette jamais : la réponse de la page,
 * ou WISHLIST_NO_ANSWER si elle ne répond pas à temps.
 */
export function addToWishlist(user_id: string | null, card_id: string, timeoutMs = 30_000): Promise<WishlistAddResponse> {
  const request_id = crypto.randomUUID();
  return new Promise<WishlistAddResponse>((resolve) => {
    const timer = setTimeout(() => finish({ status: null, retry_after: null, error: WISHLIST_NO_ANSWER }), timeoutMs);
    function finish(response: WishlistAddResponse) {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      resolve(response);
    }
    function onMessage(event: MessageEvent) {
      if (event.source !== window || !isWishlistAddResult(event.data) || event.data.request_id !== request_id) return;
      const { status, retry_after, error } = event.data;
      finish({
        status: typeof status === 'number' ? status : null,
        retry_after: typeof retry_after === 'string' ? retry_after : null,
        error: typeof error === 'string' ? error : null,
      });
    }
    window.addEventListener('message', onMessage);
    const ask: WishlistAddRequest = { source: PAGE_MESSAGE_SOURCE, type: 'wishlist-add-request', request_id, user_id, card_id };
    window.postMessage(ask, location.origin);
  });
}
