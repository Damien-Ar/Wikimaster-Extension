<script lang="ts">
  import type { FriendMark } from '@/lib/db/schemas';
  import type { FriendView } from '@/lib/friends/friends';
  import { send } from './familiesRoute';

  // Sous une carte manquante : les amis qui la possèdent, et pour chacun la marque (refus, non échangeable).
  let {
    cardId,
    friends,
    onChange,
    note = true,
  }: {
    cardId: string;
    friends: FriendView[];
    /** Exécute l'action puis relit la page. */
    onChange: (run: () => Promise<unknown>) => void;
    /** Signaler « À chercher sur le marché » quand tous sont marqués. */
    note?: boolean;
  } = $props();

  const day = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit' });
  const refusedLabel = (friend: FriendView) =>
    friend.mark === 'refused' && friend.marked_at !== null ? `A refusé le ${day.format(friend.marked_at)}` : 'A refusé';
  const allMarked = $derived(friends.every((f) => f.mark !== null));
</script>

<div class="wm-family-friends">
  {#each friends as friend (friend.friend_id)}
    <label class="wm-family-friend" data-mark={friend.mark ?? ''}>
      <span title={`${friend.username}${friend.rarities.length ? ` (${friend.rarities.join(', ')})` : ''}`}>{friend.username}</span>
      <select
        aria-label={`Échange avec ${friend.username}`}
        value={friend.mark ?? ''}
        onchange={(event) => {
          const mark = (event.currentTarget.value || null) as FriendMark | null;
          onChange(() => send({ type: 'friends:set-mark', friend_id: friend.friend_id, card_id: cardId, mark }));
        }}
      >
        <option value="">L’a</option>
        <option value="refused">{refusedLabel(friend)}</option>
        <option value="unavailable">Non échangeable</option>
      </select>
    </label>
  {/each}
  {#if note && allMarked}
    <span class="wm-family-friends-note">À chercher sur le marché</span>
  {/if}
</div>
