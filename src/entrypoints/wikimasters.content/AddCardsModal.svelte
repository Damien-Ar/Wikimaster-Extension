<script lang="ts">
  import { onMount } from 'svelte';
  import { SITE_RARITY_ORDER, type CatalogQuery, type CatalogResult } from '@/lib/cards/catalog';
  import type { Rarity } from '@/lib/db/schemas';
  import type { CatalogSearchResponse } from '@/lib/messages';
  import { errorText, send } from './familiesRoute';

  // Sélecteur de cartes (fenêtre « Ajouter des cartes » de l'ancienne extension) :
  // recherche dans le catalogue du site, triée par nom, filtres raretés et liste de souhaits comme sur le site.
  let { familyId, onChanged, onClose }: { familyId: string; onChanged: () => void; onClose: () => void } = $props();

  const MIN_LENGTH = 2;

  let query = $state('');
  let rarities = $state<Rarity[]>([]);
  let wishlist = $state(false);
  /** Dernière recherche aboutie (texte figé au moment de l'envoi) ; null avant la première. */
  let current = $state<CatalogQuery | null>(null);
  let results = $state<CatalogResult[] | null>(null);
  let hasMore = $state(false);
  let error = $state<string | null>(null);
  let loading = $state(false);
  let busy = $state<Record<string, boolean>>({});
  let input: HTMLInputElement | undefined = $state();
  let list: HTMLDivElement | undefined = $state();

  onMount(() => {
    input?.focus();
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const canSearch = $derived(query.trim().length >= MIN_LENGTH || wishlist);

  let searchId = 0;
  /** base : recherche affichée dont on change seulement la page (le texte tapé depuis est ignoré). */
  async function search(page = 0, base: CatalogQuery | null = null) {
    if (!base && !canSearch) {
      error = `Entre au moins ${MIN_LENGTH} caractères, ou active la liste de souhaits.`;
      return;
    }
    const request: CatalogQuery = base ? { ...base, page } : { query: query.trim(), rarities: [...rarities], wishlist, page };
    const id = ++searchId;
    loading = true;
    error = null;
    try {
      const found = await send<CatalogSearchResponse>({ type: 'cards:search-catalog', search: request, family_id: familyId });
      if (id !== searchId) return;
      current = request;
      results = found.results;
      hasMore = found.hasMore;
      if (list) list.scrollTop = 0;
    } catch (err) {
      if (id === searchId) error = `Erreur de recherche : ${errorText(err)}`;
    } finally {
      if (id === searchId) loading = false;
    }
  }

  /** Un filtre changé relance la recherche depuis la première page, si elle peut partir. */
  function refilter() {
    if (canSearch) void search(0);
  }

  function toggleRarity(rarity: Rarity) {
    rarities = rarities.includes(rarity) ? rarities.filter((r) => r !== rarity) : [...rarities, rarity];
    refilter();
  }

  async function toggle(result: CatalogResult) {
    const id = result.card.card_id;
    busy[id] = true;
    error = null;
    try {
      if (result.in_family) await send({ type: 'families:remove-card', family_id: familyId, card_id: id });
      else await send({ type: 'families:add-cards', family_id: familyId, card_ids: [id] });
      result.in_family = !result.in_family;
      onChanged();
    } catch (err) {
      error = errorText(err);
    } finally {
      busy[id] = false;
    }
  }

  const status = $derived.by(() => {
    if (error) return error;
    if (loading) return 'Recherche…';
    if (!results || !current) return 'Cherche dans toutes les cartes du jeu, triées par nom.';
    const n = results.length;
    if (!n) return '';
    return `${n} carte${n > 1 ? 's' : ''} • page ${current.page + 1}${hasMore ? '' : ' (dernière)'}`;
  });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="wm-family-modal-overlay wm-family-picker-overlay" onclick={(event) => event.target === event.currentTarget && onClose()}>
  <div class="wm-family-picker-modal" role="dialog" aria-modal="true" aria-label="Ajouter des cartes">
    <div class="wm-family-picker-head">
      <div>
        <h2>Ajouter des cartes</h2>
        <span>Toutes les cartes du jeu, possédées ou non.</span>
      </div>
      <button type="button" class="wm-family-secondary" onclick={onClose}>Fermer</button>
    </div>
    <form
      class="wm-family-picker-search"
      onsubmit={(event) => {
        event.preventDefault();
        void search(0);
      }}
    >
      <input bind:this={input} bind:value={query} type="search" placeholder="Nom de la carte" autocomplete="off" />
      <button type="submit" class="wm-family-primary" disabled={loading}>Rechercher</button>
    </form>
    <div class="wm-family-picker-filters">
      <button
        type="button"
        class="wm-family-wishlist-chip"
        class:is-active={wishlist}
        aria-pressed={wishlist}
        onclick={() => {
          wishlist = !wishlist;
          refilter();
        }}
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"></path>
        </svg>
        Liste de souhaits
      </button>
      {#each SITE_RARITY_ORDER as rarity (rarity)}
        <button
          type="button"
          class="wm-family-rarity-chip"
          class:is-active={rarities.includes(rarity)}
          aria-pressed={rarities.includes(rarity)}
          style:--wm-chip-color={`var(--color-rarity-${rarity.toLowerCase()})`}
          onclick={() => toggleRarity(rarity)}
        >
          {rarity}
        </button>
      {/each}
      {#if rarities.length}
        <button
          type="button"
          class="wm-family-rarity-reset"
          onclick={() => {
            rarities = [];
            refilter();
          }}
        >
          × Réinitialiser rareté
        </button>
      {/if}
    </div>
    <div class="wm-family-picker-status" data-mode={error ? 'error' : loading ? 'loading' : undefined}>{status}</div>
    <div class="wm-family-picker-results" bind:this={list}>
      {#if results && !results.length && !loading}
        <div class="wm-family-picker-empty">Aucune carte ne correspond à cette recherche.</div>
      {/if}
      {#each results ?? [] as result (result.card.card_id)}
        {@const card = result.card}
        <div class="wm-family-picker-result">
          <div class="wm-family-picker-thumb">
            {#if card.image_url && !card.hide_image}
              <img src={card.image_url} alt="" loading="lazy" referrerpolicy="no-referrer" />
            {:else}
              <img class="wm-family-picker-logo" src="/logo.png" alt="" />
            {/if}
          </div>
          <div class="wm-family-picker-copy">
            <strong>{card.name}</strong>
            <span>{card.rarity} • {result.copies ? `Possédée${result.copies > 1 ? ` ×${result.copies}` : ''}` : 'Non possédée'}</span>
          </div>
          <button
            type="button"
            class={result.in_family ? 'wm-family-picker-remove' : 'wm-family-picker-add'}
            disabled={busy[card.card_id]}
            onclick={() => toggle(result)}
          >
            {result.in_family ? 'Retirer' : 'Ajouter'}
          </button>
        </div>
      {/each}
    </div>
    {#if current && (current.page > 0 || hasMore)}
      <div class="wm-family-picker-pagination">
        <button
          type="button"
          class="wm-family-picker-page-nav"
          disabled={loading || current.page === 0}
          onclick={() => current && search(current.page - 1, current)}
        >
          ← Précédente
        </button>
        <span class="wm-family-picker-page-label">Page {current.page + 1}</span>
        <button
          type="button"
          class="wm-family-picker-page-nav"
          disabled={loading || !hasMore}
          onclick={() => current && search(current.page + 1, current)}
        >
          Suivante →
        </button>
      </div>
    {/if}
  </div>
</div>
