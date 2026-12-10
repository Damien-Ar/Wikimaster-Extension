<script lang="ts">
  import { loadSummary, progressLabel } from '@/lib/collection/format';
  import { collection } from './collectionJob.svelte';
  import { duplicates } from './duplicates.svelte';

  let {
    version,
    onOpen,
    onOpenSale,
    onOpenDuplicates,
    onOpenBids,
  }: {
    version: string;
    onOpen: () => void;
    onOpenSale: () => void;
    onOpenDuplicates: () => void;
    onOpenBids: () => void;
  } = $props();

  // « Voir les doublons (N) », « + » tant que toute la collection n'a pas été lue (comme le legacy).
  const duplicatesLabel = $derived.by(() => {
    const d = duplicates.data;
    return d?.summary.cards ? `Voir les doublons (${d.summary.cards}${d.complete ? '' : '+'})` : 'Voir les doublons';
  });

  const job = $derived(collection.status?.job ?? { state: 'idle' as const });
</script>

<small class="wm-toolbar-version" title="Extension WikiMasters">WikiMasters v{version}</small>
<button
  type="button"
  class="wm-tool-button"
  title="Choisir les raretés de la collection à charger"
  disabled={job.state === 'running'}
  onclick={onOpen}
>
  {job.state === 'running' ? progressLabel(job.progress, collection.now) : 'Charger la collection'}
</button>
<button
  type="button"
  class="wm-tool-button"
  title="Affiche toute la collection triée par prix moyen décroissant, avec mise en vente rapide"
  onclick={onOpenSale}
>
  Plus chères
</button>
<button
  type="button"
  class="wm-tool-button"
  title={duplicates.data && !duplicates.data.complete
    ? 'Liste partielle : toute la collection n’a pas encore été lue'
    : 'Liste des cartes possédées en plusieurs exemplaires'}
  onclick={onOpenDuplicates}
>
  {duplicatesLabel}
</button>
<button
  type="button"
  class="wm-tool-button"
  title="Enchères où tu as misé : prix actuel, statut, temps restant et mise du minimum en un clic"
  onclick={onOpenBids}
>
  Mes enchères
</button>
{#if job.state === 'running' && job.progress.newCopies}
  <span class="wm-tools-status" data-kind="ok">{job.progress.newCopies > 1 ? `${job.progress.newCopies} nouveaux exemplaires` : '1 nouvel exemplaire'}</span>
{:else if job.state === 'finished'}
  <span class="wm-tools-status" data-kind="ok">{loadSummary(job.result)}</span>
{:else if job.state === 'error'}
  <span class="wm-tools-status" data-kind="error">{job.error}</span>
{/if}
