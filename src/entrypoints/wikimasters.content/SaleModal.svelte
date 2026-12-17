<script lang="ts">
  import RarityPill from './RarityPill.svelte';
  import { onMount } from 'svelte';
  import { browser } from 'wxt/browser';
  import { sellRow, type SellButtonState, type SellOptions } from './selling';
  import type { SaleFilter, SaleOpened, SaleRow, SaleSummary, SaleTagOption } from '@/lib/market/sale';
  import { UNTAGGED } from '@/lib/market/sale';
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

  /** Cartes reçues du service worker, page après page (50 à la fois). */
  let rows = $state<SaleRow[]>([]);
  let summary = $state<SaleSummary | null>(null);
  let pricesQueued = $state(0);
  /** Liste gardée par le service worker, pour lire les pages suivantes. */
  let session: string | null = null;
  let loadingMore = false;
  let loadError = $state<string | null>(null);
  let loading = $state(false);
  let price = $state('10');
  /** Durée par défaut : 1 h (10 min dans le legacy). */
  let duration = $state('60');
  /** Filtres choisis ; ils ne partent au service worker qu'au clic sur « Charger ». */
  let starredOnly = $state(false);
  let tagFilter = $state('');
  /** Filtres des données affichées. */
  let applied = $state<SaleFilter>({ tag: '', starredOnly: false });
  let tagOptions = $state<SaleTagOption[]>([]);

  let buttons = $state<Record<string, SellButtonState>>({});
  let confirm = $state<{ row: SaleRow; copy_id: string; stale: string[] } | null>(null);

  const send = async <T,>(request: Request): Promise<T> => {
    const res = (await browser.runtime.sendMessage(request)) as Response<T>;
    if (!res?.ok) throw new Error(res?.error ?? 'Extension indisponible.');
    return res.data;
  };

  /** Les données sont lues à la demande : le filtre choisi avant sert à ne lire et n'envoyer que les cartes voulues. */
  async function load() {
    if (loading) return;
    loading = true;
    loadError = null;
    const filter: SaleFilter = { tag: tagFilter, starredOnly };
    try {
      const d = await send<SaleOpened>({ type: 'sale:data', filter });
      session = d.session;
      rows = d.rows;
      summary = d.summary;
      pricesQueued = d.pricesQueued;
      applied = filter;
    } catch (err) {
      loadError = err instanceof Error ? err.message : String(err);
    } finally {
      loading = false;
    }
  }

  /** Page suivante, quand le bas de la liste approche. */
  async function loadMore() {
    if (!session || !summary || loadingMore || rows.length >= summary.visible) return;
    loadingMore = true;
    const current = session;
    try {
      const page = await send<SaleRow[] | null>({ type: 'sale:page', session: current, offset: rows.length });
      if (current !== session) return;
      if (page === null) {
        loadError = 'La liste a expiré : clique sur « Recharger ».';
        session = null;
      } else rows.push(...page);
    } catch (err) {
      loadError = err instanceof Error ? err.message : String(err);
    } finally {
      loadingMore = false;
    }
  }

  onMount(() => {
    send<SaleTagOption[]>({ type: 'sale:tags' })
      .then((options) => (tagOptions = options))
      .catch((err) => (loadError = err instanceof Error ? err.message : String(err)));
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && !confirm && onClose();
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (session) void send({ type: 'sale:close', session }).catch(() => {});
    };
  });

  const tags = $derived([...tagOptions].sort((a, b) => a.name.localeCompare(b.name, 'fr')));
  const filterActive = $derived(applied.starredOnly || applied.tag !== '');
  /** Filtres changés depuis le dernier chargement. */
  const filtersChanged = $derived(Boolean(summary) && (tagFilter !== applied.tag || starredOnly !== applied.starredOnly));
  // La liste arrive déjà filtrée. Sans filtre : le classement ; avec un filtre : toutes les cartes, y compris sans prix.
  const filterCount = $derived.by(() => {
    if (!filterActive || !summary) return '';
    const unpriced = summary.visible - summary.ranked;
    return `${summary.visible} carte${summary.visible > 1 ? 's' : ''}${unpriced > 0 ? ` • ${unpriced} sans prix chargé` : ''}`;
  });
  const saleValid = $derived(Number(price) > 0 && Number(duration) > 0);

  // Chaque nouveau chargement remet la liste en haut.
  let list: HTMLDivElement | undefined = $state();
  $effect(() => {
    void summary;
    if (list) list.scrollTop = 0;
  });

  let sentinel: HTMLDivElement | undefined = $state();
  $effect(() => {
    if (!sentinel || !list) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore();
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
          {#if loading}
            Chargement…
          {:else if summary}
            {summary.ranked} cartes avec un prix • {summary.priced} avec un prix moyen{pricesQueued
              ? ` • ${pricesQueued} prix en cours de chargement`
              : ''}
          {:else if loadError}
            {loadError}
          {:else if loading}
            Chargement…
          {:else}
            Choisis les filtres, puis clique sur « Charger ».
          {/if}
        </p>
      </div>
      <button type="button" class="wm-ranking-close" aria-label="Fermer" onclick={onClose}>×</button>
    </div>

    {#if summary && summary.ranked < summary.all}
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
      <select class="wm-ranking-filter-tag" aria-label="Filtrer par étiquette" bind:value={tagFilter}>
        <option value="">Toutes les étiquettes</option>
        <option value={UNTAGGED}>Sans étiquette</option>
        {#each tags as tag (tag.tag_id)}
          <option value={tag.tag_id}>{tag.name} ({tag.copies})</option>
        {/each}
      </select>
      <button
        type="button"
        class={filtersChanged || !summary ? 'wm-tool-button' : 'wm-tool-button wm-secondary-button'}
        disabled={loading}
        onclick={() => void load()}
      >
        {loading ? 'Chargement…' : summary ? 'Recharger' : 'Charger'}
      </button>
      <span class="wm-ranking-filter-count">{filtersChanged ? 'Filtres modifiés : recharge pour les appliquer.' : filterCount}</span>
    </div>

    <div class="wm-ranking-list" bind:this={list}>
      {#if summary && !summary.visible}
        <div class="wm-ranking-empty">
          {filterActive
            ? 'Aucune carte ne correspond à ces filtres.'
            : 'Aucune carte dans l’extension : charge la collection depuis la barre, puis réessaie.'}
        </div>
      {/if}
      {#each rows as row (row.card_id)}
        {@const rank = row.rank ?? undefined}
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
      {#if summary && rows.length < summary.visible}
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
