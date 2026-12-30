# WikiMasters Extension

Extension Chrome (MV3) pour [wiki-masters.com](https://www.wiki-masters.com/), réécrite avec WXT, TypeScript, Svelte, Dexie et Zod.

## Commandes

```powershell
npm install          # dépendances (lance aussi `wxt prepare`)
npm run build        # build de production dans .output/chrome-mv3
npm run dev          # build en mode dev avec rechargement automatique (configuration Windows)
npm run dev:windows  # idem : Brave de Windows
npm run dev:why      # idem avec le Chromium de ce PC (/snap/bin/chromium)
npm test             # tests Vitest (IndexedDB simulée par fake-indexeddb)
npm run check        # vérification des types (svelte-check)
```

## Développement avec rechargement automatique

`npm run dev` construit l'extension, lance Brave avec l'extension déjà chargée et ouvre wiki-masters.com.
Ensuite, chaque modification est prise en compte sans passer par `chrome://extensions` :

- popup et futures pages Svelte : mise à jour à chaud (HMR) ;
- service worker et scripts de contenu : WXT recharge l'extension tout seul (recharger l'onglet du site si besoin) ;
- `wxt.config.ts` ou le manifeste : relancer `npm run dev`.

Le navigateur et son profil sont réglés dans `web-ext.config.ts`. Le profil est gardé dans `.browser-profile/`
(ignoré par git), donc la connexion à WikiMasters reste active d'une session à l'autre.
`npm run dev:windows` garde cette configuration (Brave, profil `.browser-profile/`). `npm run dev:why` lance le Chromium
snap de ce PC, avec son profil dans `~/snap/chromium/common/wikimasters-profile` (le snap ne peut pas écrire dans un
dossier caché du projet). Les chemins viennent de `WM_CHROMIUM_BINARY` et `WM_CHROMIUM_PROFILE`, posées par le script.
Pour un autre navigateur, changer le chemin dans le script concerné de `package.json`.

## Charger l'extension dans Chrome (build de production)

1. `npm run build`
2. Ouvrir `chrome://extensions`
3. Activer le **Mode développeur** (en haut à droite)
4. **Charger l'extension non empaquetée** et choisir le dossier `.output/chrome-mv3`
5. Après un nouveau build, cliquer sur l'icône ⟳ de l'extension pour la recharger

Le popup affiche le nombre de lignes de chaque table, ce qui confirme que la base est créée.

## Badges de prix sur le site

Sur `/collection`, un script de contenu ajoute sous le titre de chaque carte un badge : moyenne de la semaine retenue
(min, max et nombre de ventes en infobulle), « Invendue », ou ⏳ si la moyenne est vieille (semaine retenue N-3 ou N-4).
Une moyenne qui repose sur une seule vente s’affiche en rouge (prix peu fiable) ; les deux indicateurs se cumulent, et valent
partout où une moyenne est affichée (marché, Familles, échanges, « Plus chères », « Mes doublons »).
La carte est retrouvée dans `cards` par son titre : il faut avoir chargé la collection (bouton « Charger la collection » de /collection).
Les prix manquants passent en tête de file ; le badge se met à jour à leur arrivée.
La même page affiche sous l’en-tête « Collection » la barre d’action de l’ancienne extension. Son bouton « Charger la collection »
ouvre la modale de l’ancienne extension : choix des raretés (préréglages Rares / Courantes / Toutes) et option « Relire toute la collection ».
Le service worker lit alors les pages (`sort=added`, un `rarity=` par rareté, aucun si toutes sont choisies), une à la fois avec 1 à 2 s d’écart,
pause de 2 min sur limite du site. Sans relecture complète, il s’arrête sur la première page complète dont toutes les cartes sont déjà connues
(une page où des connues se mêlent à des nouvelles ne l’arrête pas) ; une lecture allant jusqu’à la dernière page retire les exemplaires disparus (vendus, échangés). Les prix des cartes lues passent en file au fil des pages.

## Vente rapide (« Plus chères »)

Le bouton « Plus chères » de la barre ouvre la fenêtre « Cartes les plus chères » de l’ancienne extension : cartes possédées
triées par prix moyen (⏳ et rouge comme les badges), filtres favoris / étiquettes (à choisir avant de cliquer sur « Charger », qui ne lit que les cartes voulues), prix et durée communs (1 h par défaut) et un bouton « Mettre en vente » par carte.
La mise en vente part de la page du site (`POST /api/marketplace`) : exemplaire non favori d’abord, confirmation si seul un favori
est disponible, nouvel essai avec un autre exemplaire si l’identifiant est périmé. L’exemplaire vendu quitte `copies` (rien d’autre
n’est enregistré). Les prix manquants passent en file à l’ouverture.

## Ventes, paquets, étiquettes et défausses sur le site

Un petit script injecté dans la page (monde MAIN, `site-hook.content.ts`) observe les `POST /api/marketplace` du site
(fetch et XHR) sans les modifier. Le `card_id` du payload est l’id de l’exemplaire : après une réponse positive, l’exemplaire
quitte `copies`, comme avec le bouton de l’extension (dont les requêtes ne passent pas par ce script).
Une vente annulée sur le site (`DELETE /api/marketplace/{id}` réussi) fait revenir la carte avec un nouvel id d’exemplaire :
environ 1 s après, l’extension lance d’elle-même le chargement incrémental de la collection (toutes raretés, sans relecture
complète), qui s’arrête à la première page entièrement connue, en général après une ou deux pages. Rien n’est lancé si un chargement est déjà en cours.
Le même script lit la réponse de `/api/packs/open` : les cartes tirées rejoignent `cards`, leurs exemplaires (`user_card_id`,
brillante / favori / étiquettes depuis `owned_copies`) rejoignent `copies`, et leurs prix passent en file. Rejouer la même réponse ne crée pas de doublon.
Les étiquettes passent par Supabase (`/rest/v1/user_card_tags` : POST = ajout, DELETE `?user_card_id=eq.…&tag_id=eq.…` = retrait ;
`/rest/v1/tags` : création / modification si la réponse renvoie la ligne, suppression) : `copies.tags` et `tags` suivent.
Quand on inspecte une carte de la collection, le site lit son résumé (`GET /rest/v1/cards?select=summary&id=eq.…`) : le prix de
cette carte passe alors en tête de file (raretés de ses exemplaires, à défaut celle du catalogue).
Les défausses (`POST /api/user-cards/{id}/discard`, `POST /api/user-cards/bulk-discard` avec `{ card_ids }`) retirent les exemplaires de `copies` ;
en cas de défausse partielle, seuls ceux que le site confirme sont retirés.

## Voir les doublons

Le bouton « Voir les doublons (N) » de la barre ouvre « Mes doublons » du legacy : cartes (même `card_id`) possédées en plusieurs
exemplaires, brillants compris, triées par nombre d’exemplaires puis valeur des exemplaires en trop. « + » et « Liste partielle »
tant que toutes les raretés n’ont pas été lues par le chargement complet.
Depuis la fenêtre : « Mettre en vente » un exemplaire (ordinaire, puis brillant, favori en dernier avec confirmation ; même mécanique
que « Plus chères »), et poser / retirer une étiquette sur tous les exemplaires de la carte. L’étiquette part de la page avec la session Supabase du site
(`POST` / `DELETE` sur `/rest/v1/user_card_tags`), puis la collection de l’extension est mise à jour.

## Mes enchères

Le bouton « Mes enchères » de la barre de /collection ouvre une fenêtre : enchères où tu as misé (`GET /api/marketplace?page=1&limit=1&mine=1`,
liste `bidding`), actives d’abord par fin la plus proche, terminées en bas. Pour chacune : carte, rareté en couleur, « Possédée » si tu l’as déjà (champ `owned` du site), prix actuel, « En tête » / « Dépassée »
(id du joueur lu dans le cookie de session, jamais le jeton), compte à rebours, badge de prix moyen (rareté de l’exemplaire vendu, file des prix en priorité écran).
En-tête : solde de WikiBidous (`GET /api/wikibidous`). « Miser N » mise le minimum en un clic, sans confirmation (`POST /api/marketplace/{id}/bid` `{ amount }`,
prix actuel + 10 % arrondi au supérieur) ; désactivé si l’enchère est terminée, si tu es en tête, pendant la mise ou si le solde est insuffisant.
La liste se relit toutes les 10 s (30 s onglet caché) **seulement pendant que la fenêtre est ouverte**, pause de 2 min au moins sur limite du site,
arrêt quand plus aucune mise ni vente n’est active (bouton « Actualiser »).
Colonne de droite « Mes ventes en cours » : tes cartes aux enchères (tableau `selling` de la même réponse, forme supposée à confirmer),
avec rareté, prix actuel ou de départ (« aucune mise »), nombre de mises et meneur si le site les donne, compte à rebours, badge de prix moyen ; sans bouton. Pas de son, pas de page dédiée ; rien n’est gardé en base pour les enchères.
Logique dans `src/lib/market/myBids.ts`.

## Prix sur le marché

Sur `/marketplace`, les cartes reçoivent le même badge de prix, lu seulement dans la base (aucun chargement à l’affichage).
Les réponses du marché lues par la page (`GET /api/marketplace`, `GET /api/marketplace/{id}`) enregistrent les cartes dans `cards`.
L’inspection d’une enchère met son prix en file (rareté de l’exemplaire vendu, `snapshot_rarity`) et affiche le bloc « Prix moyen »
du legacy sous le titre ; si le site n’a pas fait l’appel, l’extension lit l’enchère elle-même.

## Bouton Wikipédia

Sur toutes les pages du site, chaque carte reçoit en haut à droite le bouton « W » de l’ancienne extension, qui ouvre l’article
dans un nouvel onglet sans ouvrir la carte. Le lien vient de `cards.wikipedia_url` quand la carte est connue, sinon du titre.

## Couper le chargement des prix

Section « Prix » du popup, case « Ne pas charger les prix » (utile avec une version de test dont les prix ne sont pas à jour) :
le job des prix n’envoie plus aucune requête. Les badges ne changent pas, la file continue de se remplir et reprend dès que la case
est décochée.

## Masquer ATK / DEF et mode compact

Section « Affichage » du popup, réglages gardés dans `chrome.storage.local` (`displaySettings`) et appliqués tout de suite dans les onglets ouverts.

- **Masquer ATK / DEF** : cache l'attaque et la défense sur toutes les cartes du site et dans leur fiche.
- **Mode compact** : réduit les cartes de /collection et /global-collection.

## Familles

Le menu du site reçoit un lien « Familles » après « Collection ». Il ouvre, sans recharger le site, la page
`/collection?wm=familles` rendue par l’extension dans le `<main>` (le reste du `<main>` est masqué) :
liste des familles (image, progression), création, puis inspection d’une famille (`&famille=<id>`) avec les filtres
Toutes / Possédées / Manquantes. En mode édition : ajout de cartes, retrait, choix de l’image, renommage et suppression.
Une famille référence des cartes par `card_id`, quelle que soit la rareté de l’exemplaire possédé. La possession est calculée
dans la base (`copies`) : une carte est possédée (au moins un exemplaire) ou manquante, aucun appel au site.
L’ajout de cartes cherche dans le catalogue du site (`GET /api/cards?page=…&q=…&rarity=…&sort=name[&wishlist=1]`, toujours trié
par nom, `searchHasMore` pour la page suivante) avec les filtres du site : liste de souhaits et raretés. Chaque page lue
enregistre ses cartes dans `cards` ; la recherche part d’un clic ou d’un changement de filtre, jamais à la frappe.
Prix : les cartes manquantes portent le badge de prix moyen de la collection ; l’en-tête d’une famille donne la valeur totale
(somme des moyennes de toutes ses cartes, une fois par carte) et le coût pour compléter (somme des moyennes des manquantes),
les tuiles de la liste le coût pour compléter. Une carte invendue ou sans prix chargé n’entre dans aucune somme et est signalée.
Clé de prix : `card_id` + rareté de la carte. Ouvrir une famille met ses prix en file en priorité écran (0), la liste en priorité 5 ;
la page se relit toutes les 5 s tant que des prix sont en attente.
Marché : le bouton « Marché des manquantes » remplace la grille par le panneau du legacy. « Rechercher toutes les manquantes »
choisit quelques mots partagés par les titres (au moins deux cartes par mot, sinon le titre principal de la carte) et lit
`GET /api/marketplace?page=…&limit=50&sort=recent&q=…` (3 pages au plus par mot, 1 à 2 s entre deux requêtes, arrêt sur limite du site) ;
une enchère n’est rattachée qu’à la carte de même `card_id`, quelle que soit la rareté vendue. Chaque carte a aussi sa propre recherche.
Le panneau range les manquantes en trois catégories : « Trouvées sur le marché », « Trouvées chez des amis » (au moins un
ami ni refusant ni « non échangeable » ; prioritaire sur le marché) et « Ni chez un ami, ni sur le marché » (dont les cartes
pas encore recherchées). Sous chaque carte : les amis disponibles, les offres, puis les amis qui ne veulent pas l’échanger.
« Rechercher toutes les manquantes » relit d’abord toute la liste de souhaits (pour savoir quels amis ont les cartes), puis
cherche sur le marché ; la recherche d’une seule carte n’interroge que le marché.
Les annonces (prix actuel, vendeur, fin, rareté, brillante) restent en mémoire de l’onglet ; les cartes lues rejoignent `cards`.
Sur l’accueil, « Rechercher toutes les manquantes » fait la même recherche groupée pour les manquantes de toutes les familles
(une fois chaque carte, avec ses familles) ; les résultats sont partagés par carte avec les panneaux des familles.
Liste de souhaits (étape 1 d’une synchronisation avec les familles) : le bouton « Liste de souhaits » de l’accueil ouvre une
fenêtre qui lit toute la liste du site (`GET /api/cards?page=…&sort=rarity&wishlist=1`, tant que `searchHasMore`, 1 à 2 s
entre deux pages, pause sur limite du site), enregistre les cartes dans `cards` et affiche le nombre de cartes et leur répartition
par rareté. Étape 2 : la même fenêtre liste les familles (cases à cocher, aucune au départ) et « Synchroniser » ajoute à la
liste du site les cartes des familles cochées qui n’y sont pas (sans les cartes déjà possédées, sauf si « Inclure les cartes
déjà possédées » est cochée) : `POST` Supabase `/rest/v1/wishlist_items` `{user_id, card_id}`, une carte par requête, partie de
la page avec la session du site, 0,5 à 1 s d’écart, pause sur 429, arrêt sur 401 / 403 ou à la fermeture de la fenêtre.
L’id du joueur vient du cookie de session (à défaut, du `sub` du jeton Supabase). Rien n’est retiré de la liste, rien n’est
écrit en base par cet envoi. Étape 3 (colonne de droite, l’envoi étant à gauche) : « Charger dans la famille » met les cartes de la liste qui ne
sont dans aucune famille dans une famille existante (liste déroulante, nom et image intacts) ou dans une nouvelle famille
(« Liste de souhaits » par défaut), via le service worker (`families:load-wishlist`, calcul refait au clic), sans requête au site.
Code : `src/lib/families/wishlist.ts`, `src/lib/api/user.ts`, `WishlistSyncModal.svelte`, `wishlistAdd.ts`.
Logique dans `src/lib/families/families.ts` et `src/lib/families/market.ts`.

### Prix maximum

Champ « Prix maximum » en haut d’une famille, en mode édition (vide : sans limite) ; hors édition, le montant est seulement affiché
s’il existe. Sur le marché des manquantes, les annonces dont le prix actuel
le dépasse sont repliées (« N offres au-dessus de … W »), sauf celles où tu as déjà misé et celles au prix illisible. Une carte qui
n’a que des annonces repliées, et aucun ami disponible, est rangée dans « Trop chères ». Sur l’accueil, une carte de plusieurs
familles prend le maximum le plus élevé, ou aucune limite si l’une n’en a pas.

### Cartes des amis

Sous chaque carte manquante d’une famille (hors mode édition), les amis qui la possèdent, avec pour chacun « L’a »,
« A refusé (date) » ou « Non échangeable », modifiable à la main. Quand tous sont marqués : « À chercher sur le marché ».

- **Qui a quoi** : champ `friendOwners` de la liste de souhaits, enregistré à chaque lecture (fenêtre « Liste de souhaits »).
  Une carte hors de la liste de souhaits n’a donc pas d’amis connus, sauf après un refus.
- **Refus** : à chaque lecture de `/api/trades` sur `/trades`, un échange `declined` que tu as lancé marque les cartes demandées.
  L’historique du site est incomplet : un refus qui en sort avant ta visite est perdu.
- **Priorité** : « Non échangeable » n’est jamais remplacé par un refus ; après un changement à la main, seul un refus plus récent compte.

Ces marques n’existent que dans l’extension (table `friend_cards`) et ne sont pas dans l’export des familles.

### Export / import des familles

Le bouton « Exporter / importer » de la liste des familles (« Importer un fichier » quand il n’y en a aucune) ouvre une fenêtre :
une case par famille (toutes cochées, « Tout cocher / Tout décocher »), « Télécharger » enregistre
`wikimasters-familles-AAAA-MM-JJ.json`, et « Importer un fichier » lit un fichier du même format :

```json
[{ "id": "<family_id>", "name": "…", "cards": ["<card_id>", "…"], "picture": "<card_id>", "updated_at": "2026-12-08T10:00:00.000Z", "max_price": 500 }]
```

`max_price` n’est écrit que s’il est réglé ; absent, la famille importée est sans limite (un écrasement efface le maximum actuel).
Seul `cards` est obligatoire ; une entrée invalide fait refuser tout le fichier (le message donne son numéro). Une famille dont
l’id existe déjà se choisit **Écraser** ou **Dupliquer** (dupliquer par défaut), avec nom, nombre de cartes et date des deux versions.
Les cartes inconnues de l’extension sont lues sur Supabase par lots de 50 (`id=in.(…)`), avec la session du site ; si la page
ne l’a pas encore vue, l’import se fait quand même et la fenêtre indique comment les charger ensuite (« Les lire sur le site »).
Logique dans `src/lib/families/transfer.ts`.

## Statistiques de tirage

Sur `/pulls`, sous le sous-titre de l’en-tête « Ouvrir un paquet », le panneau « Vos statistiques » de l’ancienne extension :
nombre de cartes tirées, puis pour chaque rareté (C, PC, R, SR, UR, L) une barre, le pourcentage et le nombre, et un bouton
« Réinitialiser les statistiques ». Il est calculé sur la table `pulls`, journal des cartes tirées rempli à chaque `POST /api/packs/open`
(une ligne par exemplaire tiré, donc une réponse rejouée ne compte pas deux fois), et se met à jour après chaque paquet.
Les anciennes statistiques du legacy (`wm_pull_stats_v1`) ne sont pas importées. Logique dans `src/lib/collection/pullStats.ts`.

## Échanges

Sur `/trades`, chaque échange reçoit le bouton « Valeurs » de l’ancienne extension : un panneau à deux colonnes (une par joueur)
donne le prix moyen de chaque carte (clé `card_id` + rareté de l’exemplaire échangé, file des prix en priorité écran), les WikiBidous
ajoutés et le total ; une carte invendue ou sans prix n’entre pas dans le total, qui devient « Total connu ». Les noms de cartes
tronqués sont précédés de mini-cartes (image, rareté, titre complet). Les échanges viennent de `GET /api/trades` lu par la page
(forme déduite du legacy) et restent en mémoire de l’onglet ; leurs cartes rejoignent `cards`. Logique dans `src/lib/trades/trades.ts`.

## Base de données (Dexie, base `wikimaster`)

| Table      | Clé primaire        | Index                                              |
| ---------- | ------------------- | -------------------------------------------------- |
| `cards`    | `card_id`           | `rarity`, `category`, `name`                       |
| `copies`   | `copy_id`           | `card_id`, `[card_id+rarity]`, `added_at`, `*tags` |
| `prices`   | `[card_id+rarity]`  | `card_id`, `loaded_at`                             |
| `price_queue` | `[card_id+rarity]` | `card_id`, `[priority+enqueued_at]`             |
| `tags`     | `tag_id`            | `name`                                             |
| `families` | `family_id`         | `name`, `updated_at`, `*card_ids`                  |
| `pulls`    | `pull_id`           | `rarity`, `pulled_at`                              |

Les mises en vente ne sont pas gardées : une carte mise en vente quitte la collection et, si elle ne se vend pas, revient
avec un nouvel id que la resynchronisation rattrape (l’ancienne table `listings` a été supprimée en version 9).
`cards` contient toutes les cartes vues (possédées ou non) avec nom, image, rareté, catégorie, atk/def ; `copies` y fait référence par `card_id`, et à `tags` par les ids de ses étiquettes (`copies.tags`).
`prices` garde, par carte et rareté, la semaine la plus récente parmi les 4 semaines complètes avant la semaine courante
(lundi UTC) : `count`, `avg`, `min`, `max`, `stats_date` (début de cette semaine) et `loaded_at` (date du chargement).
Sans semaine valide, la carte est invendue : `count = 0`, le reste à `null`. Seule la rareté demandée est enregistrée.
Un prix est à jour s'il porte sur la semaine complète précédente ; sinon il est rechargé s'il a été chargé il y a plus de 7 jours.
Règles et seuils dans `src/lib/prices/history.ts`.

Toutes les demandes de prix passent par `price_queue` (`src/lib/prices/queue.ts`, priorité 0 = affiché à l'écran, 10 = collection).
Un job unique du service worker (`src/lib/prices/worker.ts`) la vide : une requête à la fois, 3 à 5 s d'écart,
pause de 2 min sur 429 / 403 `automation_limit` (5 min si la session manque), reprise par alarme après le sommeil du service worker.
Les schémas Zod sont dans `src/lib/db/schemas.ts`. Les dates sont stockées en millisecondes (`Date.now()`).
Raretés : `C`, `PC`, `R`, `SR`, `UR`, `L`.
