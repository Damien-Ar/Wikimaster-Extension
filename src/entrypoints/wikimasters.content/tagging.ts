import { browser } from 'wxt/browser';
import { WISHLIST_NO_ANSWER, type WishlistAddResponse } from '@/lib/families/wishlist';
import type { Request } from '@/lib/messages';
import { isTagCopyResult, NO_SUPABASE_SESSION, PAGE_MESSAGE_SOURCE, type TagCopyRequest } from '@/lib/market/siteListing';

/**
 * Pose ou retire une étiquette sur un exemplaire : la requête part de la page (session Supabase du site), puis la
 * collection de l'extension est mise à jour (succès, ou 409 : étiquette déjà posée). Ne rejette jamais.
 */
export function requestTagCopy(op: 'add' | 'remove', user_card_id: string, tag_id: string, timeoutMs = 15_000): Promise<WishlistAddResponse> {
  const request_id = crypto.randomUUID();
  return new Promise<WishlistAddResponse>((resolve) => {
    const timer = setTimeout(() => finish({ status: null, retry_after: null, error: WISHLIST_NO_ANSWER }), timeoutMs);
    function finish(response: WishlistAddResponse) {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      const { status } = response;
      if (status === null || !((status >= 200 && status < 300) || status === 409)) return resolve(response);
      const message: Request = {
        type: 'tags:changed',
        changes: {
          add: op === 'add' ? [{ user_card_id, tag_id }] : [],
          remove: op === 'remove' ? [{ user_card_id, tag_id }] : [],
          upsertTags: [],
          deleteTagIds: [],
        },
      };
      browser.runtime.sendMessage(message).then(() => resolve(response), () => resolve(response));
    }
    function onMessage(event: MessageEvent) {
      if (event.source !== window || !isTagCopyResult(event.data) || event.data.request_id !== request_id) return;
      const { status, retry_after, error } = event.data;
      finish({ status, retry_after, error });
    }
    window.addEventListener('message', onMessage);
    const ask: TagCopyRequest = { source: PAGE_MESSAGE_SOURCE, type: 'tag-copy-request', request_id, op, user_card_id, tag_id };
    window.postMessage(ask, location.origin);
  });
}

/** Comme requestTagCopy, mais rejette avec le message d'erreur du site. */
export async function tagCopy(op: 'add' | 'remove', user_card_id: string, tag_id: string): Promise<void> {
  const { status, error } = await requestTagCopy(op, user_card_id, tag_id);
  if (status !== null && status >= 200 && status < 300) return;
  if (error === WISHLIST_NO_ANSWER) throw new Error('La page n’a pas répondu.');
  if (error === NO_SUPABASE_SESSION) throw new Error('Session du site pas encore vue : recharge la page puis réessaie.');
  throw new Error(error ?? 'Étiquette refusée par le site.');
}
