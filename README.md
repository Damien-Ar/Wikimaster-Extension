# WikiMasters Extension

Extension Chrome (MV3) pour [wiki-masters.com](https://www.wiki-masters.com/), réécrite avec WXT, TypeScript, Svelte, Dexie et Zod.

## Commandes

```powershell
npm install          # dépendances (lance aussi `wxt prepare`)
npm run build        # build de production dans .output/chrome-mv3
npm run dev          # build en mode dev avec rechargement automatique
npm test             # tests Vitest (IndexedDB simulée par fake-indexeddb)
npm run check        # vérification des types (svelte-check)
```

## Charger l'extension dans Chrome

1. `npm run build`
2. Ouvrir `chrome://extensions`
3. Activer le **Mode développeur** (en haut à droite)
4. **Charger l'extension non empaquetée** et choisir le dossier `.output/chrome-mv3`
5. Après un nouveau build, cliquer sur l'icône ⟳ de l'extension pour la recharger

Le popup affiche le nombre de lignes de chaque table, ce qui confirme que la base est créée.

## Base de données (Dexie, base `wikimaster`)

| Table      | Clé primaire        | Index                                              |
| ---------- | ------------------- | -------------------------------------------------- |
| `copies`   | `copy_id`           | `card_id`, `[card_id+rarity]`, `added_at`, `*tags` |
| `prices`   | `[card_id+rarity]`  | —                                                  |
| `listings` | `listing_id`        | `card_id`, `[card_id+rarity]`, `status`, `listed_at` |

Les schémas Zod sont dans `src/lib/db/schemas.ts`. Les dates sont stockées en millisecondes (`Date.now()`).
Raretés : `C`, `PC`, `R`, `SR`, `UR`, `L`.
