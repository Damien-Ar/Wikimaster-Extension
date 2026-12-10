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
    hasNoBid,
    priceKey,
    remainingMs,
    sortBids,
    type BidBlocker,
    type MyBid,
    type MySale,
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
  // Mes ventes en cours : déjà filtrées (statut actif) ; retri à chaque seconde, comme les mises.
  const sales = $derived(sortBids(store.sales, store.now));
  const activeSales = $derived(sales.filter((s) => remainingMs(s, store.now) > 0).length);

  const subtitle = $derived.by(() => {
    if (store.isPaused) {
      return `Limite du site atteinte : actualisation en pause jusqu’à ${clock(store.pausedUntil!)} (encore ${formatRemaining(store.pausedUntil! - store.now)}).`;
    }
    if (store.error) return store.error;
    if (!store.loaded) return 'Chargement…';
    const parts = [`${active} mise${active > 1 ? 's' : ''} en cours`, `${activeSales} vente${activeSales > 1 ? 's' : ''} en cours`, `actualisé à ${clock(store.updatedAt)}`];
    if (store.autoStopped) parts.push('actualisation automatique arrêtée');
    return parts.join(' • ');
  });

  const blockerTitle: Record<BidBlocker, string> = {
    pending: 'Mise en cours…',
    ended: 'Enchère terminée',
    leading: 'Tu es déjà en tête',
    balance: 'Solde insuffisant',
  };

  /** Badge de prix moyen (clé card_id + rareté de l'exemplaire vendu), même calcul pour mises et ventes. */
  function averageBadge(row: Pick<MyBid, 'card_id' | 'rarity'>) {
    if (!row.card_id) return null;
    const price = row.rarity ? store.prices[priceKey(row.card_id, row.rarity)] : undefined;
    return badgeView({ card_id: row.card_id, price: price?.price ?? null, pending: price?.pending ?? true }, store.now);
  }

  function saleView(sale: MySale) {
    return { remaining: remainingMs(sale, store.now), noBid: hasNoBid(sale), badge: averageBadge(sale) };
  }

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
    return { remaining, amount, blocker, status: bidStatus(bid, store.userId), badge: averageBadge(bid) };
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

    <div class="wm-bids-columns">
      <section class="wm-bids-column" aria-label="Mes mises">
        <h3 class="wm-bids-column-title">Mes mises <span class="wm-bids-count">{sorted.length}</span></h3>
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
      </section>

      <section class="wm-bids-column" aria-label="Mes ventes en cours">
        <h3 class="wm-bids-column-title">Mes ventes en cours <span class="wm-bids-count">{sales.length}</span></h3>
        <ul class="wm-ranking-list wm-bids-list">
          {#each sales as sale (sale.id)}
            {@const view = saleView(sale)}
            <li
              class="wm-bids-row wm-sales-row"
              class:is-ended={view.remaining <= 0}
              class:is-urgent={view.remaining > 0 && view.remaining <= 60_000}
            >
              <div class="wm-ranking-thumb">
                {#if sale.image_url}<img src={sale.image_url} alt="" loading="lazy" />{/if}
              </div>
              <div class="wm-bids-info">
                <a class="wm-bids-card" href={`/marketplace/${encodeURIComponent(sale.id)}`} title={sale.name}>{sale.name}</a>
                <div class="wm-bids-meta">
                  {#if sale.rarity}<RarityPill rarity={sale.rarity} />{/if}
                  {#if view.badge}
                    <span
                      class="wm-price-badge wm-bids-average"
                      data-variant={view.badge.variant}
                      data-single-sale={view.badge.singleSale ? '' : undefined}
                      title={view.badge.title}>{view.badge.text}</span
                    >
                  {/if}
                  {#if sale.bid_count !== null}
                    <span class="wm-sales-detail">{sale.bid_count} mise{sale.bid_count > 1 ? 's' : ''}</span>
                  {/if}
                  {#if sale.leader && !view.noBid}
                    <span class="wm-sales-detail" title="Meilleur enchérisseur">en tête : {sale.leader}</span>
                  {/if}
                </div>
              </div>
              <span class="wm-bids-price" title={view.noBid ? 'Prix de départ' : 'Prix actuel'}>
                {formatW(currentPrice(sale))}
                {#if view.noBid}<small class="wm-sales-nobid">aucune mise</small>{/if}
              </span>
              <span class="wm-bids-countdown" title={sale.end_at ? `Fin : ${new Date(sale.end_at).toLocaleString('fr-FR')}` : undefined}>
                {formatRemaining(view.remaining)}
              </span>
            </li>
          {/each}
        </ul>
        {#if store.loaded && !sales.length}
          <p class="wm-bids-empty">Aucune vente en cours</p>
        {/if}
      </section>
    </div>
  </div>
</div>
