# Roadmap

État au 9 décembre 2026, d'après l'[inventaire des fonctionnalités](https://claude.ai/artifact/Muq5RhFLi9XxPgzRTpRPvm) de l'ancienne extension. Les numéros sont ceux de l'inventaire et de [legacy.md](legacy.md).

| Statut | Nombre | Fonctionnalités |
| --- | --- | --- |
| Fait | 15 | 1, 2, 3, 4, 5, 6, 7, 9, 13, 15, 16, 22, 25, 26, 28 |
| À faire | 0 | — |
| À décider | 3 | 10, 19, 20 |
| Abandonné | 10 | 8, 11, 12, 14, 17, 18, 21, 23, 24, 27 |

## Fait

| # | Fonctionnalité | Dans la nouvelle extension |
| --- | --- | --- |
| 1 | Prix moyens sur la collection | Badges sur /collection, file des prix partagée (p1 à l'écran). |
| 2 | Prix d'une annonce du marché | Badges sur /marketplace, bloc « Prix moyen » sur une enchère inspectée (p0). |
| 3 | Prix d'une carte inspectée | Interception de `GET /rest/v1/cards?select=summary`, prix en p0. |
| 4 | « Charger les prix » | « Charger la collection » : resynchronisation `sort=added` par raretés, relecture complète en option. |
| 5 | « Plus chères » | Même fenêtre, lue dans le clone (étiquettes, favoris, « Sans étiquette »). |
| 6 | Mise en vente | Depuis « Plus chères » et « Mes doublons », durée par défaut 1 h, ventes du site aussi suivies. |
| 7 | « Voir les doublons » | Même fenêtre, plus vente et étiquettes depuis la fenêtre. |
| 9 | Familles | Page `/collection?wm=familles` : liste, détail, ajout depuis le catalogue, prix, marché des manquantes. Export / import en fichier JSON (choix des familles, conflits écraser / dupliquer, cartes inconnues lues sur Supabase). |
| 13 | Statistiques de tirage par rareté | Panneau « Vos statistiques » sur /pulls, calculé sur le journal `pulls` (une ligne par carte tirée, alimenté par `POST /api/packs/open`). Anciennes stats `wm_pull_stats_v1` non importées. |
| 15 | Valeur des échanges | Sur /trades, bouton « Valeurs » par échange : prix moyen de chaque carte (p1), WikiBidous et total de chaque côté (« Total connu » si une carte est invendue ou sans prix). Interception de `GET /api/trades` ; lecture par l'extension seulement si la page n'a rien chargé. |
| 16 | Prévisualisation des cartes d'un échange | Mini-cartes (image, rareté, titre complet) devant les noms tronqués de /trades, images depuis la réponse ou `cards`. |
| 22 | Bouton Wikipédia | Bouton « W » sur toutes les pages, lien depuis `cards.wikipedia_url`. |
| 25 | Masquer ATK / DEF | Case du popup (section « Affichage »), sur toutes les pages. |
| 26 | Mode compact | Case du popup, pour /collection et /global-collection ; pas de bouton sur le site. |
| 28 | « Mes enchères » avec mise rapide | Simplifié : fenêtre ouverte depuis la barre de /collection (pas de page dédiée, pas de lien dans le menu, pas d'alerte sonore, pas de réglage). Enchères où le joueur a misé (`GET /api/marketplace?mine=1`), statut En tête / Dépassée, compte à rebours, badge de prix moyen, solde, mise du minimum en un clic (+10 %). Relecture toutes les 10 s (30 s onglet caché) seulement fenêtre ouverte, pause de 2 min au moins sur limite du site, arrêt sans enchère active. |

Détails dans [extension.md](extension.md).

## À faire

Rien : toutes les fonctionnalités retenues sont portées.

Suivis techniques en attente :

- Échange accepté : endpoint pas encore observé.
- Relier les étiquettes aux familles (`tag_id`), prévu par le schéma.

## À décider

| # | Fonctionnalité | Question |
| --- | --- | --- |
| 10 | Récapitulatif des prix après un paquet | Les cartes tirées et leurs prix sont déjà dans la base ; reste à décider si un écran récapitulatif sur /pulls est utile. |
| 19 | Synchronisation par dossier local | Utile seulement pour plusieurs ordinateurs. Effort élevé si le fichier transporte la collection et les familles, moyen pour les prix et stats seuls. |
| 20 | Prix partagés entre panneaux Atlas | N'a de sens que dans le navigateur Atlas ; la file unique du service worker évite déjà les requêtes en double entre onglets. |

## Abandonné

| # | Fonctionnalité |
| --- | --- |
| 8 | Défausse par seuil de prix |
| 11 | « Tout ouvrir » et pause de vérification |
| 12 | Ouverture automatique à intervalle aléatoire |
| 14 | Bouton « Partager » pendant l'ouverture |
| 17 | Fenêtre « Marché » : ventes, enchères, gains, suivi par lien |
| 18 | Succès : vérifier et réclamer |
| 21 | Design full-art / holographique et badge « Possédée » |
| 23 | Images manquantes via Wikimedia |
| 24 | Copier la carte comme image |
| 27 | Son de notification |
