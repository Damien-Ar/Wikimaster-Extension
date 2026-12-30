import type { CollectionLoadOptions, CollectionLoadProgress, CollectionLoadResult } from './collection/loadAll';
import type { Rarity } from './db/schemas';
export type { FamilyDetail, FamilySummary } from './families/families';
export type { PullStats } from './collection/pullStats';
import type { CatalogQuery, searchCatalog } from './cards/catalog';
export type CatalogSearchResponse = Awaited<ReturnType<typeof searchCatalog>>;
export type { FamilyTagState, TagCardGroup } from './families/tags';
export type { WishlistPageOutcome } from './cards/catalog';
export type { WishlistFamilies, WishlistIntoFamilyResult } from './families/wishlist';
import type { WishlistFamilyTarget } from './families/wishlist';
import type { SaleFilter } from './market/sale';
import type { FamilyTagState } from './families/tags';
import type { FriendMark } from './db/schemas';
import type { searchMarket } from './families/market';
export type MarketSearchResponse = Awaited<ReturnType<typeof searchMarket>>;
import type { recordListing, recordSiteListing } from './market/sale';
import type { recordAuctions } from './market/auctions';
import type { TagChanges } from './market/siteListing';
import type { ConflictChoice } from './families/transfer';
export type { ConflictChoice, FamilyFileEntry, ImportPreview, ImportResult } from './families/transfer';
import type { ShownCard, ShownCardPrice } from './prices/lookup';
import type { PriceRequest } from './prices/queue';
import type { WorkerStatus } from './prices/worker';
import type { CardPreviewInfo, Trade, TradePrice } from './trades/trades';

/** Messages échangés entre les pages de l'extension et le service worker. */
export type Request =
  /** Lance le chargement complet (une seule exécution à la fois). Réponse : CollectionStatus. */
  | { type: 'collection:load'; options: CollectionLoadOptions }
  /** Réponse : CollectionStatus. */
  | { type: 'collection:status' }
  /** Doublons de la collection. Réponse : Response<DuplicatesData>. */
  | { type: 'collection:duplicates' }
  /** Met en file des prix précis (ex. cartes affichées). Réponse : EnqueueResponse. */
  | { type: 'prices:enqueue'; requests: PriceRequest[]; priority: number }
  /** Prix des cartes affichées sur le site ; met en file ceux à charger. Réponse : PricesForCardsResponse. */
  | { type: 'prices:for-cards'; cards: ShownCard[]; enqueue?: boolean }
  /** Réponse : WorkerStatus. */
  | { type: 'prices:status' }
  /** Ouvre la vente rapide : liste filtrée gardée par le service worker, résumé et première page ; met en file les prix à charger. Réponse : Response<SaleOpened>. */
  | { type: 'sale:data'; filter?: SaleFilter }
  /** Page suivante de la liste ouverte. Réponse : Response<SaleRow[] | null> (null : liste expirée). */
  | { type: 'sale:page'; session: string; offset: number }
  /** Fenêtre fermée : la liste n'est plus gardée. Réponse : Response<null>. */
  | { type: 'sale:close'; session: string }
  /** Étiquettes portées par au moins un exemplaire, avec leur nombre. Réponse : Response<SaleTagOption[]>. */
  | { type: 'sale:tags' }
  /** Une mise en vente a réussi. Réponse : Response<null>. */
  | { type: 'sale:listed'; sale: Parameters<typeof recordListing>[1] }
  /** Mise en vente faite dans l'interface du site. Réponse : Response<boolean> (exemplaire connu). */
  | { type: 'sale:listed-by-site'; sale: Parameters<typeof recordSiteListing>[1] }
  /**
   * Vente annulée sur le site (DELETE /api/marketplace/{id}) : après ~1 s, chargement incrémental de la collection
   * s'il n'y en a pas déjà un en cours. Réponse : Response<SaleCancelledResult>.
   */
  | { type: 'sale:cancelled'; listing_id: string }
  /** Paquet ouvert sur le site (réponse brute de /api/packs/open). Réponse : Response<PackApplyResult>. */
  | { type: 'packs:opened'; response: unknown }
  /** Répartition des cartes tirées par rareté (panneau de /pulls). Réponse : Response<PullStats>. */
  | { type: 'pulls:stats' }
  /** Vide le journal des tirages. Réponse : Response<PullStats> (répartition vide). */
  | { type: 'pulls:reset' }
  /** Étiquettes changées sur le site. Réponse : Response<TagApplyResult>. */
  | { type: 'tags:changed'; changes: TagChanges }
  /** Exemplaires défaussés sur le site. Réponse : Response<number> (exemplaires retirés). */
  | { type: 'cards:discarded'; copy_ids: string[] }
  /** Liens Wikipédia connus pour ces titres. Réponse : Response<Record<titre normalisé, url>>. */
  | { type: 'cards:wikipedia-urls'; names: string[] }
  /** Réponse du marché lue sur le site. Réponse : Response<ReturnType<typeof recordAuctions>>. */
  | { type: 'market:seen'; inspect: boolean; response: unknown }
  /**
   * Carte inspectée sur le site : son prix passe en tête de file. row : ligne Supabase de la carte, lue par la page
   * quand l'extension ne la connaissait pas. Réponse : Response<{ enqueued: number; known: boolean }>.
   */
  | { type: 'cards:inspected'; card_id: string; row?: unknown }
  /** Le site dit que la carte n'est plus possédée. Réponse : Response<null>. */
  | { type: 'sale:not-owned'; card_id: string }
  /** Réponse : Response<FamilySummary[]>. */
  | { type: 'families:list' }
  /** Réponse : Response<FamilyDetail | null>. */
  | { type: 'families:detail'; family_id: string }
  /** Étiquettes, lien et écarts d'une famille. Réponse : Response<FamilyTagState | null>. */
  | { type: 'families:tag-state'; family_id: string }
  /** Lie la famille à une étiquette, ou retire le lien (null). Réponse : Response<null>. */
  | { type: 'families:set-tag'; family_id: string; tag_id: string | null }
  /** Cartes manquantes de toutes les familles. Réponse : Response<MissingCardView[]>. */
  | { type: 'families:missing' }
  /** Réponse : Response<Family>. */
  | { type: 'families:create'; name: string }
  /** Réponse : Response<null>. */
  | { type: 'families:rename'; family_id: string; name: string }
  /** Réponse : Response<null>. */
  | { type: 'families:delete'; family_id: string }
  /** Réponse : Response<number> (cartes ajoutées). */
  | { type: 'families:add-cards'; family_id: string; card_ids: string[] }
  /** Réponse : Response<boolean>. */
  | { type: 'families:remove-card'; family_id: string; card_id: string }
  /** card_id null : image automatique. Réponse : Response<null>. */
  | { type: 'families:set-cover'; family_id: string; card_id: string | null }
  /** max_price null : sans limite. Réponse : Response<null>. */
  | { type: 'families:set-max-price'; family_id: string; max_price: number | null }
  /** Familles choisies, au format du fichier d'export. Réponse : Response<FamilyFileEntry[]>. */
  | { type: 'families:export'; family_ids: string[] }
  /** Contenu d'un fichier à importer : validation, conflits, cartes inconnues. Rien n'est écrit. Réponse : Response<ImportPreview>. */
  | { type: 'families:import-preview'; text: string }
  /**
   * Importe le fichier ; choices : écraser ou dupliquer, par position dans le fichier, pour les familles
   * dont l'id existe déjà (sans choix : dupliquer). Réponse : Response<ImportResult>.
   */
  | { type: 'families:import'; text: string; choices: Record<number, ConflictChoice> }
  /** Cartes des familles absentes de la table cards. Réponse : Response<string[]>. */
  | { type: 'families:unknown-cards' }
  /** Lignes Supabase de cartes lues par la page (import) : enregistrées dans cards. Réponse : Response<string[]> (ids enregistrés). */
  | { type: 'families:card-rows'; rows: unknown[] }
  /** Une page du catalogue du site (/api/cards), enregistrée dans cards. Réponse : Response<CatalogSearchResponse>. */
  | { type: 'cards:search-catalog'; search: CatalogQuery; family_id: string | null }
  /**
   * Une page de la liste de souhaits du site (/api/cards?sort=rarity&wishlist=1), cartes enregistrées dans cards.
   * Limite du site et session absente sont rendues dans la réponse. Réponse : Response<WishlistPageOutcome>.
   */
  | { type: 'cards:wishlist-page'; page: number }
  /** Familles (nom, cartes) et rareté connue de leurs cartes, pour l'envoi vers la liste de souhaits. Réponse : Response<WishlistFamilies>. */
  | { type: 'families:wishlist-families' }
  /**
   * Cartes de la liste de souhaits (card_ids lus à l'étape 1) qui ne sont dans aucune famille, recalculées au clic,
   * ajoutées à une famille existante ou à une nouvelle famille. Réponse : Response<WishlistIntoFamilyResult>.
   */
  | { type: 'families:load-wishlist'; card_ids: string[]; target: WishlistFamilyTarget }
  /** Une page du marché pour une requête texte (cartes manquantes des familles). Réponse : Response<MarketSearchResponse>. */
  | { type: 'families:market-search'; query: string; page: number }
  /** Réponse de /api/trades lue sur le site : cartes enregistrées dans cards. Réponse : Response<Trade[]>. */
  | { type: 'trades:seen'; response: unknown; user_id: string | null }
  /** Marque ou démarque (null) une carte chez un ami. Réponse : Response<null>. */
  | { type: 'friends:set-mark'; friend_id: string; card_id: string; mark: FriendMark | null }
  /** Prix des cartes d'échanges ; enqueue : met en file (p1) ceux à charger. Réponse : TradePricesResponse. */
  | { type: 'trades:prices'; requests: PriceRequest[]; enqueue: boolean }
  /** Prix par clé card_id + rareté (« Mes enchères ») ; enqueue : met en file (p1) ceux à charger. Réponse : TradePricesResponse. */
  | { type: 'prices:for-keys'; requests: PriceRequest[]; enqueue: boolean }
  /** Image et rareté des cartes connues pour ces titres (mini-cartes). Réponse : Response<Record<titre normalisé, CardPreviewInfo[]>>. */
  | { type: 'cards:previews'; names: string[] };

export type Response<T> = { ok: true; data: T } | { ok: false; error: string };

/** started : ce message a lancé le chargement (false si un autre tournait déjà). */
export type SaleCancelledResult = { started: boolean; status: CollectionStatus };

export type EnqueueResponse = Response<{ added: number }>;
export type MarketSeenResponse = Response<Awaited<ReturnType<typeof recordAuctions>>>;
export type PricesForCardsResponse = Response<{ results: ShownCardPrice[]; enqueued: number }>;
export type TradePricesResponse = Response<{ prices: TradePrice[]; enqueued: number }>;
export type { CardPreviewInfo, Trade, TradePrice };
export type { WorkerStatus };

/** État du chargement complet de la collection, tenu par le service worker. */
export type CollectionJob =
  | { state: 'idle' }
  | { state: 'running'; options: CollectionLoadOptions; progress: CollectionLoadProgress; startedAt: number }
  | { state: 'finished'; result: CollectionLoadResult; finishedAt: number }
  | { state: 'error'; error: string; progress: CollectionLoadProgress | null; finishedAt: number };

export type CollectionStatus = {
  job: CollectionJob;
  /** Dernier chargement réussi par rareté (ms epoch). */
  lastLoads: Partial<Record<Rarity, number>>;
};
