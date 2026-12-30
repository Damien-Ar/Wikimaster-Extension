# La nouvelle extension WikiMasters

Extension Chrome / Brave (Manifest V3) pour [wiki-masters.com](https://www.wiki-masters.com/), réécrite de zéro à partir de décembre 2026.
Elle garde une copie locale de la collection du joueur dans IndexedDB et ajoute au site des prix, une vente rapide, les doublons et les familles.

## Pile technique

| Outil | Rôle |
| --- | --- |
| [WXT](https://wxt.dev/) 0.21 | Build, manifeste, points d'entrée, rechargement à chaud (`npm run dev` ouvre Brave avec le profil `.browser-profile/`). |
| TypeScript | Tout le code. |
| Svelte 5 | Popup, fenêtres (« Plus chères », « Mes doublons », « Mes enchères », chargement de la collection) et page Familles. |
| Dexie 4 | Accès à IndexedDB (base `wikimaster`). |
| Zod 4 | Schémas des tables et validation des réponses du site. |
| Vitest + fake-indexeddb | Tests (`tests/*.test.ts`), base simulée en mémoire. |

Permissions : `alarms` et `storage`, plus l'hôte `https://www.wiki-masters.com/*`.

## Architecture

```mermaid
flowchart LR
  subgraph Page["Onglet wiki-masters.com"]
    Site["Code du site"]
    Hook["site-hook.content.ts<br/>(monde MAIN)"]
    UI["wikimasters.content<br/>(monde isolé, Svelte)"]
  end
  SW["background.ts<br/>(service worker)"]
  DB[("IndexedDB<br/>wikimaster")]
  ST[("chrome.storage<br/>état des jobs")]
  API["API du site<br/>+ Supabase"]

  Site -- "fetch / XHR" --> API
  Hook -. "observe sans modifier" .-> Site
  Hook -- "window.postMessage" --> UI
  UI -- "runtime.sendMessage" --> SW
  SW --> DB
  SW --> ST
  SW -- "GET avec cookies,<br/>1 requête à la fois" --> API
  UI -- "POST vente / mises / étiquettes<br/>depuis la page" --> API
```

Les quatre pièces :

1. **`src/entrypoints/site-hook.content.ts`**, injecté dans le monde MAIN au `document_start`. Il enveloppe `fetch` et `XMLHttpRequest` avant le code du site, lit la requête (méthode, corps) et une copie de la réponse, sans jamais les modifier ni les retarder. Il transmet ce qu'il voit par `window.postMessage`.
2. **`src/entrypoints/wikimasters.content/`**, script de contenu du monde isolé. Il relaie les messages du hook au service worker, pose la barre d'outils, les badges de prix, le bouton Wikipédia, le lien « Familles », et monte les composants Svelte.
3. **`src/entrypoints/background.ts`**, le service worker. Seul à écrire dans la base. Il répond aux messages typés de `src/lib/messages.ts` (`collection:*`, `prices:*`, `sale:*` dont `sale:cancelled`, `packs:opened`, `pulls:*`, `tags:changed`, `cards:*`, `market:seen`, `prices:for-keys`, `families:*` dont l'export / import `families:export`, `families:import-preview`, `families:import`, `families:card-rows`, `families:unknown-cards`, `trades:*`), lance le chargement de la collection et fait tourner le job des prix.
4. **`src/entrypoints/popup/`**, le popup : nombre de lignes par table (dont « Tirages »), état de la file des prix (prochaines cartes et leur priorité), réglages d'affichage. Le chargement de la collection se lance depuis la barre de /collection.

La logique est dans `src/lib/` (sans dépendance au navigateur, donc testable) : `api/` (client HTTP), `collection/`, `prices/`, `market/`, `cards/`, `families/`, `trades/`, `db/`.

### Règle de stockage

IndexedDB ne contient que des données métier (cartes, exemplaires, prix, étiquettes, familles, tirages).
L'état technique des jobs vit dans `chrome.storage.local` : `priceWorker` (pause, dernière requête), `collectionLastLoads` (dernier chargement réussi par rareté) et `displaySettings` (réglages du popup : affichage, et `pausePrices`, qui coupe le job des prix ; la file est gardée).

### Clone de la collection

La base est une copie locale de la collection, alimentée de deux façons :

- **Interception** des appels que le site fait lui-même (tableau ci-dessous). La copie suit en direct ce que le joueur fait dans l'onglet.
- **Resynchronisation** par `GET /api/my-collection?sort=added&rarity=…&page=N&stats=0`, plus récents d'abord. Ce chargement rattrape ce que l'interception ne voit pas : ventes conclues, enchères gagnées, échanges, actions faites dans un autre navigateur.

## Appels du site interceptés

| Appel du site | Effet sur la base |
| --- | --- |
| `GET /api/my-collection…` (lecture par l'extension) | Exemplaires écrits dans `copies`, cartes dans `cards`, prix mis en file. |
| `POST /api/packs/open` | Les cartes tirées rejoignent `cards`, leurs exemplaires (`user_card_id`, brillante, favori, étiquettes depuis `owned_copies`) rejoignent `copies`, leurs prix passent en file, et chaque carte tirée entre dans le journal `pulls`. Rejouer la même réponse ne crée pas de doublon et ne compte pas deux fois. |
| `POST /api/marketplace` (mise en vente dans l'interface du site) | Le `card_id` du payload est l'id de l'exemplaire : après une réponse positive, il quitte `copies` (rien d'autre n'est gardé de la vente). |
| `DELETE /api/marketplace/{id}` (annulation d'une vente, `id` = uuid de la vente) | Rien n'est lu dans le corps ni la réponse. Après une réponse 2xx, le script de contenu envoie `sale:cancelled` ; le service worker attend environ 1 s puis lance le chargement incrémental (toutes raretés, sans relecture complète), sauf si un chargement tourne déjà. La carte revenue (nouvel id, en tête de `sort=added`) est lue, en général dès la première page. Même URL en GET : inspection d'une enchère (ligne `GET /api/marketplace/{id}`), jamais confondue. |
| Supabase `POST /rest/v1/user_card_tags` | Étiquette ajoutée à `copies.tags`. |
| Supabase `DELETE /rest/v1/user_card_tags?user_card_id=eq.…&tag_id=eq.…` | Étiquette retirée de `copies.tags`. |
| Supabase `/rest/v1/tags` | Création ou modification (quand la réponse renvoie la ligne) et suppression dans `tags`. |
| `POST /api/user-cards/{id}/discard`, `POST /api/user-cards/bulk-discard` `{ card_ids }` | Exemplaires retirés de `copies`. En cas de défausse partielle, seuls ceux que le site confirme. |
| `GET /api/marketplace`, `GET /api/marketplace/{id}` | Cartes du marché enregistrées dans `cards`. L'inspection d'une enchère met son prix en file (priorité 0, rareté `snapshot_rarity`). |
| `GET /api/trades` | Cartes des échanges enregistrées dans `cards` (une fiche connue garde ce que la réponse ne donne pas). Les échanges restent en mémoire de l'onglet. Si la page a lu la réponse avant que le script de contenu écoute, le hook la renvoie ; sans aucune réponse 2,5 s après l'arrivée sur /trades, l'extension lit `/api/trades` elle-même, une fois par visite (le legacy le faisait à chaque visite). |
| Supabase `GET /rest/v1/cards?select=summary&id=eq.…` | Le site ouvre le détail d'une carte : son prix passe en tête de file (raretés de ses exemplaires, à défaut celle du catalogue). Si la carte est inconnue, sa ligne Supabase est lue et enregistrée. |

Supabase : `cyrxjeppjqsxxjayfrur.supabase.co/rest/v1/`. Les requêtes Supabase de l'extension partent de la page avec les en-têtes d'authentification du site (`apikey`, `Authorization`), repris du dernier appel du site à Supabase et gardés en mémoire seulement :

| Requête de l'extension | Usage |
| --- | --- |
| `POST` / `DELETE /rest/v1/user_card_tags` | Étiquettes posées ou retirées depuis « Mes doublons » (`tag-copy-request`). |
| `GET /rest/v1/cards?select=<colonnes>&id=eq.<id>` | Carte inspectée inconnue de l'extension (`fetch-card-request`). |
| `GET /rest/v1/cards?select=<colonnes>&id=in.(a,b,…)` | Cartes inconnues d'un fichier de familles importé : lots de 50, un à la fois, 1 à 2 s d'écart (`fetch-cards-request` → `cards-fetched`). |
| `POST /rest/v1/wishlist_items` `{"user_id", "card_id"}` | Cartes des familles ajoutées à la liste de souhaits du site, une par requête (`wishlist-add-request` → `wishlist-add-result`). |

Les ventes lancées par le bouton de l'extension partent du monde isolé et ne passent pas par le hook : elles mettent la base à jour elles-mêmes (`sale:listed`).

## Base de données

Base Dexie `wikimaster`, version 9 (`src/lib/db/db.ts`). Schémas Zod dans `src/lib/db/schemas.ts`. Dates en millisecondes (`Date.now()`). Raretés : `C`, `PC`, `R`, `SR`, `UR`, `L`.

| Table | Clé | Index | Contenu |
| --- | --- | --- | --- |
| `cards` | `card_id` | `rarity`, `category`, `name` | Toute carte vue, possédée ou non : nom (`wikipedia_title`), rareté, image, `hide_image`, `wikipedia_url`, catégorie, atk / def. |
| `copies` | `copy_id` | `card_id`, `[card_id+rarity]`, `added_at`, `*tags` | Un exemplaire possédé : rareté, brillante, favori (`starred`), date d'obtention, ids d'étiquettes. |
| `tags` | `tag_id` | `name` | Étiquettes du joueur (nom, couleur). |
| `prices` | `[card_id+rarity]` | `card_id`, `loaded_at` | `count`, `avg`, `min`, `max`, `stats_date`, `loaded_at`. |
| `price_queue` | `[card_id+rarity]` | `card_id`, `[priority+enqueued_at]` | Demandes de prix en attente (`priority`, `enqueued_at`, `attempts`). |
| `families` | `family_id` | `name`, `updated_at`, `*card_ids` | Familles : nom, `card_ids`, `cover_card_id`, dates. |
| `pulls` | `pull_id` | `rarity`, `pulled_at` | Journal des tirages, une ligne par carte tirée : `card_id`, rareté, brillante, `pulled_at`. `pull_id` est l'id de l'exemplaire tiré (`user_card_id`, le `copy_id` de `copies`). |

Comportement du site à connaître : mettre une carte en vente la retire de la collection ; si elle ne se vend pas, elle revient avec un **nouvel** id d'exemplaire (et réapparaît en tête de `sort=added`). L'extension ne garde donc pas trace des ventes : l'exemplaire vendu quitte `copies`, et la resynchronisation rattrape celui qui revient (une annulation faite dans l'onglet la déclenche d'elle-même, voir `DELETE /api/marketplace/{id}`).

Historique des versions : v1 `copies`, `prices`, `listings` · v2 `cards` (nom et image quittent `copies`) · v3 `prices` gagne `stats_date` et `loaded_at` · v4 `price_queue` · v5 `tags`, `copies.tags` passe aux ids · v6 `listings.copy_id` · v7 `families` · v8 `pulls` · v9 suppression de `listings` (elle ne servait qu'au statut « En vente » des Familles, et rien ne clôturait une vente : le statut restait `active` pour toujours ; une carte invendue revient de toute façon avec un nouvel id) · v10 `friend_cards` (clé `[friend_id+card_id]`, index `card_id` : cartes chez les amis, marque `refused` / `unavailable`, date de la dernière décision).

## Prix

Source : `GET /api/marketplace/cards/{card_id}/price-history`, historique hebdomadaire par rareté (`by_rarity[r].weekly`). Règles dans `src/lib/prices/history.ts`.

- **Semaine retenue** : la plus récente parmi les 4 semaines complètes avant la semaine courante (semaines du lundi, UTC). On en garde `count`, `avg`, `min`, `max` et `stats_date` (lundi de cette semaine).
- **Invendue** : aucune semaine valide, donc `count = 0` et le reste à `null`.
- Seule la rareté demandée est enregistrée. Une requête sert toutes les raretés en file pour la même carte.
- **À jour** si `stats_date` est la semaine complète précédente. Sinon, rechargé seulement si `loaded_at` a plus de 7 jours : les rechargements s'étalent sur la semaine au lieu de tous partir le lundi, et une invendue n'est pas redemandée en boucle.
- **Moyenne vieille** (⏳) si la semaine retenue est N-3 ou N-4 ; N-1 et N-2 sont normales. Calcul en semaines (lundis UTC) entre `stats_date` et la semaine de la date d'affichage (`isAverageOutdated`, `weeksBeforeCurrent`), indépendant de la règle de rechargement ci-dessus. Infobulle : « Moyenne vieille : la dernière semaine avec des ventes date de 3 ou 4 semaines. »
- **Une seule vente** : si la moyenne retenue repose sur une seule vente (`count === 1`), le prix est en rouge (`#fca5a5`, le rouge des erreurs) avec l'infobulle « Une seule vente cette semaine-là : prix peu fiable. » Les deux se cumulent : texte rouge suivi de ⏳ (le badge garde alors sa bordure ambre).
- **Rendu commun** : `badgeView` (`src/lib/prices/display.ts`) expose `stale` et `singleSale` en plus du texte, de l'infobulle et du `variant` (`stale` si vieille). Chaque affichage pose `data-single-sale` (`applySingleSale` pour le DOM) et le CSS de `style.css` met le prix en rouge. Hors badge (« Plus chères », « Mes doublons »), `priceFlags` et `priceDetail` donnent les mêmes indicateurs et la même infobulle. Couverts : badges de `/collection` et `/marketplace`, bloc « Prix moyen » d'une enchère, cartes manquantes et marché des Familles, panneau « Valeurs » des échanges, « Plus chères », « Mes doublons ». Les totaux (famille, échange, valeur des doublons) n'ont pas d'indicateur.
- Clé : `card_id` + rareté. Pour une famille, la rareté de la carte (`cards.rarity`).

### File des prix et priorités

Toute demande de prix passe par la table `price_queue` (`src/lib/prices/queue.ts`). Plus petit = plus urgent ; à priorité égale, la plus ancienne passe d'abord. Un prix à jour n'est pas mis en file ; une demande déjà en file garde sa place et prend la priorité la plus urgente.

| Priorité | Constante | Usage |
| --- | --- | --- |
| p0 | `PRIORITY.inspected` | Carte inspectée dans la collection, enchère inspectée sur le marché. |
| p1 | `PRIORITY.visible` | Badges affichés à l'écran (seulement les cartes proches de l'écran), page d'une famille, panneau « Valeurs » d'un échange. |
| p5 | `FAMILY_PRICE_PRIORITY.list` | Liste des familles. |
| p10 | `PRIORITY.collection` | Balayage de la collection, cartes lues au chargement, paquets ouverts, « Plus chères ». |

Le popup affiche les prochaines demandes avec leur priorité.

### Job des prix et rythme des requêtes

Un seul job du service worker (`src/lib/prices/worker.ts`) vide la file :

- une requête à la fois, **3 à 5 s** d'écart (aléatoire) entre deux ;
- sur **429** ou **403 `{ code: 'automation_limit' }`** : pause de `Retry-After`, au moins **2 min** ;
- session absente (**401**) : pause de **5 min** ;
- autre erreur : la demande repart en fin de file pour sa priorité, abandonnée après 3 échecs ;
- la pause et l'heure de la dernière requête sont dans `chrome.storage.local` ; une alarme relance le job après le sommeil du service worker.

Autres rythmes :

| Requêtes | Rythme |
| --- | --- |
| Pages de collection (`/api/my-collection`) | 1 à la fois, 1 à 2 s d'écart ; limite du site : `Retry-After` ou 2 min, même page relue, 5 attentes au plus ; erreur 5xx : 3 essais ; s'arrête à la dernière page annoncée par le site, ou sur une page courte ou vide. |
| Cartes d'un import de familles (Supabase `cards?id=in.(…)`) | Lots de 50, 1 à la fois, 1 à 2 s d'écart ; arrêt à la première erreur. |
| Recherche marché des familles (`/api/marketplace?q=…`) | 3 pages au plus par mot, 1 à 2 s d'écart, arrêt sur limite du site. |
| Catalogue (`/api/cards`) | Une page par clic ou changement de filtre, jamais à la frappe. |
| Liste de souhaits des familles (`/api/cards?sort=rarity&wishlist=1`) | À l'ouverture de la fenêtre, sur « Recharger la liste de souhaits » et au début de « Rechercher toutes les manquantes » : toutes les pages tant que `searchHasMore`, 1 à la fois, 1 à 2 s d'écart ; limite du site : `Retry-After` ou au moins 2 min, même page relue, 5 pauses de suite au plus ; arrêt sur session absente (401), sur page vide malgré `searchHasMore`, ou à la fermeture de la fenêtre. |
| Ajouts à la liste de souhaits (Supabase `POST wishlist_items`) | Sur « Synchroniser » seulement : 1 carte par requête, 1 à la fois, 0,5 à 1 s d'écart ; 429 : `Retry-After` ou 1 min, même carte, 3 pauses de suite au plus ; arrêt sur 401 / 403, session pas vue, id du joueur introuvable, page muette (30 s), ou à la fermeture de la fenêtre. |
| « Mes enchères » (`/api/marketplace?…&mine=1`) | Seulement fenêtre ouverte : relecture 10 s après la précédente (onglet visible) ou 30 s (onglet caché), relecture immédiate au retour sur l'onglet si le délai est passé ; limite du site : `Retry-After`, au moins 2 min, puis une relecture ; arrêt sur session absente (401 / 403) ou quand ni mise ni vente n'est active (bouton « Actualiser »). Mises et ventes viennent de la même réponse : aucune requête en plus pour les ventes. Solde `/api/wikibidous` : à l'ouverture et après chaque mise. Mise : un clic = une requête, puis relecture. |

## Fonctionnalités

### Barre de la collection et chargement

Sur `/collection`, sous l'en-tête, la barre d'action reprise du legacy (boutons « Charger la collection », « Plus chères », « Voir les doublons (N) », « Mes enchères »).

« Charger la collection » ouvre la fenêtre du legacy : choix des raretés (préréglages Rares / Courantes / Toutes) et option « Relire toute la collection ». Le service worker lit `sort=added` avec un `rarity=` par rareté choisie (aucun si toutes). Sans relecture complète, il s'arrête sur la première page complète dont tous les exemplaires sont déjà en base : rien de nouveau, une page lue ; des nouveautés sur N pages, N + 1 pages lues. Une page où des cartes connues se mêlent à des nouvelles (carte revenue d'une vente annulée, tirage déjà enregistré par l'interception des packs) ne l'arrête pas. Ni le total du site ni l'ordre des dates ne sont contrôlés : avant, l'arrêt exigeait « connus + nouveaux = total » et un ordre `added_at` décroissant, ce qui échouait dès qu'un exemplaire vendu ou échangé restait en base ou qu'une carte revenait avec une date décalée, et toute la collection était relue. Seule une lecture qui atteint la dernière page (relecture complète, ou collection courte) retire les exemplaires disparus (vendus, échangés) ; le résumé indique « Arrêt aux cartes déjà connues » en cas d'arrêt anticipé. Les prix des cartes lues passent en file au fil des pages. Un chargement en cours reste suivi après un rechargement de la page.

**Rattrapage après une vente annulée.** Le message `sale:cancelled` (vente annulée sur le site, depuis n'importe quelle page) lance ce même chargement incrémental pour toutes les raretés, après environ 1 s (le site peut mettre un instant à remettre la carte). La décision est prise dans le service worker, qui tient le seul état de chargement du navigateur : rien n'est lancé si un chargement tourne déjà, et plusieurs annulations rapprochées partagent la même attente, donc un seul chargement. Sa réponse renvoie l'état du chargement : la barre (bouton « Charger la collection » qui affiche la progression, puis le résumé) et la fin de chargement (badges, doublons, Familles) le suivent comme un chargement lancé à la main. Rien n'est gardé en base.

Code : `src/lib/collection/loadAll.ts`, `src/lib/collection/catchUp.ts`, `CollectionModal.svelte`, `collectionJob.svelte.ts`.

### Badges de prix

Sous le titre de chaque carte de `/collection` : moyenne de la semaine retenue (min, max et nombre de ventes en infobulle), « Invendue », ⏳ si la moyenne est vieille (semaine N-3 ou N-4), en rouge si elle repose sur une seule vente. Les prix manquants passent en file en p1 et le badge se met à jour à leur arrivée.

Code : `src/lib/prices/lookup.ts`, `src/lib/prices/display.ts`.

### Plus chères et mise en vente

Fenêtre « Cartes les plus chères » du legacy : cartes possédées triées par prix moyen (moyenne seule, détail min, max, ventes et semaine en infobulle ; ⏳ et rouge comme les badges, sans effet sur le tri), filtres favoris, étiquettes et « Sans étiquette » (choisis avant le chargement : la fenêtre s'ouvre sans rien lire, le bouton « Charger » envoie les filtres au service worker, `sale:data` avec `filter`, qui ne lit que les cartes voulues, garde la liste triée dans le service worker et renvoie le résumé et la première page de 50 cartes ; `sale:page` donne la suite quand on fait défiler, `sale:close` libère la liste, oubliée aussi après 15 min ou au redémarrage du service worker ; `sale:tags` liste les étiquettes portées par un index), prix et durée communs (1 h par défaut), bouton « Mettre en vente » par carte.

La vente part de la page (`POST /api/marketplace` `{ card_id, base_amount, duration_minutes }`) :

1. exemplaire non favori d'abord, confirmation si seul un favori est disponible ;
2. si l'id est périmé, nouvel essai avec un autre exemplaire (recherche `GET /api/my-collection?sort=rarity&q=…`, ventes en cours via `GET /api/marketplace/mine`) ;
3. l'exemplaire vendu (et les exemplaires qui se sont révélés périmés) quitte `copies` ; rien d'autre n'est enregistré.

Code : `SaleModal.svelte`, `selling.ts`, `src/lib/market/listing.ts`, `src/lib/market/sale.ts`.

### Doublons

« Voir les doublons (N) » ouvre « Mes doublons » : cartes (même `card_id`) possédées en plusieurs exemplaires, brillantes comprises, triées par nombre d'exemplaires puis valeur des exemplaires en trop. « + » et « Liste partielle » tant que toutes les raretés n'ont pas été lues par un chargement complet. Depuis la fenêtre : mettre en vente un exemplaire (ordinaire, puis brillant, favori en dernier avec confirmation), poser ou retirer une étiquette sur tous les exemplaires de la carte.

Code : `src/lib/collection/duplicates.ts`, `DuplicatesModal.svelte`, `tagging.ts`.

### Mes enchères

N° 28 du legacy (`features/my-bids.js`, page dédiée `/marketplace?wm=bids`), simplifié : bouton « Mes enchères » de la barre de /collection qui ouvre une fenêtre (même mécanisme et même style que « Mes doublons »). Ni alerte sonore, ni page dédiée, ni lien dans le menu, ni réglage.

Deux colonnes côte à côte, chacune avec son titre, son nombre et son propre défilement : « Mes mises » à gauche, « Mes ventes en cours » à droite (une seule colonne, empilée, sous 760 px de large). En-tête commun : solde, « Actualiser », état.

- **Liste** : `GET /api/marketplace?page=1&limit=1&mine=1` (URL du legacy), tableau `bidding` de la réponse pour les mises, `selling` pour les ventes (`won`, `maxConcurrentAuctions` non utilisés). Parsing Zod tolérant (`extractBids`) : entrée sans `id` ignorée seule ; statut absent ou `active` seulement, comme le legacy. Champs lus : `id`, `status`, `card_id`, `snapshot_rarity`, `current_bid`, `effective_bid`, `listing_base_amount`, `base_amount`, `current_bidder_id`, `end_at`, `card { id, wikipedia_title, rarity, image_url, hide_image }`. Tri : actives d'abord, fin la plus proche en premier, terminées en bas.
- **Ligne** : image (sauf `hide_image`), titre (lien vers l'enchère), rareté de l'exemplaire vendu, statut, badge de prix moyen (`badgeView`, ⏳ et rouge une seule vente), prix actuel (`effective_bid`, puis `current_bid`, `listing_base_amount`, `base_amount`), compte à rebours mis à jour chaque seconde (rouge sous 1 min).
- **Statut** : « En tête » si `current_bidder_id` vaut l'id du joueur, « Dépassée » sinon. L'id vient du cookie de session Supabase (`parseUserIdFromCookies`, `src/lib/api/user.ts`) (`sb-<projet>-auth-token`, morceaux `.0`, `.1`… recollés, préfixe `base64-` décodé) : seul `user.id` est lu, aucun jeton n'est gardé ni transmis. Sans cookie lisible, pas de statut (et le bouton n'est pas bloqué par « déjà en tête »).
- **Mes ventes en cours** : tableau `selling` de la même réponse (`extractSales`). **Forme supposée, à confirmer** : jamais observée, elle est prise identique à `bidding` (le legacy, `features/activity.js`, lit les deux avec la même fonction). Même tolérance qu'`extractBids` (entrée sans `id` ignorée seule, champ absent ou mal typé → null), statut absent ou `active` seulement, tri par fin la plus proche. Champs lus : ceux des mises (sans `current_bidder_id` ni `owned`), plus `bid_count` (à défaut `bids_count`, entier) et `current_bidder { username, display_name }` (pseudo du meneur, comme le legacy) s'ils existent. Pour confirmer la forme, la console de la page affiche une fois par chargement de page les **noms** des clés de la première vente reçue (`[WikiMasters] clés de « selling »…`, aucune valeur).
- **Ligne de vente** : image, titre (lien vers l'enchère), pastille de rareté, badge de prix moyen (même mécanisme que les mises), « N mises » si le champ existe, « en tête : <pseudo> » si le champ existe et qu'il y a une mise, prix actuel (ou prix de départ avec « aucune mise » si `current_bid` est absent), compte à rebours. Aucun bouton (pas d'annulation). Colonne vide : « Aucune vente en cours ».
- **Possession** : « Possédée » quand le champ `owned` de l'entrée vaut `true` (absent du legacy), comme simple rappel ; rien sinon. La rareté s'affiche en pastille à la couleur du site (`--color-rarity-*`).
- **Mise en un clic**, sans confirmation : `POST /api/marketplace/{id}/bid` `{ amount }` depuis la page (cookies du site). Montant : prix actuel + 10 % arrondi au supérieur, ou le prix de départ si personne n'a misé (`nextBidAmount`) ; si le site refuse en citant un minimum (« minimum 1 100 wikibidous »), ce minimum est retenu pour la ligne tant que le prix ne bouge pas. Réponse positive : la ligne passe à `current_bid` de la réponse (à défaut le montant misé), joueur en tête, solde pris dans `bidder_balance` ; puis relecture du solde et de la liste. Bouton désactivé si l'enchère est terminée, si le joueur est en tête, pendant la mise, ou si le solde connu est inférieur au montant. Erreurs affichées sous la ligne (refus du site, réseau, limite du site).
- **Solde** : `GET /api/wikibidous` → `{ balance }`, à l'ouverture et après chaque mise.
- **Prix** : les cartes de la réponse sont enregistrées dans `cards` (`market:seen`, la réponse présentée comme `{ auctions: [...bidding, ...selling] }`) ; les prix des mises et des ventes (clé `card_id` + `snapshot_rarity`) sont demandés par `prices:for-keys` (même traitement que `trades:prices`) et mis en file en p1 la première fois qu'une clé apparaît ; relus toutes les 5 s tant que l'un est en attente.
- **Rythme** (`nextRefreshDelay`) : voir « Autres rythmes ». Tout s'arrête à la fermeture (minuteries, écouteur `visibilitychange`) et à l'invalidation du script de contenu (`closeModal`).
- Rien en base pour les enchères : état en mémoire de la fenêtre.

Code : `src/lib/market/myBids.ts`, `MyBidsModal.svelte`, `myBids.svelte.ts`, `my-bids.css`.

### Prix sur le marché

Sur `/marketplace`, les cartes reçoivent le même badge, lu seulement dans la base (aucun chargement à l'affichage). L'inspection d'une enchère met son prix en file en p0 et affiche le bloc « Prix moyen » sous le titre. Si la page a été rendue côté serveur sans appel à `/api/marketplace/{id}`, l'extension lit l'enchère elle-même, une fois.

Code : `src/lib/market/auctions.ts`.

### Bouton Wikipédia

Sur toutes les pages, chaque carte reçoit en haut à droite le bouton « W » du legacy, qui ouvre l'article dans un nouvel onglet sans ouvrir la carte. Lien tiré de `cards.wikipedia_url` quand la carte est connue, sinon construit depuis le titre.

Code : `src/lib/cards/wikipedia.ts`.

### Masquer ATK / DEF et mode compact

Réglages de la section « Affichage » du popup, dans `chrome.storage.local` (`displaySettings`, désactivés par défaut). Le script de contenu les lit au démarrage et suit `storage.onChanged`, donc un changement s'applique dans tous les onglets sans recharger.

- **Masquer ATK / DEF** : classe `wm-hide-card-stats` sur `<html>`, sur toutes les pages. Le CSS du legacy cache les blocs qui contiennent les icônes épées et bouclier (`svg.lucide-swords`, `svg.lucide-shield`), sur les cartes et dans la fiche.
- **Mode compact** : classe `wm-compact-mode` sur /collection et /global-collection (pas sur la page Familles), cartes à `zoom: 0.76`. Réglage du popup seulement : pas de bouton « Compact » sur le site, contrairement au legacy (retiré à la demande de Damien).

Code : `src/lib/settings.ts`, `displaySettings.ts`, `style.css`.

### Familles

Lien « Familles » dans le menu du site, après « Collection ». Il ouvre sans rechargement la page `/collection?wm=familles`, rendue par l'extension dans le `<main>` du site.

- **Liste** : image, progression, coût pour compléter ; création d'une famille.
- **Détail** (`&famille=<id>`) : filtres Toutes / Possédées / Manquantes. En mode édition : ajout et retrait de cartes, choix de l'image, renommage, suppression.
- **Modèle** : une famille référence des cartes par `card_id`, quelle que soit la rareté de l'exemplaire possédé. La possession se calcule dans la base (`copies`), sans appel au site : une carte est possédée (au moins un exemplaire) ou manquante. Une carte mise en vente a quitté la collection, elle est donc manquante. Pas d'import des familles du legacy.
- **Prix maximum** : `families.max_price` (facultatif, sans changement de version de la base ; exporté dans le fichier). Le marché n’est pas interrogé autrement : `isTooExpensive` (`src/lib/families/market.ts`) replie à l’affichage les annonces strictement au-dessus, sauf celles du joueur ou sans prix.
- **Ajout de cartes** : recherche dans le catalogue du site `GET /api/cards?page=…&q=…&rarity=…&sort=name[&wishlist=1]`, filtres liste de souhaits et raretés comme sur le site, page suivante via `searchHasMore`. Les cartes lues sont enregistrées dans `cards`.
- **Prix** : badge de prix moyen sur les cartes manquantes ; en-tête avec la valeur totale (somme des moyennes, une fois par carte) et le coût pour compléter (somme des moyennes des manquantes). Une carte invendue ou sans prix n'entre dans aucune somme et est signalée. Détail en p1, liste en p5 ; la page se relit toutes les 5 s tant que des prix sont en attente.
- **Export / import** : bouton « Exporter / importer » de la liste (« Importer un fichier » sur la liste vide). Voir ci-dessous.
- **Étiquette** : sur la page d'une famille, un lien optionnel avec une étiquette du site, choisi ou retiré en mode édition seulement (`families.tag_id`, une seule famille par étiquette). La famille fait foi : « Synchroniser l'étiquette » (toujours disponible quand un tag est lié) montre un aperçu puis la pose sur tous les exemplaires de ses cartes et la retire des autres (une requête à la fois, mêmes écarts et pauses que la liste de souhaits). En mode édition, « Importer depuis l'étiquette » ajoute les cartes étiquetées, sans en retirer. Les écarts se calculent dans la base. Retirer le lien ou supprimer la famille laisse les étiquettes sur les cartes ; une étiquette supprimée sur le site retire le lien. L'export garde le lien (`tag`) ; l'import l'ignore si l'étiquette est inconnue ou déjà liée.
- **Liste de souhaits** : bouton « Liste de souhaits » de la liste des familles. Voir « Synchronisation avec la liste de souhaits » ci-dessous.
- **Marché des manquantes** : panneau du legacy. « Rechercher toutes les manquantes » choisit quelques mots partagés par les titres (au moins deux cartes par mot, sinon le titre principal) et lit `GET /api/marketplace?page=…&limit=50&sort=recent&q=…`. Une enchère n'est rattachée qu'à la carte de même `card_id`. Chaque carte a aussi sa propre recherche. Les annonces restent en mémoire de l'onglet.

#### Export et import en JSON

Fenêtre `FamilyTransferModal.svelte`. **Export** : une case par famille (toutes cochées, « Tout cocher / Tout décocher »), « Télécharger » crée le fichier dans la page (Blob + lien `download`, pas de permission `downloads`) : `wikimasters-familles-AAAA-MM-JJ.json`, JSON indenté, familles triées par nom.

Format : un tableau, une entrée par famille.

```json
[
  {
    "id": "<family_id>",
    "name": "Monuments de Paris",
    "cards": ["<card_id>", "<card_id>"],
    "picture": "<card_id>",
    "updated_at": "2026-12-08T10:00:00.000Z"
  }
]
```

`cards` = `card_ids`, `picture` = `cover_card_id` (`null` pour l'image automatique), `updated_at` en ISO 8601. Les exemplaires du joueur ne sont pas exportés.

**Lecture** (`parseFamilyFile`, schéma Zod) : seul `cards` est obligatoire (tableau de chaînes non vides, doublons retirés). Sans `name` (ou nom vide) : « Famille importée N » (N = position dans le fichier) ; nom ramené à 80 caractères. `picture` absente ou hors de `cards` : image automatique. `updated_at` absente ou illisible : ignorée (un nombre en ms est aussi accepté). Un `id` répété dans le fichier ne sert qu'à sa première entrée, les suivantes sont de nouvelles familles. Les champs inconnus sont ignorés. Fichier refusé en entier, avec un message (numéro de l'entrée fautive), s'il n'est pas du JSON, pas un tableau, vide, ou si une entrée n'a pas de `cards` valide ; 5 Mo au plus.

**Import** : le service worker relit le fichier (`families:import-preview`) et signale les conflits (même `id` qu'une famille existante) ; la fenêtre montre pour chacun nom, nombre de cartes et date de modification des deux versions (« plus récente »), avec **Écraser** ou **Dupliquer** par famille et « Tout écraser / Tout dupliquer » ; **Dupliquer** est coché par défaut (rien n'est perdu sans choix explicite). Puis `families:import`, dans une transaction :

- **Écraser** : la famille garde son id et sa date de création, et prend nom, cartes, image et `updated_at` du fichier.
- **Dupliquer** : nouvelle famille, nouvel id ; « (importée) » s'ajoute au nom s'il est identique à celui de la famille existante.
- **Pas de conflit** : création avec l'id du fichier (il est libre) ou un nouvel id.
- Toute famille créée : `created_at` = maintenant ; `updated_at` = celui du fichier s'il est valide, sinon maintenant.

Résumé : familles créées, écrasées, dupliquées ; cartes chargées, introuvables (ids listés), non chargées. La liste se relit.

**Cartes inconnues** : les `card_ids` absents de `cards` sont lus sur Supabase par la page (monde MAIN, en-têtes `apikey` / `Authorization` du site), `GET /rest/v1/cards?select=<colonnes de cardRowUrl>&id=in.(a,b,…)`, par lots de 50, un lot à la fois, 1 à 2 s d'écart. Les lignes passent par `families:card-rows` et sont enregistrées dans `cards` avec le parsing de `supabaseCard.ts` (pas de mise en file des prix : la page famille s'en charge à l'affichage). Une carte absente de la réponse est « introuvable » : elle reste dans la famille mais n'est pas affichée (seules les cartes connues de `cards` le sont). À la première erreur, les lots restants ne sont pas demandés.

Sans session Supabase vue par le hook (`supabaseHeaders` encore vide : aucun appel du site à Supabase depuis le chargement de l'onglet), l'import se fait quand même et le résumé compte les cartes non chargées, avec le conseil d'ouvrir le détail d'une carte dans Collection (le site lit alors `cards?select=summary` sur Supabase, ce qui donne la session), de revenir sur Familles sans recharger, puis d'utiliser « Les lire sur le site » : la fenêtre « Exporter / importer » signale en permanence les cartes des familles inconnues de l'extension (`families:unknown-cards`) et propose de les lire.

#### Synchronisation avec la liste de souhaits (étape 1 : lecture)

But : synchroniser les cartes des familles avec la liste de souhaits du site. L'étape 1 lit la liste, l'étape 2 (ci-dessous) y ajoute les cartes des familles choisies, l'étape 3 charge dans une famille les cartes de la liste qui ne sont dans aucune famille. Pas de retrait pour l'instant.

Bouton « Liste de souhaits » de la liste des familles (à côté de « Exporter / importer » et « Créer une famille ») : il ouvre la fenêtre « Synchroniser avec la liste de souhaits » (`WishlistSyncModal.svelte`, style des fenêtres de familles), qui lit toute la liste dès son ouverture.

- **Appel** : `GET /api/cards?page=N&sort=rarity&wishlist=1` (N = 0, 1, 2…), page suivante tant que `searchHasMore` est vrai. Garde-fou : arrêt (avec un avertissement en console et une note dans la fenêtre) si `searchHasMore` reste vrai sur une page vide.
- **Parsing** (`parseWishlistPage`, `src/lib/cards/catalog.ts`, tolérant) : cartes comme la recherche du catalogue (`parseCatalogPage`), plus `total`, `rarityCounts` (raretés inconnues ignorées), `ownedCardIds` et `wishlistCardIds`. `friendOwners` (`{ card_id: [{ id, username, rarities }] }`) remplace les propriétaires des cartes de la page dans `friend_cards` (`src/lib/friends/friends.ts`) ; absent, rien n’est touché. Le reste (`summary`, `q_score`, `pageviews`, `friendPendingOfferKeys`…) est ignoré.
- **Enregistrement** : chaque carte lue va dans `cards` (nom = `wikipedia_title`, rareté, image, `hide_image`, `wikipedia_url`, catégorie, ATK, DEF), en écrasant la fiche connue, comme la recherche du catalogue. Rien d'autre en base.
- **Résultat** (`loadWishlist`, `src/lib/families/wishlist.ts`), en mémoire de la fenêtre pour les étapes suivantes : ids de la liste (union des cartes lues et de `wishlistCardIds` ; un écart entre les deux est signalé en console), cartes lues, `total`, `rarityCounts`, `ownedCardIds` (union des pages).
- **Où tourne la boucle** : dans la fenêtre (script de contenu), comme la recherche du catalogue de l'ajout de cartes. Chaque page est un message `cards:wishlist-page` au service worker, qui lit le site avec ses cookies et enregistre les cartes (`readWishlistPage`) ; la limite du site et l'absence de session reviennent dans la réponse (`WishlistPageOutcome`) et non comme erreur, pour que la fenêtre connaisse le `Retry-After`. Les pauses (1 à 2 s, 2 min sur limite) se font donc dans l'onglet : le service worker, qui peut s'endormir après 30 s d'inactivité, ne tient aucune minuterie, et fermer la fenêtre arrête tout (`AbortController`, pause en cours interrompue, page suivante non demandée).
- **Fenêtre** : pendant la lecture, « Page N… X cartes lues sur total », les pauses du site (« reprise vers HH:MM:SS »), les erreurs (dont « Non connecté à WikiMasters : ouvre le site et connecte-toi. » sur 401). Une fois la lecture finie, seulement un résumé : nombre de cartes de la liste et répartition par rareté (pastilles `RarityPill`, ordre du site). Pas de liste des cartes. Bouton « Recharger la liste de souhaits » (relit tout), « Fermer » ou Échap.

#### Synchronisation avec la liste de souhaits (étape 2 : envoi)

La même fenêtre envoie des familles vers la liste de souhaits du site.

- **Familles** : `families:wishlist-families` (service worker, `wishlistFamilies`) rend toutes les familles (nom, `card_ids`, par nom), la rareté connue (`cards`) de leurs cartes et celles qui sont possédées (`owned` : au moins un exemplaire dans `copies`, même règle que le statut des familles, `ownedCardIds` de `families.ts`). Une case par famille (nom, nombre de cartes), aucune cochée au départ, « Tout cocher » / « Tout décocher ». Dessous, la case « Inclure les cartes déjà possédées », décochée par défaut. (Le `ownedCardIds` de la réponse de la liste ne couvre que les cartes déjà dans la liste : il ne sert pas ici.)
- **Cartes à ajouter** (`cardsToAdd`) : union des cartes des familles cochées, sans doublon, moins les ids de la liste lus à l'étape 1, et moins les cartes possédées tant que « Inclure les cartes déjà possédées » est décochée (cochée : elles sont envoyées aussi). Le nombre affiché suit les cases. Une carte absente de `cards` (nom inconnu) est quand même envoyée par son `card_id`. La fenêtre affiche « N cartes à ajouter à la liste de souhaits » ; « Synchroniser (N) » est désactivé pendant la lecture de la liste, pendant un envoi, ou s'il n'y a rien à ajouter.
- **Requête** : `POST https://cyrxjeppjqsxxjayfrur.supabase.co/rest/v1/wishlist_items`, corps `{"user_id": "<id du joueur>", "card_id": "<card_id>"}`, en-têtes `apikey` et `Authorization` du site, `accept: application/json`, `prefer: return=minimal`, `content-type: application/json` (`wishlistAddRequestInit`, comme l'ajout d'étiquette). Elle part de la page (`site-hook.content.ts`, monde MAIN) sur demande du script de contenu : `wishlist-add-request` (`request_id`, `user_id`, `card_id`) → `wishlist-add-result` (`status` HTTP ou null, `retry_after`, `error`). Le script de contenu attend 30 s au plus (`wishlistAdd.ts`).
- **Id du joueur** : cookie de session Supabase lu par le script de contenu (`parseUserIdFromCookies`, `src/lib/api/user.ts`, partagé avec « Mes enchères » : seul `user.id` est lu). À défaut, `user_id` part à null et la page prend le champ `sub` du jeton de l'en-tête `Authorization` capturé (`userIdFromAuthorization` : partie centrale décodée en base64url, uuid seulement ; le jeton n'est ni journalisé ni transmis). Sans id : `no-user`, rien n'est envoyé, message dans la fenêtre.
- **Boucle** (`sendToWishlist`, dans la fenêtre) : une carte à la fois, 0,5 à 1 s d'écart. Classement (`classifyWishlistAdd`) : 2xx ajoutée ; **409** (contrainte d'unicité) déjà dans la liste, on continue ; **429** pause `Retry-After` (secondes ou date ; 1 min à défaut, l'en-tête n'étant lisible que si Supabase l'expose) puis même carte, 3 pauses de suite au plus ; **401 / 403** arrêt (« Session du site refusée… recharge la page ») ; session Supabase pas encore vue (`no-session`, même conseil que l'import des familles : ouvrir le détail d'une carte dans Collection, revenir sur Familles sans recharger) ; page muette : arrêt ; autre statut ou erreur réseau : en échec, on continue. Fermer la fenêtre (Échap, clic à côté, « Fermer ») arrête l'envoi : aucune requête après la fermeture, pause en cours interrompue.
- **Fenêtre pendant l'envoi** : « 12 / 40 ajoutées (1 déjà présente, 2 en échec)… », les pauses (« reprise vers HH:MM:SS »). Cases, « Recharger la liste de souhaits » et « Synchroniser » désactivés.
- **Après** (`withAddedCards`) : les cartes ajoutées et les déjà présentes rejoignent la liste en mémoire ; le total et les pastilles par rareté comptent les ajoutées (rareté connue de `cards`) ; le nombre « à ajouter » se met à jour. Pas de relecture complète (« Recharger la liste de souhaits » existe). Résumé : N ajoutées, N déjà présentes, N en échec (ids en échec en console), et, si l'envoi s'est arrêté, la raison et le nombre de cartes non envoyées. Rien n'est écrit en base.

#### Synchronisation avec la liste de souhaits (étape 3 : liste → famille)

Colonne de droite « Liste de souhaits → famille » de la même fenêtre ; la colonne de gauche « Familles → liste de souhaits » porte l'envoi de l'étape 2 et son bouton « Synchroniser » (une seule colonne sous 720 px de large).

- **Cartes chargées** (`cardsOutsideFamilies`) : cartes de la liste qui ne sont dans **aucune** famille, dans l'ordre de la liste, sans doublon. Pas de tri sur la possession (la case « Inclure les cartes déjà possédées » ne concerne que l'étape 2). Seules les cartes lues à l'étape 1 (donc enregistrées dans `cards`) sont proposées ; les ids de `wishlistCardIds` jamais lus ne le sont pas. Avant le clic : « N cartes de la liste ne sont dans aucune famille » ; bouton « Charger dans la famille (N) » désactivé tant que la lecture n'est pas finie, pendant un envoi de l'étape 2, ou si N vaut 0.
- **Destination** (boutons radio) : « Nouvelle famille » (par défaut, champ nom prérempli « Liste de souhaits », `WISHLIST_FAMILY_DEFAULT_NAME`) ou « Famille existante » (liste déroulante, nom et nombre de cartes ; désactivée sans famille).
- **Écriture** : message `families:load-wishlist` (`card_ids` = cartes lues de la liste, `target` = `{ family_id }` ou `{ name }`), `loadWishlistIntoFamily` dans le service worker, en une transaction : la liste des cartes hors familles est **recalculée au clic** à partir de la base (pas d'état périmé de la fenêtre) ; famille existante : `addCardsToFamily` (sans doublon, nom et image intacts, `updated_at` mis à jour ; rien n'est touché s'il n'y a rien à ajouter) ; nouvelle famille : `createFamily` (nom nettoyé par `cleanFamilyName`, erreur s'il est vide) puis `addCardsToFamily`, et aucune famille n'est créée s'il n'y a rien à charger. Seules les cartes connues de `cards` sont ajoutées (règle d'`addCardsToFamily`). Famille disparue : « Cette famille n'existe plus. ». Aucune requête au site.
- **Après** : « N cartes ajoutées à la famille X » (« (créée) » pour une nouvelle), la liste des familles de la page se relit (`onChanged`, comme « Exporter / importer »), la fenêtre relit les familles (`families:wishlist-families`) et le nombre de cartes hors famille repasse à 0.

Code : `src/lib/families/families.ts`, `src/lib/families/market.ts`, `src/lib/families/transfer.ts`, `src/lib/families/wishlist.ts`, `src/lib/cards/catalog.ts`, `src/lib/api/user.ts`, `FamiliesPage.svelte`, `FamilyCard.svelte`, `AddCardsModal.svelte`, `MarketPanel.svelte`, `FamilyTransferModal.svelte`, `WishlistSyncModal.svelte`, `wishlistAdd.ts`, `familyTransfer.ts`, `familiesRoute.ts`.

### Statistiques de tirage

Sur `/pulls`, le panneau « Vos statistiques » du legacy : total « N cartes », une ligne par rareté (C, PC, R, SR, UR, L) avec barre de proportion, pourcentage (0 à 1 décimale) et nombre, bouton « Réinitialiser les statistiques » (avec confirmation). Sans tirage : « Aucune carte comptée pour le moment. Ouvrez un paquet pour commencer. »

- **Source** : le journal `pulls`, alimenté par l'interception de `POST /api/packs/open` (une ligne par carte tirée, clé `user_card_id`). La répartition est recomptée sur l'index `rarity` (`pulls:stats`) ; la réinitialisation vide la table (`pulls:reset`), sans toucher à la collection. Le compteur `wm_pull_stats_v1` du legacy n'est pas importé.
- **Tirage sans id d'exemplaire** (jamais observé) : clé `pack:<packs_last_regen_at>:<packs_remaining>:<position>`, la même si la réponse est rejouée ; sans ces deux champs, le tirage n'est pas compté.
- **Placement** : le legacy insérait le panneau après son bloc `#wm-pulls-info`, lui-même placé après le sous-titre (`<p>`) de l'en-tête « Ouvrir un paquet ». Ce bloc n'existe pas ici : le panneau se place directement après ce sous-titre (à défaut, à la fin de l'en-tête). Il se met à jour après chaque paquet ouvert (réponse du service worker à `packs:opened`) et disparaît quand on quitte /pulls.

Code : `src/lib/collection/pullStats.ts`, `PullStatsPanel.svelte`, `pullStats.svelte.ts`.

### Échanges

Sur `/trades`, la valeur des échanges et les mini-cartes de `features/trades.js` du legacy, avec son CSS (`.wm-trade-*`).

- **Source** : `GET /api/trades` lu par la page. Forme déduite du legacy (`mapTrade` de `bridge/core.js`), pas encore observée ici : `{ trades: [{ id, status, initiator_id, recipient_id, initiator_wikibidous, recipient_wikibidous, initiator: { username }, recipient: { username }, items: [{ card_id, offered_by, snapshot_rarity, card: { id, wikipedia_title, rarity, image_url, … } }] }] }`. Une carte appartient au côté dont l'id vaut `offered_by`. Un échange ou une carte inattendus sont ignorés un à un.
- **Repérage** : un échange affiché est un `.card-frame` qui contient le bouton « Voir le détail de l'échange ». Il est associé à un échange de la réponse par le score du legacy (titres des cartes dans les attributs `title`, noms des joueurs dans le texte).
- **Refus** : la réponse réelle donne `status: "declined"` et `updated_at`. Si `initiator_id` est le joueur (id du cookie de session, envoyé avec `trades:seen`), les cartes du côté `recipient` sont marquées « a refusé » dans `friend_cards`. On suppose que les ids d’amis de `friendOwners` sont ceux des échanges (pas encore vérifié).
- **Valeurs** (n° 15) : bouton « Valeurs » / « Masquer les valeurs » en bas de chaque échange, comme le legacy. Il ouvre un panneau à deux colonnes, une par joueur (nom et nombre de cartes) : prix moyen de chaque carte (clé `card_id` + `snapshot_rarity`, même rendu que les badges : moyenne, « Invendue », ⏳, rouge si une seule vente, chargement), WikiBidous ajoutés, total. Le total est la somme des moyennes connues plus les WikiBidous ; une carte invendue ou sans prix n'y entre pas : « Total connu » et la note « N cartes sans prix moyen, non comptées » (comme les familles). Les prix passent en file en p1 à l'ouverture, et le panneau se relit toutes les 5 s tant que des prix sont en attente.
- **Mini-cartes** (n° 16) : chaque pastille de carte de la liste (`span[title]` coloré par `--color-rarity-…`) est précédée d'une mini-carte (image, rareté, titre complet) et masquée par le CSS. Image tirée de la réponse, à défaut de `cards` (par titre) ; initiales si la carte n'a pas d'image ou la masque (`hide_image`).
- **Détail d'un échange** : dans la fenêtre « Détail de l'échange », les cartes reçoivent le badge de prix ordinaire (p1), comme le legacy.
- Tout ce qui est ajouté disparaît quand on quitte /trades.

Code : `src/lib/trades/trades.ts`, `trades.ts` et `trades.css` du script de contenu.

## Développement

- `npm run dev` : build, lance Brave avec l'extension et le profil persistant `.browser-profile/` (la connexion au site est gardée).
- `npm test` : tests Vitest. `npm run check` : types (svelte-check).
- Après un redémarrage du navigateur avec des fichiers modifiés, Brave peut relancer l'ancien service worker en cache : les nouveaux types de message restent sans réponse. Recharger l'extension (Alt+R sous `npm run dev`).
- Les styles repris du legacy sont dans `legacy-styles.css` et `legacy-ui.css`.
