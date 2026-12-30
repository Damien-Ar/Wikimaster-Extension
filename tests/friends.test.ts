import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readWishlistPage } from '../src/lib/cards/catalog';
import { createFamily, addCardsToFamily, getFamilyDetail, listMissingCards, setFamilyMaxPrice } from '../src/lib/families/families';
import { isTooExpensive } from '../src/lib/families/market';
import { applyImport, exportFromDb, parseFamilyFile } from '../src/lib/families/transfer';
import { createDb, type WikiMasterDB } from '../src/lib/db/db';
import { friendsByCard, missingGroup, parseFriendOwners, recordFriendOwners, recordRefusals, setFriendMark } from '../src/lib/friends/friends';
import { parseTrades } from '../src/lib/trades/trades';
import fixture from './fixtures/wishlist-page.json';

let db: WikiMasterDB;
let n = 0;
beforeEach(() => {
  db = createDb(`friends-${n++}`);
});
afterEach(() => db.delete());

const trade = (status: string, updated_at: string, initiator = 'moi') =>
  parseTrades(
    {
      trades: [
        {
          id: `t-${status}-${updated_at}`,
          status,
          updated_at,
          initiator_id: initiator,
          recipient_id: 'friend-1',
          initiator_wikibidous: 0,
          recipient_wikibidous: 0,
          recipient: { id: 'friend-1', username: 'ami' },
          items: [{ card_id: 'card-ur-1', offered_by: 'friend-1', snapshot_rarity: 'L', card: { wikipedia_title: 'Carte' } }],
        },
      ],
    },
    0,
  ).trades;

const friend = async () => (await friendsByCard(db, ['card-ur-1'])).get('card-ur-1')?.[0];
const own = () => recordFriendOwners(db, ['card-ur-1'], parseFriendOwners(fixture)!);

describe('cartes des amis', () => {
  it('lit friendOwners, et ne sait rien sans ce champ', () => {
    expect(parseFriendOwners(fixture)).toEqual({ 'card-ur-1': [{ friend_id: 'friend-1', username: 'ami', rarities: ['PC'] }] });
    expect(parseFriendOwners({ cards: [] })).toBeNull();
  });

  it('note le refus de ma proposition, seulement si je l’ai lancée et qu’elle est refusée', async () => {
    await own();
    await recordRefusals(db, [...trade('pending', '2026-12-01T00:00:00Z'), ...trade('declined', '2026-12-01T00:00:00Z', 'autre')], 'moi');
    expect((await friend())?.mark).toBeNull();
    await recordRefusals(db, trade('declined', '2026-12-02T00:00:00Z'), 'moi');
    expect(await friend()).toMatchObject({ mark: 'refused', marked_at: Date.parse('2026-12-02T00:00:00Z') });
  });

  it('un démarquage tient, seul un refus plus récent remarque', async () => {
    await own();
    await recordRefusals(db, trade('declined', '2026-12-02T00:00:00Z'), 'moi');
    await setFriendMark(db, 'friend-1', 'card-ur-1', null, Date.parse('2026-12-03T00:00:00Z'));
    await recordRefusals(db, trade('declined', '2026-12-02T00:00:00Z'), 'moi');
    expect((await friend())?.mark).toBeNull();
    await recordRefusals(db, trade('declined', '2026-12-04T00:00:00Z'), 'moi');
    expect((await friend())?.mark).toBe('refused');
  });

  it('« non échangeable » n’est pas remplacé par un refus', async () => {
    await own();
    await setFriendMark(db, 'friend-1', 'card-ur-1', 'unavailable', 0);
    await recordRefusals(db, trade('declined', '2026-12-04T00:00:00Z'), 'moi');
    expect((await friend())?.mark).toBe('unavailable');
  });

  it('un ami qui n’a plus la carte disparaît, sa marque revient avec elle', async () => {
    await own();
    await setFriendMark(db, 'friend-1', 'card-ur-1', 'unavailable');
    await recordFriendOwners(db, ['card-ur-1'], {});
    expect(await friend()).toBeUndefined();
    await own();
    expect((await friend())?.mark).toBe('unavailable');
  });
});

describe('catégories du marché', () => {
  const view = (mark: 'refused' | 'unavailable' | null) => ({ friend_id: 'f', username: 'ami', rarities: [], mark, marked_at: null });

  it('un ami disponible passe avant le marché, un ami marqué ne compte pas', () => {
    expect(missingGroup([view(null)], 3)).toBe('friends');
    expect(missingGroup([view('refused')], 3)).toBe('market');
    expect(missingGroup([view('unavailable')], 0)).toBe('none');
    expect(missingGroup([], 0)).toBe('none');
    expect(missingGroup([], 0, 2)).toBe('expensive');
    expect(missingGroup([], 1, 2)).toBe('market');
    expect(missingGroup([view(null)], 0, 2)).toBe('friends');
  });
});

describe('de la liste de souhaits à la famille', () => {
  it('les amis lus sur le site arrivent sur la carte manquante', async () => {
    const id = '16d0e5a2-3aff-4c28-889d-85d107a6df85';
    const json = {
      cards: [{ id, wikipedia_title: 'Carte', rarity: 'PC' }],
      searchHasMore: false,
      friendOwners: {
        [id]: [
          { id: '0de1e6c2-bf36-4a7e-8ebb-10cc46a7621f', username: 'ami-1', rarities: ['PC'] },
          { id: 'fadb8768-8f15-4964-966f-3e318d141e9b', username: 'ami-2', rarities: ['PC'] },
        ],
      },
    };
    await readWishlistPage(db, 0, { fetchImpl: async () => new Response(JSON.stringify(json)) });
    const family = await createFamily(db, 'Test');
    await addCardsToFamily(db, family.family_id, [id]);
    const detail = await getFamilyDetail(db, family.family_id);
    expect(detail?.cards[0]?.friends.map((f) => f.username)).toEqual(['ami-1', 'ami-2']);
    expect((await listMissingCards(db))[0]?.friends).toHaveLength(2);
  });
});

describe('prix maximum', () => {
  it('replie au-dessus du maximum, sauf enchère du joueur ou prix inconnu', () => {
    expect(isTooExpensive({ price: 501 }, 500, null)).toBe(true);
    expect(isTooExpensive({ price: 500 }, 500, null)).toBe(false);
    expect(isTooExpensive({ price: 900 }, 500, 'outbid')).toBe(false);
    expect(isTooExpensive({ price: null }, 500, null)).toBe(false);
    expect(isTooExpensive({ price: 900 }, null, null)).toBe(false);
  });

  it('prend le maximum le plus élevé entre familles, ou aucun si l’une n’en a pas', async () => {
    await db.cards.bulkPut(['a', 'b'].map((card_id) => ({ card_id, name: card_id, rarity: 'C' as const, image_url: null, hide_image: false, wikipedia_url: null, category: null, atk: null, def: null, updated_at: 0 })));
    const [x, y, z] = [await createFamily(db, 'X'), await createFamily(db, 'Y'), await createFamily(db, 'Z')];
    await addCardsToFamily(db, x.family_id, ['a', 'b']);
    await addCardsToFamily(db, y.family_id, ['a', 'b']);
    await addCardsToFamily(db, z.family_id, ['b']);
    await setFamilyMaxPrice(db, x.family_id, 100);
    await setFamilyMaxPrice(db, y.family_id, 300);
    expect((await listMissingCards(db)).map((c) => c.max_price)).toEqual([300, null]);
    expect((await getFamilyDetail(db, x.family_id))?.cards[0]?.max_price).toBe(100);
  });

  it('suit l’export ; absent à l’import, il est effacé en écrasant', async () => {
    const family = await createFamily(db, 'X');
    await setFamilyMaxPrice(db, family.family_id, 250);
    const [entry] = await exportFromDb(db, [family.family_id]);
    expect(entry?.max_price).toBe(250);
    expect(parseFamilyFile(JSON.stringify([entry]))[0]?.max_price).toBe(250);
    await applyImport(db, parseFamilyFile(JSON.stringify([{ id: family.family_id, cards: [] }])), { 0: 'overwrite' });
    expect((await db.families.get(family.family_id))?.max_price ?? null).toBeNull();
  });
});
