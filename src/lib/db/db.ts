import Dexie, { type EntityTable, type Table } from 'dexie';
import type { Card, Copy, Family, FriendCard, Price, Pull, QueuedPrice, Rarity, Tag } from './schemas';

export const DB_NAME = 'wikimaster';

export type WikiMasterDB = Dexie & {
  cards: EntityTable<Card, 'card_id'>;
  copies: EntityTable<Copy, 'copy_id'>;
  prices: Table<Price, [string, Rarity]>;
  price_queue: Table<QueuedPrice, [string, Rarity]>;
  tags: EntityTable<Tag, 'tag_id'>;
  families: EntityTable<Family, 'family_id'>;
  pulls: EntityTable<Pull, 'pull_id'>;
  friend_cards: Table<FriendCard, [string, string]>;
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

  // v2 : table cards ; le nom et l'image quittent copies pour cards.
  db.version(2)
    .stores({ cards: 'card_id, rarity, category, name' })
    .upgrade(async (tx) => {
      const copies = tx.table('copies');
      const cards = new Map<string, Card>();
      for (const copy of (await copies.toArray()) as Record<string, unknown>[]) {
        const card_id = copy.card_id as string;
        if (cards.has(card_id)) continue;
        cards.set(card_id, {
          card_id,
          name: String(copy.name ?? ''),
          rarity: copy.rarity as Rarity,
          image_url: (copy.image_url as string) || null,
          hide_image: false,
          wikipedia_url: null,
          category: null,
          atk: null,
          def: null,
          updated_at: 0,
        });
      }
      await tx.table('cards').bulkPut([...cards.values()]);
      await copies.toCollection().modify((copy: Record<string, unknown>) => {
        delete copy.name;
        delete copy.image_url;
      });
    });

  // v3 : prices gagne stats_date et loaded_at (ex updated_at), avg/min/max deviennent null si invendue.
  // Aucun prix n'était encore chargé : on repart d'une table vide.
  db.version(3)
    .stores({ prices: '[card_id+rarity], card_id, loaded_at' })
    .upgrade((tx) => tx.table('prices').clear());

  // v4 : file d'attente des prix, partagée par toute l'extension.
  db.version(4).stores({ price_queue: '[card_id+rarity], card_id, [priority+enqueued_at]' });

  // v5 : table tags ; copies.tags passe des noms aux ids. Les anciens noms ne donnent pas d'id :
  // on les vide, le prochain chargement de la collection les remplit.
  db.version(5)
    .stores({ tags: 'tag_id, name' })
    .upgrade((tx) =>
      tx
        .table('copies')
        .toCollection()
        .modify((copy: { tags: string[] }) => {
          copy.tags = [];
        }),
    );

  // v6 : listings garde copy_id (indexé) et l'état de l'exemplaire vendu.
  db.version(6).stores({ listings: 'listing_id, card_id, [card_id+rarity], status, listed_at, copy_id' });

  // v7 : familles ; *card_ids répond à « dans quelles familles est cette carte ? ».
  db.version(7).stores({ families: 'family_id, name, updated_at, *card_ids' });

  // v8 : journal des tirages (statistiques par rareté), une ligne par carte tirée.
  db.version(8).stores({ pulls: 'pull_id, rarity, pulled_at' });

  // v9 : suppression de listings. Une carte mise en vente quitte la collection et revient, invendue,
  // avec un nouvel id (la resynchronisation la rattrape) ; rien ne clôturait les ventes, le statut était faux.
  db.version(9).stores({ listings: null });

  // v10 : cartes des amis (propriétaires, refus d'échange, « non échangeable »).
  db.version(10).stores({ friend_cards: '[friend_id+card_id], card_id' });
  return db;
}

export const db = createDb();
