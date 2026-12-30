import '@/lib/zodConfig';
import { browser } from 'wxt/browser';
import { db } from '@/lib/db';
import { loadCollection } from '@/lib/collection/loadAll';
import { createSaleCancelledHandler } from '@/lib/collection/catchUp';
import { buildDuplicates } from '@/lib/collection/duplicates';
import { applyPackOpening } from '@/lib/collection/packs';
import { readPullStats, resetPullStats } from '@/lib/collection/pullStats';
import { applyTagChanges } from '@/lib/collection/tags';
import { recordAuctions } from '@/lib/market/auctions';
import { cardPreviews, recordTrades, tradePrices } from '@/lib/trades/trades';
import { knownWikipediaUrls } from '@/lib/cards/wikipedia';
import { cardFromSupabaseRow } from '@/lib/cards/supabaseCard';
import { readWishlistPage, searchCatalog } from '@/lib/cards/catalog';
import { searchMarket } from '@/lib/families/market';
import { recordRefusals, setFriendMark } from '@/lib/friends/friends';
import { getFamilyTagState, setFamilyTag } from '@/lib/families/tags';
import {
  addCardsToFamily,
  createFamily,
  deleteFamily,
  FAMILY_PRICE_PRIORITY,
  getFamilyDetail,
  listMissingCards,
  listFamilies,
  removeCardFromFamily,
  renameFamily,
  setFamilyCover,
  setFamilyMaxPrice,
} from '@/lib/families/families';
import { applyImport, exportFromDb, parseFamilyFile, previewImport, saveCardRows, unknownFamilyCards } from '@/lib/families/transfer';
import { loadWishlistIntoFamily, wishlistFamilies } from '@/lib/families/wishlist';
import type { CollectionLoadOptions } from '@/lib/collection/loadAll';
import type { Rarity } from '@/lib/db/schemas';
import type { CollectionJob, CollectionStatus, Request } from '@/lib/messages';
import { closeSale, forgetCard, forgetCopies, openSale, readSalePage, recordListing, recordSiteListing, saleTagOptions } from '@/lib/market/sale';
import { pricesForShownCards } from '@/lib/prices/lookup';
import { enqueueInspectedCard, enqueuePrices } from '@/lib/prices/queue';
import { INITIAL_WORKER_STATE, PriceWorker, type WorkerState } from '@/lib/prices/worker';
import { parseSettings, readSettings, SETTINGS_KEY } from '@/lib/settings';

const ALARM = 'price-worker';
const STATE_KEY = 'priceWorker';
const LAST_LOADS_KEY = 'collectionLastLoads';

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
    isDisabled: async () => (await readSettings(browser.storage.local)).pausePrices,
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

  // Chargement des prix réactivé dans le popup : la file reprend tout de suite.
  browser.storage.onChanged.addListener((changes, area) => {
    const change = changes[SETTINGS_KEY];
    if (area === 'local' && change && !parseSettings(change.newValue).pausePrices) runWorker();
  });

  // Reprise après une pause (alarme) ou au réveil du service worker.
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) runWorker();
  });
  runWorker();

  // Chargement complet de la collection : une seule exécution à la fois, suivie par la page.
  let collectionJob: CollectionJob = { state: 'idle' };

  async function readLastLoads(): Promise<CollectionStatus['lastLoads']> {
    const stored = await browser.storage.local.get(LAST_LOADS_KEY);
    return (stored[LAST_LOADS_KEY] as CollectionStatus['lastLoads'] | undefined) ?? {};
  }

  async function collectionStatus(): Promise<CollectionStatus> {
    return { job: collectionJob, lastLoads: await readLastLoads() };
  }

  function startCollectionLoad(options: CollectionLoadOptions) {
    if (collectionJob.state === 'running') return;
    const startedAt = Date.now();
    collectionJob = {
      state: 'running',
      options,
      startedAt,
      progress: { loadedPages: 0, totalPages: null, newCopies: 0, saved: 0, waitingUntil: null },
    };
    const keepAlive = setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
    loadCollection(db, options, {
      onProgress: (progress) => {
        if (collectionJob.state === 'running') collectionJob = { ...collectionJob, progress };
        // Les prix des pages lues sont déjà en file : on les charge sans attendre la fin.
        runWorker();
      },
    })
      .then(async (result) => {
        collectionJob = { state: 'finished', result, finishedAt: Date.now() };
        if (result.stoppedOnKnown || result.reachedEnd) {
          const lastLoads = await readLastLoads();
          for (const rarity of result.rarities) lastLoads[rarity as Rarity] = startedAt;
          await browser.storage.local.set({ [LAST_LOADS_KEY]: lastLoads });
        }
      })
      .catch((err: unknown) => {
        console.error('[WikiMasters] chargement de la collection interrompu', err);
        const progress = collectionJob.state === 'running' ? collectionJob.progress : null;
        collectionJob = { state: 'error', error: err instanceof Error ? err.message : String(err), progress, finishedAt: Date.now() };
      })
      .finally(() => {
        clearInterval(keepAlive);
        runWorker();
      });
  }

  // Vente annulée sur le site : la carte revient avec un nouvel id d'exemplaire, que l'extension ne connaît pas.
  // La décision est prise ici, seul endroit qui connaît l'état réel du chargement (un par navigateur, quel que
  // soit l'onglet) : après ~1 s, chargement incrémental de toutes les raretés, sauf s'il y en a déjà un.
  const onSaleCancelled = createSaleCancelledHandler({
    isRunning: () => collectionJob.state === 'running',
    start: startCollectionLoad,
  });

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
      case 'collection:load':
        startCollectionLoad(message.options);
        return reply(collectionStatus(), sendResponse, 'chargement de la collection impossible');
      case 'collection:duplicates':
        return reply(readLastLoads().then((lastLoads) => buildDuplicates(db, lastLoads)), sendResponse, 'doublons indisponibles');
      case 'collection:status':
        return reply(collectionStatus(), sendResponse, 'état du chargement indisponible');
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
          pricesForShownCards(db, message.cards, Date.now(), { enqueue: message.enqueue !== false }).then((data) => {
            runWorker();
            return data;
          }),
          sendResponse,
          'prix des cartes affichées indisponibles',
        );
      case 'sale:data':
        return reply(
          openSale(db, Date.now(), message.filter).then((data) => {
            if (data.pricesQueued) runWorker();
            return data;
          }),
          sendResponse,
          'vente rapide indisponible',
        );
      case 'sale:page':
        return reply(Promise.resolve(readSalePage(message.session, message.offset)), sendResponse, 'page indisponible');
      case 'sale:close':
        closeSale(message.session);
        return reply(Promise.resolve(null), sendResponse, 'fermeture impossible');
      case 'sale:tags':
        return reply(saleTagOptions(db), sendResponse, 'étiquettes indisponibles');
      case 'sale:listed':
        return reply(recordListing(db, message.sale).then(() => null), sendResponse, 'enregistrement de la vente impossible');
      case 'sale:cancelled':
        console.info('[WikiMasters] vente annulée sur le site', message.listing_id);
        return reply(
          onSaleCancelled().then(async (started) => ({ started, status: await collectionStatus() })),
          sendResponse,
          'rattrapage de la vente annulée impossible',
        );
      case 'sale:listed-by-site':
        return reply(recordSiteListing(db, message.sale), sendResponse, 'suivi de la vente impossible');
      case 'packs:opened':
        return reply(
          applyPackOpening(db, message.response).then((result) => {
            if (result.pricesQueued) runWorker();
            return result;
          }),
          sendResponse,
          'ajout du paquet impossible',
        );
      case 'pulls:stats':
        return reply(readPullStats(db), sendResponse, 'statistiques de tirage indisponibles');
      case 'pulls:reset':
        return reply(resetPullStats(db).then(() => readPullStats(db)), sendResponse, 'réinitialisation des statistiques impossible');
      case 'tags:changed':
        return reply(applyTagChanges(db, message.changes), sendResponse, 'mise à jour des étiquettes impossible');
      case 'cards:discarded':
        return reply(forgetCopies(db, message.copy_ids), sendResponse, 'retrait des cartes défaussées impossible');
      case 'cards:wikipedia-urls':
        return reply(knownWikipediaUrls(db, message.names), sendResponse, 'liens Wikipédia indisponibles');
      case 'market:seen':
        return reply(
          recordAuctions(db, message.response, { inspect: message.inspect }).then((result) => {
            if (result.enqueued) runWorker();
            return result;
          }),
          sendResponse,
          'lecture du marché impossible',
        );
      case 'trades:seen':
        return reply(
          recordTrades(db, message.response).then(async (trades) => {
            if (message.user_id) await recordRefusals(db, trades, message.user_id);
            return trades;
          }),
          sendResponse,
          'lecture des échanges impossible',
        );
      case 'friends:set-mark':
        return reply(
          setFriendMark(db, message.friend_id, message.card_id, message.mark).then(() => null),
          sendResponse,
          'marquage impossible',
        );
      case 'trades:prices':
      case 'prices:for-keys':
        return reply(
          tradePrices(db, message.requests, { enqueue: message.enqueue }).then((data) => {
            if (data.enqueued) runWorker();
            return data;
          }),
          sendResponse,
          'prix des échanges indisponibles',
        );
      case 'cards:previews':
        return reply(cardPreviews(db, message.names), sendResponse, 'fiches des cartes indisponibles');
      case 'cards:inspected':
        return reply(
          (async () => {
            const row = message.row !== undefined ? cardFromSupabaseRow(message.row, Date.now()) : null;
            if (row && row.card_id === message.card_id) await db.cards.put(row);
            return enqueueInspectedCard(db, message.card_id);
          })().then(async (enqueued) => {
            // Diagnostic : pourquoi rien n'a été mis en file (carte inconnue, prix jugé à jour…).
            const [card, prices, copies] = await Promise.all([
              db.cards.get(message.card_id),
              db.prices.where('card_id').equals(message.card_id).toArray(),
              db.copies.where('card_id').equals(message.card_id).count(),
            ]);
            console.info(
              `[WikiMasters] carte inspectée ${card?.name ?? message.card_id} : ${enqueued} prix mis en tête de file`,
              { card_id: message.card_id, connue: !!card, exemplaires: copies, prix: prices },
            );
            if (enqueued) runWorker();
            return { enqueued, known: !!card };
          }),
          sendResponse,
          'chargement du prix de la carte impossible',
        );
      case 'sale:not-owned':
        return reply(forgetCard(db, message.card_id).then(() => null), sendResponse, 'mise à jour de la collection impossible');
      case 'families:list':
        // Les prix des cartes des familles passent en file : après ceux de l'écran, avant la collection.
        return reply(
          listFamilies(db, { enqueue: FAMILY_PRICE_PRIORITY.list }).then((data) => {
            runWorker();
            return data;
          }),
          sendResponse,
          'familles indisponibles',
        );
      case 'families:detail':
        return reply(
          getFamilyDetail(db, message.family_id, { enqueue: FAMILY_PRICE_PRIORITY.detail }).then((data) => {
            runWorker();
            return data;
          }),
          sendResponse,
          'famille indisponible',
        );
      case 'families:tag-state':
        return reply(getFamilyTagState(db, message.family_id), sendResponse, 'étiquettes de la famille indisponibles');
      case 'families:set-tag':
        return reply(setFamilyTag(db, message.family_id, message.tag_id).then(() => null), sendResponse, 'lien avec l’étiquette impossible');
      case 'families:missing':
        return reply(
          listMissingCards(db, { enqueue: FAMILY_PRICE_PRIORITY.list }).then((data) => {
            runWorker();
            return data;
          }),
          sendResponse,
          'cartes manquantes indisponibles',
        );
      case 'families:create':
        return reply(createFamily(db, message.name), sendResponse, 'création de la famille impossible');
      case 'families:rename':
        return reply(renameFamily(db, message.family_id, message.name).then(() => null), sendResponse, 'renommage impossible');
      case 'families:delete':
        return reply(deleteFamily(db, message.family_id).then(() => null), sendResponse, 'suppression de la famille impossible');
      case 'families:add-cards':
        return reply(addCardsToFamily(db, message.family_id, message.card_ids), sendResponse, 'ajout des cartes impossible');
      case 'families:remove-card':
        return reply(removeCardFromFamily(db, message.family_id, message.card_id), sendResponse, 'retrait de la carte impossible');
      case 'families:set-cover':
        return reply(setFamilyCover(db, message.family_id, message.card_id).then(() => null), sendResponse, 'choix de l’image impossible');
      case 'families:set-max-price':
        return reply(setFamilyMaxPrice(db, message.family_id, message.max_price).then(() => null), sendResponse, 'réglage du prix maximum impossible');
      case 'families:export':
        return reply(exportFromDb(db, message.family_ids), sendResponse, 'export des familles impossible');
      case 'families:import-preview':
        return reply(
          Promise.resolve().then(() => previewImport(db, parseFamilyFile(message.text))),
          sendResponse,
          'lecture du fichier de familles impossible',
        );
      case 'families:import':
        return reply(
          Promise.resolve().then(() => applyImport(db, parseFamilyFile(message.text), message.choices)),
          sendResponse,
          'import des familles impossible',
        );
      case 'families:unknown-cards':
        return reply(unknownFamilyCards(db), sendResponse, 'cartes des familles indisponibles');
      case 'families:card-rows':
        return reply(saveCardRows(db, message.rows), sendResponse, 'enregistrement des cartes importées impossible');
      case 'families:market-search':
        return reply(searchMarket(db, message.query, message.page), sendResponse, 'recherche sur le marché impossible');
      case 'cards:search-catalog':
        return reply(searchCatalog(db, message.search, { familyId: message.family_id }), sendResponse, 'recherche de cartes impossible');
      case 'cards:wishlist-page':
        return reply(readWishlistPage(db, message.page), sendResponse, 'lecture de la liste de souhaits impossible');
      case 'families:wishlist-families':
        return reply(wishlistFamilies(db), sendResponse, 'familles indisponibles');
      case 'families:load-wishlist':
        return reply(loadWishlistIntoFamily(db, message.card_ids, message.target), sendResponse, 'chargement de la liste de souhaits impossible');
      case 'prices:status':
        worker.status().then(sendResponse);
        return true;
    }
  });
});
