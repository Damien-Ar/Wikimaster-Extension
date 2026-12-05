<script lang="ts">
  import { onMount } from 'svelte';
  import { humanElapsed } from '@/lib/collection/format';
  import { duplicates, refreshDuplicates } from './duplicates.svelte';

  let { onClose }: { onClose: () => void } = $props();

  // Reprise de « Mes doublons » de l'ancienne extension (features/duplicates.js).
  let error = $state<string | null>(null);
  let loaded = $state(false);

  onMount(() => {
    refreshDuplicates()
      .catch((err) => (error = err instanceof Error ? err.message : String(err)))
      .finally(() => (loaded = true));
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const data = $derived(loaded ? duplicates.data : null);
  const formatW = (n: number) => `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n)} W`;
  const s = (n: number) => (n > 1 ? 's' : '');

  const subtitle = $derived.by(() => {
    if (!data) return '';
    const { summary } = data;
    const parts = [`${summary.cards} carte${s(summary.cards)} en double`, `${summary.extra_copies} exemplaire${s(summary.extra_copies)} en trop`];
    if (summary.priced_cards) {
      parts.push(
        `valeur des exemplaires en trop ≈ ${formatW(summary.extra_value)}${summary.priced_cards < summary.cards ? ` (${summary.priced_cards} cartes avec prix)` : ''}`,
      );
    }
    if (data.read_at) parts.push(`collection lue il y a ${humanElapsed(data.read_at, Date.now())}`);
    return parts.join(' • ');
  });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="wm-modal-overlay wm-ranking-overlay" onclick={(event) => event.target === event.currentTarget && onClose()}>
  {#if loaded && (error || !data?.rows.length)}
    <div class="wm-modal wm-confirm-modal" role="dialog" aria-modal="true">
      <h2>{error ? 'Doublons indisponibles' : 'Aucun doublon trouvé'}</h2>
      <p>
        {error ??
          (data?.complete
            ? 'Ta collection ne contient aucune carte possédée en plusieurs exemplaires.'
            : 'Aucun doublon dans les cartes connues. La collection n’a pas encore été lue en entier : utilise « Charger la collection » avec « Toutes » pour la lire complètement, puis réessaie.')}
      </p>
      <div class="wm-modal-actions">
        <button type="button" class="wm-tool-button" onclick={onClose}>Fermer</button>
      </div>
    </div>
  {:else}
    <div class="wm-modal wm-ranking-modal wm-ranking-sales-disabled wm-duplicates-modal" role="dialog" aria-modal="true">
      <div class="wm-ranking-header">
        <div>
          <h2>Mes doublons</h2>
          <p>{data ? subtitle : 'Chargement…'}</p>
        </div>
        <button type="button" class="wm-ranking-close" aria-label="Fermer" onclick={onClose}>×</button>
      </div>

      {#if data && !data.complete}
        <div class="wm-ranking-cache-notice">
          <strong>Liste partielle</strong>
          <span>
            Toute la collection n’a pas encore été lue : seuls les doublons des cartes déjà connues sont affichés. Utilise
            « Charger la collection » avec « Toutes » pour compléter.
          </span>
        </div>
      {/if}

      <div class="wm-ranking-list">
        {#each data?.rows ?? [] as row, index (row.card_id)}
          <div class="wm-ranking-row">
            <div class="wm-ranking-rank">{index + 1}</div>
            <div class="wm-ranking-thumb">
              {#if row.image_url}<img src={row.image_url} alt="" loading="lazy" />{/if}
            </div>
            <div class="wm-ranking-info">
              <div class="wm-ranking-title">
                {#if row.starred}<span class="wm-ranking-star" title="Carte en favori">★</span>{/if}{row.name}
              </div>
              <div class="wm-ranking-meta">
                {row.rarity}
                <span class="wm-ranking-count" title={`${row.copies} exemplaires possédés, ${row.extra_copies} en trop`}>×{row.copies}</span>
                {#if row.shiny_copies}
                  <span class="wm-ranking-tag">{row.shiny_copies} brillant{s(row.shiny_copies)}</span>
                {/if}
              </div>
            </div>
            {#if row.average !== null}
              <div
                class="wm-ranking-price"
                title={row.extra_copies > 1
                  ? `Prix moyen unitaire • ${row.extra_copies} en trop ≈ ${formatW(row.extra_value ?? 0)}`
                  : 'Prix moyen unitaire'}
              >
                {formatW(row.average)}
              </div>
            {:else}
              <div class="wm-ranking-price wm-ranking-price-empty" title="Prix pas encore chargé ou carte invendue">—</div>
            {/if}
          </div>
        {/each}
      </div>
    </div>
  {/if}
</div>
