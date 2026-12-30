import { z } from 'zod';
import type { WikiMasterDB } from '../db/db';
import { friendCardSchema, raritySchema, type FriendCard, type FriendMark, type Rarity } from '../db/schemas';
import type { Trade } from '../trades/trades';

/**
 * Cartes des amis (table friend_cards, une ligne par couple ami + carte) :
 * - qui possède quoi, d'après friendOwners de la liste de souhaits du site ;
 * - la marque « a refusé » (tirée des échanges refusés, ou posée à la main) ou « non échangeable » (à la main).
 */

export type FriendOwner = { friend_id: string; username: string; rarities: Rarity[] };

/** Ami qui possède une carte, tel qu'affiché sur les cartes manquantes. */
export type FriendView = FriendOwner & { mark: FriendMark | null; marked_at: number | null };

const ownerSchema = z.object({
  id: z.string().min(1),
  username: z.string().catch(''),
  rarities: z.array(z.unknown()).catch([]),
});

/**
 * friendOwners d'une réponse de /api/cards : { card_id: [{ id, username, rarities }] }.
 * Null si le champ est absent : on ne sait alors rien, les propriétaires connus sont gardés.
 */
export function parseFriendOwners(json: unknown): Record<string, FriendOwner[]> | null {
  const raw = (json as { friendOwners?: unknown } | null)?.friendOwners;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const owners: Record<string, FriendOwner[]> = {};
  for (const [cardId, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    owners[cardId] = list.flatMap((entry) => {
      const parsed = ownerSchema.safeParse(entry);
      if (!parsed.success) return [];
      const rarities = parsed.data.rarities.flatMap((r) => {
        const rarity = raritySchema.safeParse(r);
        return rarity.success ? [rarity.data] : [];
      });
      return [{ friend_id: parsed.data.id, username: parsed.data.username || 'Ami', rarities }];
    });
  }
  return owners;
}

const unmarked = (friend_id: string, card_id: string, username: string): FriendCard => ({
  friend_id,
  card_id,
  username,
  rarities: [],
  owns: true,
  mark: null,
  decided_at: null,
});

/**
 * Remplace les propriétaires des cartes lues (cardIds : toutes les cartes de la page). Un ami qui n'a plus une carte
 * perd sa ligne, sauf si elle porte une marque ou une décision : elle est alors gardée, masquée (owns: false).
 */
export async function recordFriendOwners(
  db: WikiMasterDB,
  cardIds: readonly string[],
  owners: Record<string, FriendOwner[]>,
): Promise<void> {
  if (!cardIds.length) return;
  await db.transaction('rw', db.friend_cards, async () => {
    const old = await db.friend_cards.where('card_id').anyOf([...cardIds]).toArray();
    const rows = new Map(old.map((row) => [`${row.friend_id}|${row.card_id}`, { ...row, owns: false }]));
    for (const card_id of cardIds) {
      for (const { friend_id, username, rarities } of owners[card_id] ?? []) {
        const key = `${friend_id}|${card_id}`;
        const row = rows.get(key) ?? unmarked(friend_id, card_id, username);
        rows.set(key, { ...row, username, rarities, owns: true });
      }
    }
    const all = [...rows.values()];
    const useless = all.filter((row) => !row.owns && row.decided_at === null);
    await db.friend_cards.bulkDelete(useless.map((row) => [row.friend_id, row.card_id] as [string, string]));
    await db.friend_cards.bulkPut(all.filter((row) => !useless.includes(row)).map((row) => friendCardSchema.parse(row)));
  });
}

/**
 * Note les refus des propositions du joueur : échange « declined » lancé par lui, cartes du côté de l'ami.
 * Un refus antérieur à la dernière décision sur le couple (démarquage compris) est ignoré,
 * et « non échangeable », posé à la main, n'est jamais remplacé. Renvoie le nombre de marques posées.
 */
export async function recordRefusals(db: WikiMasterDB, trades: readonly Trade[], userId: string): Promise<number> {
  const refused = trades.filter((t) => t.status === 'declined' && t.updated_at !== null && t.initiator.user_id === userId);
  if (!refused.length) return 0;
  return db.transaction('rw', db.friend_cards, async () => {
    let marked = 0;
    for (const trade of refused) {
      const { user_id: friend_id, username, items } = trade.recipient;
      for (const card_id of new Set(items.map((i) => i.card_id))) {
        const row = (await db.friend_cards.get([friend_id, card_id])) ?? unmarked(friend_id, card_id, username);
        const at = trade.updated_at!;
        if (row.mark === 'unavailable' || (row.decided_at !== null && at <= row.decided_at)) continue;
        await db.friend_cards.put(friendCardSchema.parse({ ...row, mark: 'refused', decided_at: at }));
        marked += 1;
      }
    }
    return marked;
  });
}

/** Marque ou démarque (null) à la main. La date retenue empêche un refus plus ancien de revenir. */
export async function setFriendMark(
  db: WikiMasterDB,
  friendId: string,
  cardId: string,
  mark: FriendMark | null,
  now = Date.now(),
): Promise<void> {
  const row = await db.friend_cards.get([friendId, cardId]);
  if (!row) throw new Error('Cet ami n’est plus connu pour cette carte.');
  await db.friend_cards.put(friendCardSchema.parse({ ...row, mark, decided_at: now }));
}

/** Amis qui possèdent chacune de ces cartes, triés par nom : ceux sans marque d'abord. */
export async function friendsByCard(db: WikiMasterDB, cardIds: readonly string[]): Promise<Map<string, FriendView[]>> {
  const byCard = new Map<string, FriendView[]>();
  if (!cardIds.length) return byCard;
  const rows = await db.friend_cards.where('card_id').anyOf([...new Set(cardIds)]).toArray();
  rows.sort((a, b) => Number(a.mark !== null) - Number(b.mark !== null) || a.username.localeCompare(b.username, 'fr'));
  for (const { card_id, friend_id, username, rarities, owns, mark, decided_at } of rows) {
    if (!owns) continue;
    const list = byCard.get(card_id) ?? [];
    list.push({ friend_id, username, rarities, mark, marked_at: mark === null ? null : decided_at });
    byCard.set(card_id, list);
  }
  return byCard;
}

/** Amis sans marque : ceux à qui on peut demander la carte. */
export const availableFriends = (friends: readonly FriendView[]) => friends.filter((f) => f.mark === null);
/** Amis qui ne veulent pas échanger la carte (refus ou « non échangeable »). */
export const unwillingFriends = (friends: readonly FriendView[]) => friends.filter((f) => f.mark !== null);

export type MissingGroup = 'market' | 'friends' | 'expensive' | 'none';

/**
 * Catégorie d'une carte manquante dans le panneau du marché. Une carte n'en a qu'une : un ami disponible passe avant
 * les annonces ; un ami marqué ne compte pas. visible : annonces dans le prix maximum (ou où le joueur participe) ;
 * expensive : annonces repliées. « none » comprend les cartes pas encore recherchées.
 */
export function missingGroup(friends: readonly FriendView[], visible: number, expensive = 0): MissingGroup {
  if (availableFriends(friends).length) return 'friends';
  if (visible) return 'market';
  return expensive ? 'expensive' : 'none';
}
