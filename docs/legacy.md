# L'ancienne extension : Wiki Master Toolkit

Wiki Master Toolkit 1.0.1 RC1 est l'extension remplacée par celle de ce dépôt. Son code est dans `C:\Users\Damien\Documents\Dev\ext_project\wiki-master-toolkit` (branche `toolkit`), gardé en lecture seule comme référence.

C'est un fork indépendant de [WikiMastersTools-kzfamily](https://github.com/qkerman/WikiMastersTools-kzfamily) (qkerman / la kzfamily), parti de la version 4.27.7 puis adapté au navigateur Atlas jusqu'à 4.30.0. L'auteur d'origine a autorisé le fork (issue 43 du dépôt d'origine).

## Pourquoi la réécriture

- **Stockage saturé** : presque tout l'état vivait dans le `localStorage` du site, sous 22 clés `wm_*`. Les prix (`wm_avg_v3_<id>`, une clé par carte) et la copie de collection (`wm_all_collection_v1`, un seul JSON) remplissaient le quota d'environ 5 Mo partagé avec le site. Les Familles avaient déjà dû passer en IndexedDB (commit 2241c99).
- **Collection jamais à jour** : l'interception ne suivait que des lectures. Défausses, mises en vente faites sur le site, étiquettes, favoris, échanges n'étaient pas vus ; la copie locale dérivait et quatre modules la réécrivaient chacun à leur façon.
- **Code difficile à faire évoluer** : 16 500 lignes de JavaScript sans build, 25 fichiers `features/` qui communiquent par événements `window`, une page Familles de 2 741 lignes sans tests, du code mort.

## Architecture

Deux scripts de contenu déclarés dans `manifest.json`, tous deux au `document_start` sur `https://www.wiki-masters.com/*` :

1. **Monde isolé** : `bootstrap.js` et les CSS (`styles.css`, `theme-tracker.css`, `ui.css`). Relais presse-papiers, lecture précoce des réglages.
2. **Monde MAIN** : tout le reste, dans cet ordre : modules `bridge/` (`core`, `collection`, `packs`, `intercept`, `marketplace`, `prices`) instanciés par `page-bridge.js`, modèles racine (`sync-model.js`, `discard-model.js`, `family-ownership.js`, `family-store.js`), puis les 25 modules `features/` et `content.js`.

Le bridge enveloppe `fetch` et `XMLHttpRequest` avant le code du site. Il parle aux features uniquement par des `CustomEvent` `wm-average-*` sur `window` (requête et réponse liées par un `requestId`). Il n'y a ni service worker ni popup : tout tourne dans la page.

`bridge/core.js` gardait aussi les en-têtes d'authentification Supabase captés sur les requêtes du site (en mémoire, jamais enregistrés) pour les rejouer.

Infrastructure commune : `core` (stockage, constantes), `settings` (panneau Paramètres), `workspace-ui` (barre d'outils), `modal-ui` (fenêtres), `app` (routage et rendu).

Code mort à la dernière version : `bridge/families.js` et `bridge/themes.js` (ni dans le manifeste ni dans `page-bridge.js`), `features/my-bids.js`, `my-bids-logic.js` et `my-bids.css` (page « Mes enchères » non chargée), le relais `semantic-fetch` de `bootstrap.js`.

## Ce qu'elle faisait

| # | Fonctionnalité | Fichiers | Résumé |
| --- | --- | --- | --- |
| 1 | Prix moyens sur la collection | `price-ui`, `price-loader`, `bridge/prices` | Badge « Moy. » sur chaque carte de /collection ; prix manquants chargés un à un. |
| 2 | Prix d'une annonce du marché | `price-ui` | Moyenne de la carte sur /marketplace/{id}. |
| 3 | Prix d'une carte inspectée | `price-ui`, `bridge/core` | Moyenne quand on ouvre une carte de /global-collection, via les requêtes Supabase du site. |
| 4 | « Charger les prix » | `collection-bulk`, `bridge/collection` | Lecture de la collection par raretés (complète ou ajouts récents), puis prix manquants. |
| 5 | « Plus chères » | `ranking` | Cartes connues triées par prix, filtres étiquette, favori, « Sans étiquette ». |
| 6 | Mise en vente depuis « Plus chères » | `ranking`, `bridge/marketplace` | Prix et durée par ligne, `POST /api/marketplace`. Durée par défaut 10 min. |
| 7 | « Voir les doublons » | `duplicates` | Cartes en plusieurs exemplaires, triées par valeur en trop. |
| 8 | Défausse par seuil de prix | `discard`, `discard-model` | Exemplaires sous un prix (C/PC par défaut), favoris, brillantes, ventes et échanges protégés, aperçu puis `bulk-discard` par lots de 50. |
| 9 | Familles | `theme-tracker`, `family-ownership`, `family-store` | Groupes de cartes, possession, offres du marché pour les manquantes, partage par code. |
| 10 | Récapitulatif après un paquet | `packs` | Sur /pulls, cartes obtenues et leur prix. |
| 11 | « Tout ouvrir » | `packs`, `bridge/packs`, `pack-verification` | Ouvre tous les paquets (100 max), pause sur vérification humaine. |
| 12 | Ouverture automatique | `packs` | Relance à intervalle aléatoire (20 à 100 min) avec des clics « humains ». |
| 13 | Statistiques de tirage | `pull-stats` | Répartition des raretés obtenues. |
| 14 | Bouton « Partager » | `extra-tools` | Copie en PNG de la carte en cours d'ouverture. |
| 15 | Valeur des échanges | `trades` | Prix par carte et total de chaque côté sur /trades. |
| 16 | Prévisualisation des échanges | `trades` | Mini-cartes avec image, rareté et titre complet. |
| 17 | Fenêtre « Marché » | `activity` | Ventes en cours, enchères, 15 derniers gains, suivi d'une annonce par lien. |
| 18 | Succès | `activity` | Vérifier et réclamer toutes les récompenses d'un clic. |
| 19 | Synchronisation par dossier local | `file-sync`, `sync-model` | Export et fusion des prix et stats de tirage dans un dossier (File System Access API). |
| 20 | Prix partagés Atlas | `shared-prices` | Partage des prix entre panneaux du navigateur Atlas. |
| 21 | Design full-art | `card-extras` | Rendu holographique des cartes, badge « Possédée » restylé. |
| 22 | Bouton Wikipédia | `card-extras` | Raccourci « W » vers fr.wikipedia.org sur chaque carte. |
| 23 | Images manquantes | `image-resolver` | Illustration cherchée sur Wikidata, Wikipédia ou PokéAPI. |
| 24 | Copier la carte en image | `extra-tools` | Rendu canvas copié en PNG. |
| 25 | Masquer ATK / DEF | `extra-tools` | Masque les valeurs d'attaque et de défense. |
| 26 | Mode compact | `compact-mode` | Bouton Compact sur /collection et /global-collection. |
| 27 | Son de notification | `extra-tools` | Son quand le compteur de notifications augmente. |
| 28 | « Mes enchères » (non chargée) | `my-bids`, `my-bids-logic` | Enchères actives rafraîchies toutes les 7 s, « miser le minimum » (+10 %), alerte sonore. |

Le détail de chaque fonctionnalité (appels, clés de stockage, dépendances, tests) est dans l'[inventaire des fonctionnalités](https://claude.ai/artifact/Muq5RhFLi9XxPgzRTpRPvm).

## Appels du site qu'elle utilisait

| Endpoint | Méthode | Usage |
| --- | --- | --- |
| `/api/my-collection?sort=rarity\|added\|starred&rarity=…&tag_id=…&q=…&page=N&stats=0\|1` | GET | Collection, classement, défausse, familles, vente. Réponse `collection[]` (`id` = exemplaire, `card_id`, `card{}`, `starred`, `is_shiny`, `tags`) et `tagOptions`. |
| `/api/my-collection/stats?sort=rarity` | GET | Comptes par rareté. |
| `/api/marketplace/cards/{id}/price-history` | GET | Historique hebdomadaire par rareté. |
| `/api/marketplace?page&limit&sort=recent&mine=1` | GET | Ventes (`selling`), enchères (`bidding`), gains (`won`). |
| `/api/marketplace?page&limit&sort=recent&q=…` | GET | Offres en cours (familles). |
| `/api/marketplace/{id}` | GET | Détail d'une annonce. |
| `/api/marketplace/mine` | GET | Annonces du joueur. |
| `/api/marketplace` | POST | Mise en vente `{ card_id, base_amount, duration_minutes }`. |
| `/api/marketplace/{id}/bid`, `/api/wikibidous` | POST, GET | Enchère et solde (« Mes enchères », non chargée). |
| `/api/packs/open` | POST | Ouverture de paquet (`packs_remaining`, `rate_limited`, `retry_after`). |
| `/api/user-cards/bulk-discard` | POST | Défausse `{ card_ids }`. |
| `/api/trades` | GET | Échanges. |
| `/api/cards?page&q&sort=rarity` | GET | Catalogue global. |
| `/api/achievements/check`, `/api/achievements/claim` | POST | Succès. |
| Supabase `/rest/v1/cards` | GET | Cartes du catalogue (en-têtes du site rejoués). |

## Rythme des requêtes

| Requêtes | Règle |
| --- | --- |
| Prix (`price-history`) | 1 à la fois, 3 à 5 s après chaque réponse. |
| Pages de collection | 1 à la fois, 1 à 2 s après chaque réponse (`fetchCollectionPaced`). |
| 429 ou 403 `automation_limit` | `Retry-After` ou 2 min, même page relue, 5 attentes au plus. |
| Erreurs 5xx | 3 essais (300 ms, 600 ms, 1,2 s). |
| Paquets | Attente `retry_after` si `rate_limited` sans `rate_limit_daily` ; pause si `human_verification_required`. |
| Recherches des familles | 1 à 2 s entre pages. |

La défausse et la recherche d'exemplaire pour la vente n'étaient pas espacées. Ces règles sont reprises dans la nouvelle extension.

## Ce qui a été repris

- **Les visuels** : barre d'outils, fenêtres « Plus chères », « Mes doublons », chargement de la collection, page et panneau marché des Familles, bouton W, badges (`legacy-styles.css`, `legacy-ui.css`).
- **L'interception** fetch / XHR du bridge, étendue aux écritures (méthode et corps transmis).
- **Le rythme des requêtes** et la gestion des limites du site.
- **Les règles de prix** (semaine la plus récente), précisées : fenêtre de 4 semaines complètes, invendue, rechargement étalé.
- **Le déroulé de la vente** (exemplaire non favori d'abord, nouvel essai si l'id est périmé), avec une durée par défaut de 1 h.

Ce qui n'a pas été repris : `family-ownership.js` (la possession se lit dans le clone), les caches `localStorage`, les familles existantes (pas d'import), et les fonctionnalités abandonnées listées dans la [roadmap](roadmap.md).
