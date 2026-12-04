import { browser } from 'wxt/browser';
import { loadFirstCollectionPage } from '@/lib/collection/load';
import { db } from '@/lib/db';
import type { LoadFirstPageResponse, PriceJobState, Request } from '@/lib/messages';
import { loadOwnedCardPrices } from '@/lib/prices/load';

export default defineBackground(() => {
  // Ouvre la base au démarrage pour qu'elle soit créée dès l'installation.
  db.open()
    .then(() => console.info(`[WikiMasters] base « ${db.name} » prête (v${db.verno})`))
    .catch((err) => console.error('[WikiMasters] ouverture de la base impossible', err));

  let priceJob: PriceJobState = { state: 'idle' };

  function startPriceJob() {
    if (priceJob.state === 'running') return;
    priceJob = { state: 'running', progress: { total: 0, done: 0, failed: 0, waitingUntil: null } };
    // Un appel d'API toutes les 20 s empêche Chrome d'endormir le service worker pendant les attentes.
    const keepAlive = setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
    loadOwnedCardPrices(db, {
      onProgress: (progress) => {
        priceJob = { state: 'running', progress };
      },
    })
      .then((progress) => {
        priceJob = { state: 'finished', progress };
      })
      .catch((err: unknown) => {
        console.error('[WikiMasters] chargement des prix interrompu', err);
        const progress = priceJob.state === 'running' ? priceJob.progress : null;
        priceJob = { state: 'error', error: err instanceof Error ? err.message : String(err), progress };
      })
      .finally(() => clearInterval(keepAlive));
  }

  browser.runtime.onMessage.addListener((message: Request, _sender, sendResponse) => {
    switch (message?.type) {
      case 'collection:load-first-page':
        loadFirstCollectionPage(db)
          .then((data) => sendResponse({ ok: true, data } satisfies LoadFirstPageResponse))
          .catch((err: unknown) => {
            console.error('[WikiMasters] chargement de la collection impossible', err);
            const error = err instanceof Error ? err.message : String(err);
            sendResponse({ ok: false, error } satisfies LoadFirstPageResponse);
          });
        return true; // réponse asynchrone
      case 'prices:start':
        startPriceJob();
        sendResponse(priceJob);
        return;
      case 'prices:status':
        sendResponse(priceJob);
        return;
    }
  });
});
