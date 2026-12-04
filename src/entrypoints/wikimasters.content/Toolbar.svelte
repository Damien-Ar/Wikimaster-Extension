<script lang="ts">
  import { loadSummary, progressLabel } from '@/lib/collection/format';
  import { collection } from './collectionJob.svelte';

  let { version, onOpen, onOpenSale }: { version: string; onOpen: () => void; onOpenSale: () => void } = $props();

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
{#if job.state === 'running' && job.progress.newCopies}
  <span class="wm-tools-status" data-kind="ok">{job.progress.newCopies > 1 ? `${job.progress.newCopies} nouveaux exemplaires` : '1 nouvel exemplaire'}</span>
{:else if job.state === 'finished'}
  <span class="wm-tools-status" data-kind="ok">{loadSummary(job.result)}</span>
{:else if job.state === 'error'}
  <span class="wm-tools-status" data-kind="error">{job.error}</span>
{/if}
