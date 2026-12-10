<script lang="ts">
  import RarityPill from './RarityPill.svelte';
  import { onMount } from 'svelte';
  import { browser } from 'wxt/browser';
  import { sellRow, type SellButtonState, type SellOptions } from './selling';
  import type { SaleData, SaleRow } from '@/lib/market/sale';
  import { priceDetail, priceFlags } from '@/lib/prices/display';
  import type { Request, Response } from '@/lib/messages';

  let { onClose }: { onClose: () => void } = $props();

  // Reprise de la fenêtre « Cartes les plus chères » de l'ancienne extension (features/ranking.js).
  // Durées du site (24 h n'existe pas, contrairement au legacy).
  const DURATIONS: [number, string][] = [
    [10, '10 min'],
    [30, '30 min'],
    [60, '1 h'],
    [180, '3 h'],
    [360, '6 h'],
    [720, '12 h'],
  ];
  const PAGE_SIZE = 50;
  const UNTAGGED = '__untagged__';

  let data = $state<SaleData | null>(null);
  let loadError = $state<string | null>(null);
  let price = $state('10');
  /** Durée par défaut : 1 h (10 min dans le legacy). */
  let duration = $state('60');
  let starredOnly = $state(false);
  let tagFilter = $state('');
  let shown = $state(PAGE_SIZE);

  let buttons = $state<Record<string, SellButtonState>>({});
  let confirm = $state<{ row: SaleRow; copy_id: string; stale: string[] } | null>(null);

  const send = async <T,>(request: Request): Promise<T> => {
    const res = (await browser.runtime.sendMessage(request)) as Response<T>;
    if (!res?.ok) throw new Error(res?.error ?? 'Extension indisponible.');
    return res.data;
  };

  onMount(() => {
    send<SaleData>({ type: 'sale:data' })
      .then((d) => (data = d))
      .catch((err) => (loadError = err instanceof Error ? err.message : String(err)));
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && !confirm && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const rows = $derived(data?.rows ?? []);
  const ranked = $derived(rows.filter((r) => r.priced));
  const rankOf = $derived(new Map(ranked.map((r, i) => [r.card_id, i])));
  const pricedCount = $derived(ranked.filter((r) => r.average !== null).length);
  const tags = $derived(
    [...(data?.tags ?? [])].filter((t) => t.cardCount > 0).sort((a, b) => a.name.localeCompare(b.name, 'fr')),
  );
  const filterActive = $derived(starredOnly || tagFilter !== '');
  const visible = $derived.by(() => {
    // Sans filtre : le classement. Avec un filtre : toutes les cartes possédées, y compris sans prix.
    let pool = filterActive ? rows : ranked;
    if (tagFilter === UNTAGGED) pool = pool.filter((r) => r.tags.length === 0);
    else if (tagFilter) pool = pool.filter((r) => r.tags.some((t) => t.tag_id === tagFilter));
    if (starredOnly) pool = pool.filter((r) => r.starred);
    return pool;
  });
  const filterCount = $derived.by(() => {
    if (!filterActive) return '';
    const unpriced = visible.filter((r) => !r.priced).length;
    return `${visible.length} carte${visible.length > 1 ? 's' : ''}${unpriced ? ` • ${unpriced} sans prix chargé` : ''}`;
  });
  const saleValid = $derived(Number(price) > 0 && Number(duration) > 0);

  // Le défilement remet la liste en haut et repart des 50 premières à chaque changement de filtre.
  let list: HTMLDivElement | undefined = $state();
  $effect(() => {
    void starredOnly;
    void tagFilter;
    shown = PAGE_SIZE;
    if (list) list.scrollTop = 0;
  });

  let sentinel: HTMLDivElement | undefined = $state();
  $effect(() => {
    if (!sentinel || !list) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) shown += PAGE_SIZE;
      },
      { root: list, rootMargin: '250px 0px', threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  });

  /** Date d'ouverture de la fenêtre : référence des indicateurs ⏳ et « une seule vente ». */
  const now = Date.now();
  const formatW = (n: number) => `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n)} W`;

  async function sell(row: SaleRow, options: SellOptions = {}) {
    const { removed } = await sellRow(
      row,
      Number(price),
      Number(duration),
      options,
      (state) => {
        if (state) buttons[row.card_id] = state;
        else delete buttons[row.card_id];
      },
      (copy_id, stale) => (confirm = { row, copy_id, stale }),
    );
    if (removed.length) row.copies = row.copies.filter((c) => !removed.includes(c.copy_id));
  }

  function answerStarred(confirmed: boolean) {
    const pending = confirm;
    confirm = null;
    if (!pending) return;
    if (!confirmed) {
      delete buttons[pending.row.card_id];
      return;
    }
    void sell(pending.row, { allowStarred: true, copy_id: pending.copy_id, stale: pending.stale });
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="wm-modal-overlay wm-ranking-overlay" onclick={(event) => event.target === event.currentTarget && onClose()}>
  <div class="wm-modal wm-ranking-modal wm-ranking-sales-enabled" role="dialog" aria-modal="true">
    <div class="wm-ranking-header">
      <div>
        <h2>Cartes les plus chères</h2>
        <p>
          {#if data}
            {ranked.length} cartes avec un prix • {pricedCount} avec un prix moyen{data.pricesQueued
              ? ` • ${data.pricesQueued} prix en cours de chargement`
              : ''}
          {:else if loadError}
            {loadError}
          {:else}
            Chargement…
          {/if}
        </p>
      </div>
      <button type="button" class="wm-ranking-close" aria-label="Fermer" onclick={onClose}>×</button>
    </div>

    {#if data && ranked.length < rows.length}
      <div class="wm-ranking-cache-notice">
        <strong>Classement partiel</strong>
        <span>
          Tous les prix ne sont pas encore chargés : les cartes sans prix n’apparaissent qu’avec un filtre. Ils se chargent
          en arrière-plan ; rouvre la fenêtre pour les voir.
        </span>
      </div>
    {/if}

    <div class="wm-ranking-sale-controls">
      <label class="wm-ranking-sale-field">
        <span>Prix de mise en vente</span>
        <input type="number" min="1" step="1" inputmode="decimal" bind:value={price} />
      </label>
      <label class="wm-ranking-sale-field">
        <span>Durée</span>
        <select bind:value={duration}>
          {#each DURATIONS as [value, label] (value)}
            <option value={String(value)}>{label}</option>
          {/each}
        </select>
      </label>
      <div class="wm-ranking-sale-hint">Chaque bouton utilise ces deux valeurs.</div>
    </div>

    <div class="wm-ranking-filters">
      <label class="wm-ranking-filter-starred">
        <input type="checkbox" bind:checked={starredOnly} />
        <span>★ Favoris uniquement</span>
      </label>
      <select class="wm-ranking-filter-tag" aria-label="Filtrer par étiquette" bind:value={tagFilter} hidden={!tags.length}>
        <option value="">Toutes les étiquettes</option>
        <option value={UNTAGGED}>Sans étiquette</option>
        {#each tags as tag (tag.tag_id)}
          <option value={tag.tag_id}>{tag.name} ({tag.cardCount})</option>
        {/each}
      </select>
      <span class="wm-ranking-filter-count">{filterCount}</span>
    </div>

    <div class="wm-ranking-list" bind:this={list}>
      {#if data && !visible.length}
        <div class="wm-ranking-empty">
          {rows.length
            ? 'Aucune carte ne correspond à ces filtres.'
            : 'Aucune carte dans l’extension : charge la collection depuis la barre, puis réessaie.'}
        </div>
      {/if}
      {#each visible.slice(0, shown) as row (row.card_id)}
        {@const rank = rankOf.get(row.card_id)}
        {@const button = buttons[row.card_id]}
        {@const flags = row.price && row.average !== null ? priceFlags(row.price, now) : null}
        <div class="wm-ranking-row" class:wm-ranking-row-unowned={button?.unowned}>
          <div class="wm-ranking-rank" title={rank === undefined ? 'Carte absente du classement' : undefined}>
            {rank === undefined ? '—' : rank + 1}
          </div>
          <div class="wm-ranking-thumb">
            {#if row.image_url}<img src={row.image_url} alt="" loading="lazy" />{/if}
          </div>
          <div class="wm-ranking-info">
            <div class="wm-ranking-title">
              {#if row.starred}<span class="wm-ranking-star" title="Carte en favori">★</span>{/if}{row.name}
            </div>
            <div class="wm-ranking-meta">
              <RarityPill rarity={row.rarity} />
              {#if row.count > 1}
                <span class="wm-ranking-count" title={`${row.count} exemplaires possédés`}>×{row.count}</span>
              {/if}
              {#each row.tags as tag (tag.tag_id)}
                <span class="wm-ranking-tag">
                  {#if /^#[0-9a-f]{3,8}$/i.test(tag.color ?? '')}
                    <span class="wm-ranking-tag-dot" style:background={tag.color}></span>
                  {/if}{tag.name}
                </span>
              {/each}
            </div>
          </div>
          <div
            class="wm-ranking-price"
            class:wm-ranking-price-empty={row.average === null}
            data-single-sale={flags?.singleSale ? '' : undefined}
            title={row.price && row.average !== null ? priceDetail(row.price, now) : undefined}
          >
            {row.average === null ? '—' : `${formatW(row.average)}${flags?.stale ? ' ⏳' : ''}`}
          </div>
          <button
            type="button"
            class="wm-tool-button wm-ranking-sell-button"
            data-state={button?.state}
            title={button?.title}
            disabled={button?.state === 'pending' || button?.state === 'success' || !saleValid}
            onclick={() => sell(row)}
          >
            {button?.label ?? 'Mettre en vente'}
          </button>
        </div>
      {/each}
      {#if shown < visible.length}
        <div class="wm-ranking-sentinel" bind:this={sentinel}></div>
      {/if}
    </div>
  </div>
</div>

{#if confirm}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="wm-modal-overlay" onclick={(event) => event.target === event.currentTarget && answerStarred(false)}>
    <div class="wm-modal wm-confirm-modal" role="alertdialog" aria-modal="true">
      <h2>Vendre ton exemplaire favori ?</h2>
      <p>« {confirm.row.name} » : le seul exemplaire disponible est en favori. Le mettre en vente quand même ?</p>
      <div class="wm-modal-actions">
        <button type="button" class="wm-tool-button wm-secondary-button" onclick={() => answerStarred(false)}>
          Garder la carte
        </button>
        <button type="button" class="wm-tool-button wm-danger-button" onclick={() => answerStarred(true)}>
          Vendre le favori
        </button>
      </div>
    </div>
  </div>
{/if}
