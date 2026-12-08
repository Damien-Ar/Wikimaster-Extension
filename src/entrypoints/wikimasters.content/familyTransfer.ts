import { loadMissingCards, type MissingCardsLoad } from '@/lib/families/transfer';
import {
  CARD_ROWS_BATCH,
  isCardsFetchedMessage,
  NO_SUPABASE_SESSION,
  PAGE_MESSAGE_SOURCE,
  type FetchCardsRequest,
} from '@/lib/market/siteListing';
import { send } from './familiesRoute';

/**
 * Lit un lot de cartes sur Supabase : la requête part de la page (monde MAIN), avec la session du site.
 * Rejette avec NO_SUPABASE_SESSION si la page n'a pas encore vu d'appel Supabase du site.
 */
function fetchCardsBatch(card_ids: string[], timeoutMs = 20_000): Promise<unknown[]> {
  const request_id = crypto.randomUUID();
  return new Promise<unknown[]>((resolve, reject) => {
    const timer = setTimeout(() => finish(null, 'La page n’a pas répondu.'), timeoutMs);
    function finish(rows: unknown[] | null, error: string | null) {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      if (rows) resolve(rows);
      else reject(new Error(error ?? 'Lecture des cartes impossible.'));
    }
    function onMessage(event: MessageEvent) {
      if (event.source !== window || !isCardsFetchedMessage(event.data) || event.data.request_id !== request_id) return;
      finish(event.data.rows, event.data.error);
    }
    window.addEventListener('message', onMessage);
    const ask: FetchCardsRequest = { source: PAGE_MESSAGE_SOURCE, type: 'fetch-cards-request', request_id, card_ids };
    window.postMessage(ask, location.origin);
  });
}

/** Cartes des familles importées absentes de la base : lues par lots de 50, puis enregistrées par le service worker. */
export function loadImportedCards(cardIds: readonly string[], onProgress?: (done: number, total: number) => void): Promise<MissingCardsLoad> {
  return loadMissingCards(cardIds, {
    fetchBatch: fetchCardsBatch,
    save: (rows) => send<string[]>({ type: 'families:card-rows', rows }),
    batchSize: CARD_ROWS_BATCH,
    noSessionError: NO_SUPABASE_SESSION,
    onProgress,
  });
}

/** Télécharge un texte comme fichier (lien download sur un Blob, sans permission downloads). */
export function downloadText(text: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
