<script lang="ts">
  import RarityPill from './RarityPill.svelte';
  import { onDestroy, onMount } from 'svelte';
  import { badgeView, formatW } from '@/lib/prices/display';
  import {
    bidAmountFor,
    bidBlocker,
    bidStatus,
    currentPrice,
    formatRemaining,
    priceKey,
    remainingMs,
    sortBids,
    type BidBlocker,
    type MyBid,
  } from '@/lib/market/myBids';
  import { MyBidsState } from './myBids.svelte';

  let { onClose }: { onClose: () => void } = $props();

  // « Mes enchères » de l'ancienne extension (features/my-bids.js), en fenêtre depuis /collection :
  // ni son, ni page dédiée ; relecture seulement pendant que la fenêtre est ouverte.
  const store = new MyBidsState();

  onMount(() => {
    store.start();
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  onDestroy(() => store.destroy());

  const number = new Intl.NumberFormat('fr-FR');
  const clock = (ms: number) => new Date(ms).toLocaleTimeString('fr-FR');

  const sorted = $derived(sortBids(store.bids, store.now));
  const active = $derived(sorted.filter((b) => remainingMs(b, store.now) > 0).length);

  const subtitle = $derived.by(() => {
    if (store.isPaused) {
      return `Limite du site atteinte : actualisation en pause jusqu’à ${clock(store.pausedUntil!)} (encore ${formatRemaining(store.pausedUntil! - store.now)}).`;
    }
    if (store.error) return store.error;
    if (!store.loaded) return 'Chargement…';
    const parts = [`${active} en cours`, `actualisé à ${clock(store.updatedAt)}`];
    if (store.autoStopped) parts.push('actualisation automatique arrêtée');
    return parts.join(' • ');
  });

  const blockerTitle: Record<BidBlocker, string> = {
    pending: 'Mise en cours…',
    ended: 'Enchère terminée',
    leading: 'Tu es déjà en tête',
    balance: 'Solde insuffisant',
  };

  function rowView(bid: MyBid) {
    const remaining = remainingMs(bid, store.now);
    const amount = bidAmountFor(bid, store.minHints[bid.id]);
    const blocker = bidBlocker(bid, {
      now: store.now,
      userId: store.userId,
      pending: !!store.pending[bid.id],
      balance: store.balance,
      amount,
    });
    const price = bid.card_id && bid.rarity ? store.prices[priceKey(bid.card_id, bid.rarity)] : undefined;
    const badge = bid.card_id
      ? badgeView({ card_id: bid.card_id, price: price?.price ?? null, pending: price?.pending ?? true }, store.now)
      : null;
    return { remaining, amount, blocker, status: bidStatus(bid, store.userId), badge };
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="wm-modal-overlay wm-ranking-overlay" onclick={(event) => event.target === event.currentTarget && onClose()}>
  <div class="wm-modal wm-ranking-modal wm-bids-modal" role="dialog" aria-modal="true" aria-label="Mes enchères">
    <div class="wm-ranking-header">
      <div>
        <h2>Mes enchères</h2>
        <p class="wm-bids-sub" class:is-error={!!store.error && !store.isPaused} class:is-paused={store.isPaused}>{subtitle}</p>
      </div>
      <div class="wm-bids-controls">
        {#if store.balance !== null}
          <span class="wm-bids-balance" title="Solde de WikiBidous">Solde : {formatW(store.balance)}</span>
        {/if}
        <button
          type="button"
          class="wm-tool-button wm-bids-refresh"
          disabled={store.loading || store.isPaused}
          title={store.isPaused ? 'Limite du site atteinte : attends la fin de la pause' : 'Relire la liste des enchères'}
          onclick={() => store.refresh(true)}
        >
          {store.loading ? 'Lecture…' : 'Actualiser'}
        </button>
        <button type="button" class="wm-ranking-close" aria-label="Fermer" onclick={onClose}>×</button>
      </div>
    </div>

    <ul class="wm-ranking-list wm-bids-list">
      {#each sorted as bid (bid.id)}
        {@const view = rowView(bid)}
        <li class="wm-bids-row" class:is-ended={view.remaining <= 0} class:is-urgent={view.remaining > 0 && view.remaining <= 60_000}>
          <div class="wm-ranking-thumb">
            {#if bid.image_url}<img src={bid.image_url} alt="" loading="lazy" />{/if}
          </div>
          <div class="wm-bids-info">
            <a class="wm-bids-card" href={`/marketplace/${encodeURIComponent(bid.id)}`} title={bid.name}>{bid.name}</a>
            <div class="wm-bids-meta">
              {#if bid.rarity}<RarityPill rarity={bid.rarity} />{/if}
              {#if bid.owned === true}
                <span class="wm-bids-badge is-owned" title="Tu possèdes déjà cette carte">Possédée</span>
              {/if}
              {#if view.status === 'leading'}
                <span class="wm-bids-badge is-leading">En tête</span>
              {:else if view.status === 'outbid'}
                <span class="wm-bids-badge is-outbid">Dépassée</span>
              {/if}
              {#if view.badge}
                <span
                  class="wm-price-badge wm-bids-average"
                  data-variant={view.badge.variant}
                  data-single-sale={view.badge.singleSale ? '' : undefined}
                  title={view.badge.title}>{view.badge.text}</span
                >
              {/if}
            </div>
          </div>
          <span class="wm-bids-price" title="Prix actuel">{formatW(currentPrice(bid))}</span>
          <span class="wm-bids-countdown" title={bid.end_at ? `Fin : ${new Date(bid.end_at).toLocaleString('fr-FR')}` : undefined}>
            {formatRemaining(view.remaining)}
          </span>
          <button
            type="button"
            class="wm-tool-button wm-bids-bid"
            disabled={view.blocker !== null}
            title={view.blocker ? blockerTitle[view.blocker] : `Miser ${formatW(view.amount)}`}
            aria-label={`Miser ${formatW(view.amount)} sur ${bid.name}`}
            onclick={() => store.bid(bid.id)}
          >
            {store.pending[bid.id] ? '…' : `Miser ${number.format(view.amount)}`}
          </button>
          {#if store.rowErrors[bid.id]}
            <div class="wm-bids-row-error" role="alert">{store.rowErrors[bid.id]}</div>
          {/if}
        </li>
      {/each}
    </ul>
    {#if store.loaded && !sorted.length}
      <p class="wm-bids-empty">Tu n’es en lice sur aucune enchère.</p>
    {/if}
  </div>
</div>
