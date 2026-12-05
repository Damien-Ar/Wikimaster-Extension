<script lang="ts">
  import { onMount } from 'svelte';
  import type { CardSearchResult } from '@/lib/families/families';
  import { errorText, send } from './familiesRoute';

  // Sélecteur de cartes (fenêtre « Ajouter des cartes » de l'ancienne extension).
  // Pour l'instant il cherche seulement dans les cartes connues de l'extension, sans appel au site.
  let { familyId, onChanged, onClose }: { familyId: string; onChanged: () => void; onClose: () => void } = $props();

  let query = $state('');
  let results = $state<CardSearchResult[] | null>(null);
  let error = $state<string | null>(null);
  let loading = $state(false);
  let busy = $state<Record<string, boolean>>({});
  let input: HTMLInputElement | undefined = $state();

  onMount(() => {
    input?.focus();
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  // Recherche au fil de la frappe, 200 ms après la dernière touche ; une réponse périmée est ignorée.
  let searchId = 0;
  $effect(() => {
    const text = query.trim();
    const id = ++searchId;
    if (text.length < 2) {
      results = null;
      loading = false;
      return;
    }
    loading = true;
    const timer = setTimeout(() => {
      send<CardSearchResult[]>({ type: 'cards:search', query: text, family_id: familyId })
        .then((found) => {
          if (id !== searchId) return;
          results = found;
          error = null;
        })
        .catch((err) => {
          if (id === searchId) error = errorText(err);
        })
        .finally(() => {
          if (id === searchId) loading = false;
        });
    }, 200);
    return () => clearTimeout(timer);
  });

  async function toggle(result: CardSearchResult) {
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
    if (query.trim().length < 2) return 'Tape au moins 2 lettres du nom de la carte.';
    if (loading && !results) return 'Recherche…';
    if (!results) return '';
    const n = results.length;
    return n ? `${n} carte${n > 1 ? 's' : ''} trouvée${n > 1 ? 's' : ''}` : '';
  });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="wm-family-modal-overlay wm-family-picker-overlay" onclick={(event) => event.target === event.currentTarget && onClose()}>
  <div class="wm-family-picker-modal" role="dialog" aria-modal="true" aria-label="Ajouter des cartes">
    <div class="wm-family-picker-head">
      <div>
        <h2>Ajouter des cartes</h2>
        <span>Cartes connues de l’extension : ta collection et les cartes vues sur le marché.</span>
      </div>
      <button type="button" class="wm-family-secondary" onclick={onClose}>Fermer</button>
    </div>
    <div class="wm-family-picker-search">
      <input bind:this={input} bind:value={query} type="search" placeholder="Nom de la carte" autocomplete="off" />
    </div>
    <div class="wm-family-picker-status" data-mode={error ? 'error' : loading ? 'loading' : undefined}>{status}</div>
    <div class="wm-family-picker-results">
      {#if results && !results.length}
        <div class="wm-family-picker-empty">
          Aucune carte connue ne correspond. Charge ta collection ou ouvre la carte sur le marché pour que l’extension la connaisse.
        </div>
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
  </div>
</div>
