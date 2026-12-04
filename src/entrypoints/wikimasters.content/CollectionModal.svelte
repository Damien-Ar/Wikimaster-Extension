<script lang="ts">
  import { onMount } from 'svelte';
  import { humanElapsed, loadSummary, progressText } from '@/lib/collection/format';
  import type { Rarity } from '@/lib/db/schemas';
  import { collection, refreshCollection, startCollectionLoad } from './collectionJob.svelte';

  let { onClose }: { onClose: () => void } = $props();

  // Ordre et présélection de l'ancienne extension.
  const RARITIES: Rarity[] = ['L', 'UR', 'SR', 'R', 'PC', 'C'];
  const PRESETS: [string, Rarity[]][] = [
    ['Rares', ['L', 'UR', 'SR', 'R']],
    ['Courantes', ['PC', 'C']],
    ['Toutes', RARITIES],
  ];

  let selected = $state(new Set<Rarity>(['L', 'UR', 'SR', 'R']));
  let fullReload = $state(false);
  let noneSelected = $state(false);
  let error = $state<string | null>(null);
  /** La modale suit le chargement dès qu'il est lancé (ou s'il tournait déjà). */
  let following = $state(false);

  const job = $derived(collection.status?.job ?? { state: 'idle' as const });
  const lastLoads = $derived(collection.status?.lastLoads ?? {});

  onMount(() => {
    refreshCollection()
      .then(() => {
        if (collection.status?.job.state === 'running') following = true;
      })
      .catch((err) => (error = String(err?.message ?? err)));
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  function toggle(rarity: Rarity, checked: boolean) {
    const next = new Set(selected);
    if (checked) next.add(rarity);
    else next.delete(rarity);
    selected = next;
    noneSelected = false;
  }

  async function submit() {
    if (!selected.size) {
      noneSelected = true;
      return;
    }
    error = null;
    try {
      await startCollectionLoad({ rarities: RARITIES.filter((r) => selected.has(r)), fullReload });
      following = true;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="wm-modal-overlay" onclick={(event) => event.target === event.currentTarget && onClose()}>
  <div class="wm-modal wm-confirm-modal wm-rarity-modal" role="dialog" aria-modal="true">
    {#if !following}
      <h2>Quelles cartes charger ?</h2>
      <p class="wm-rarity-explanation">
        Choisis les raretés à lire dans ta collection. Les prix des cartes lues sont ensuite chargés en arrière-plan.
      </p>
      <p class="wm-rarity-tip">
        Sans « Relire toute la collection », la lecture s’arrête dès qu’elle retrouve des cartes déjà connues.
      </p>

      <div class="wm-rarity-presets">
        {#each PRESETS as [label, rarities] (label)}
          <button
            type="button"
            class="wm-tool-button wm-rarity-preset"
            onclick={() => {
              selected = new Set(rarities);
              noneSelected = false;
            }}>{label}</button
          >
        {/each}
      </div>

      <label class="wm-missing-option" class:is-selected={fullReload}>
        <input type="checkbox" bind:checked={fullReload} />
        <span class="wm-missing-text">
          <strong>Relire toute la collection</strong>
          <span>
            Plus lent : relit toutes les pages des raretés choisies au lieu de s’arrêter aux cartes déjà connues. Utile pour
            rafraîchir favoris et étiquettes ou retirer les cartes vendues et échangées.
          </span>
        </span>
      </label>

      <div class="wm-rarity-grid">
        {#each RARITIES as rarity (rarity)}
          {@const last = lastLoads[rarity]}
          <label class="wm-rarity-option" class:is-selected={selected.has(rarity)}>
            <input
              type="checkbox"
              value={rarity}
              checked={selected.has(rarity)}
              onchange={(event) => toggle(rarity, event.currentTarget.checked)}
            />
            <span class="wm-rarity-option-main">{rarity}</span>
            <span class="wm-rarity-last">
              {last ? `dernier chargement : il y a ${humanElapsed(last, collection.now)}` : 'jamais chargé en masse'}
            </span>
          </label>
        {/each}
      </div>

      {#if error}
        <p class="wm-activity-error">{error}</p>
      {/if}

      <div class="wm-modal-actions">
        <button type="button" class="wm-tool-button wm-secondary-button" onclick={onClose}>Annuler</button>
        <button type="button" class="wm-tool-button wm-primary-button" onclick={submit}>
          {noneSelected ? 'Choisis au moins une rareté' : 'Charger la collection'}
        </button>
      </div>
    {:else}
      <h2>
        {job.state === 'running' ? 'Chargement de la collection' : job.state === 'error' ? 'Chargement interrompu' : 'Collection chargée'}
      </h2>
      <p>
        {job.state === 'running'
          ? 'Tu peux fermer cette fenêtre : le chargement continue en arrière-plan.'
          : 'Les prix des cartes lues se chargent en arrière-plan ; les badges se mettent à jour tout seuls.'}
      </p>
      <div class="wm-activity-status">
        {#if job.state === 'running'}
          {progressText(job.progress, collection.now)}
        {:else if job.state === 'finished'}
          {loadSummary(job.result)}
        {:else if job.state === 'error'}
          <span class="wm-activity-error">{job.error}</span>
        {/if}
      </div>
      <div class="wm-modal-actions">
        {#if job.state !== 'running'}
          <button type="button" class="wm-tool-button wm-secondary-button" onclick={() => (following = false)}>
            Nouveau chargement
          </button>
        {/if}
        <button type="button" class="wm-tool-button wm-primary-button" onclick={onClose}>Fermer</button>
      </div>
    {/if}
  </div>
</div>
