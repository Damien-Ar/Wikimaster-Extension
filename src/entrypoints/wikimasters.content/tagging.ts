import { browser } from 'wxt/browser';
import type { Request } from '@/lib/messages';
import { isTagCopyResult, PAGE_MESSAGE_SOURCE, type TagCopyRequest } from '@/lib/market/siteListing';

/**
 * Pose ou retire une étiquette sur un exemplaire : la requête part de la page (session Supabase du site),
 * puis la collection de l'extension est mise à jour. Rejette avec le message d'erreur du site.
 */
export function tagCopy(op: 'add' | 'remove', user_card_id: string, tag_id: string, timeoutMs = 15_000): Promise<void> {
  const request_id = crypto.randomUUID();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => finish('La page n’a pas répondu.'), timeoutMs);
    function finish(error: string | null) {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      if (error) return reject(new Error(error));
      const message: Request = {
        type: 'tags:changed',
        changes: {
          add: op === 'add' ? [{ user_card_id, tag_id }] : [],
          remove: op === 'remove' ? [{ user_card_id, tag_id }] : [],
          upsertTags: [],
          deleteTagIds: [],
        },
      };
      browser.runtime.sendMessage(message).then(() => resolve(), () => resolve());
    }
    function onMessage(event: MessageEvent) {
      if (event.source !== window || !isTagCopyResult(event.data) || event.data.request_id !== request_id) return;
      finish(event.data.ok ? null : (event.data.error ?? 'Étiquette refusée par le site.'));
    }
    window.addEventListener('message', onMessage);
    const ask: TagCopyRequest = { source: PAGE_MESSAGE_SOURCE, type: 'tag-copy-request', request_id, op, user_card_id, tag_id };
    window.postMessage(ask, location.origin);
  });
}
