import { browser } from 'wxt/browser';
import { loadFirstCollectionPage } from '@/lib/collection/load';
import { db } from '@/lib/db';
import type { EnqueueResponse, LoadFirstPageResponse, Request } from '@/lib/messages';
import { pricesForShownCards } from '@/lib/prices/lookup';
import { enqueueCollectionPrices, enqueuePrices } from '@/lib/prices/queue';
import { INITIAL_WORKER_STATE, PriceWorker, type WorkerState } from '@/lib/prices/worker';

const ALARM = 'price-worker';
const STATE_KEY = 'priceWorker';

export default defineBackground(() => {
  // Ouvre la base au démarrage pour qu'elle soit créée dès l'installation.
  db.open()
    .then(() => console.info(`[WikiMasters] base « ${db.name} » prête (v${db.verno})`))
    .catch((err) => console.error('[WikiMasters] ouverture de la base impossible', err));

  const worker = new PriceWorker({
    db,
    loadState: async () => {
      const stored = await browser.storage.local.get(STATE_KEY);
      return { ...INITIAL_WORKER_STATE, ...(stored[STATE_KEY] as Partial<WorkerState> | undefined) };
    },
    saveState: (state) => browser.storage.local.set({ [STATE_KEY]: state }),
    wakeAt: (when) => void browser.alarms.create(ALARM, { when }),
  });

  /** Lance le job ; un appel d'API toutes les 20 s empêche Chrome d'endormir le service worker. */
  function runWorker() {
    if (worker.running) return;
    const keepAlive = setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
    worker
      .kick()
      .catch((err) => console.error('[WikiMasters] job des prix interrompu', err))
      .finally(() => clearInterval(keepAlive));
  }

  // Reprise après une pause (alarme) ou au réveil du service worker.
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) runWorker();
  });
  runWorker();

  const reply = <T>(promise: Promise<T>, sendResponse: (r: unknown) => void, label: string) => {
    promise
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err: unknown) => {
        console.error(`[WikiMasters] ${label}`, err);
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      });
    return true; // réponse asynchrone
  };

  browser.runtime.onMessage.addListener((message: Request, _sender, sendResponse) => {
    switch (message?.type) {
      case 'collection:load-first-page':
        return reply(loadFirstCollectionPage(db), sendResponse, 'chargement de la collection impossible');
      case 'prices:enqueue-collection':
        return reply(
          enqueueCollectionPrices(db).then((added) => {
            runWorker();
            return { added } satisfies (EnqueueResponse & { ok: true })['data'];
          }),
          sendResponse,
          'mise en file des prix impossible',
        );
      case 'prices:enqueue':
        return reply(
          enqueuePrices(db, message.requests, message.priority).then((added) => {
            runWorker();
            return { added };
          }),
          sendResponse,
          'mise en file des prix impossible',
        );
      case 'prices:for-cards':
        return reply(
          pricesForShownCards(db, message.cards).then((data) => {
            runWorker();
            return data;
          }),
          sendResponse,
          'prix des cartes affichées indisponibles',
        );
      case 'prices:status':
        worker.status().then(sendResponse);
        return true;
    }
  });
});
