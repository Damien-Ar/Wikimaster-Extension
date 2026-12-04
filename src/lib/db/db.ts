import Dexie, { type EntityTable, type Table } from 'dexie';
import type { Copy, Listing, Price, Rarity } from './schemas';

export const DB_NAME = 'wikimaster';

export type WikiMasterDB = Dexie & {
  copies: EntityTable<Copy, 'copy_id'>;
  prices: Table<Price, [string, Rarity]>;
  listings: EntityTable<Listing, 'listing_id'>;
};

/**
 * Ouvre (ou crée) la base. Le premier champ de chaque chaîne est la clé primaire,
 * les suivants sont des index ; « * » marque un index multi-valeurs.
 */
export function createDb(name: string = DB_NAME): WikiMasterDB {
  const db = new Dexie(name) as WikiMasterDB;
  db.version(1).stores({
    copies: 'copy_id, card_id, [card_id+rarity], added_at, *tags',
    prices: '[card_id+rarity]',
    listings: 'listing_id, card_id, [card_id+rarity], status, listed_at',
  });
  return db;
}

export const db = createDb();
