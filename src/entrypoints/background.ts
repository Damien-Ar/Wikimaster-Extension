import { browser } from 'wxt/browser';
import { loadFirstCollectionPage } from '@/lib/collection/load';
import { db } from '@/lib/db';
import type { LoadFirstPageResponse, Request } from '@/lib/messages';

export default defineBackground(() => {
  // Ouvre la base au démarrage pour qu'elle soit créée dès l'installation.
  db.open()
    .then(() => console.info(`[WikiMasters] base « ${db.name} » prête (v${db.verno})`))
    .catch((err) => console.error('[WikiMasters] ouverture de la base impossible', err));

  browser.runtime.onMessage.addListener((message: Request, _sender, sendResponse) => {
    if (message?.type !== 'collection:load-first-page') return;

    loadFirstCollectionPage(db)
      .then((data) => sendResponse({ ok: true, data } satisfies LoadFirstPageResponse))
      .catch((err: unknown) => {
        console.error('[WikiMasters] chargement de la collection impossible', err);
        const error = err instanceof Error ? err.message : String(err);
        sendResponse({ ok: false, error } satisfies LoadFirstPageResponse);
      });
    return true; // réponse asynchrone
  });
});
