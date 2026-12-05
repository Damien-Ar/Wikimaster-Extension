<script lang="ts">
  import { onMount } from 'svelte';
  import { RARITIES } from '@/lib/db/schemas';
  import { formatPullPercent } from '@/lib/collection/pullStats';
  import { pullStats, refreshPullStats, resetPullStatsRemote } from './pullStats.svelte';

  // Reprise du panneau « Vos statistiques » de l'ancienne extension (features/pull-stats.js),
  // calculé sur le journal des tirages de la base.
  onMount(() => void refreshPullStats().catch(() => {}));

  const stats = $derived(pullStats.data);
  /** Plus rare en haut (L), plus courante en bas (C) : l'inverse de RARITIES. */
  const ROWS = [...RARITIES].reverse();

  function reset() {
    if (!confirm('Réinitialiser toutes les statistiques de tirage ?')) return;
    void resetPullStatsRemote().catch(() => {});
  }
</script>

{#if stats}
  <div class="wm-pull-stats-head">
    <strong class="wm-pull-stats-title">Vos statistiques</strong>
    <span class="wm-pull-stats-total">{stats.total} carte{stats.total > 1 ? 's' : ''}</span>
  </div>
  {#if stats.total === 0}
    <div class="wm-pull-stats-note">Aucune carte comptée pour le moment. Ouvrez un paquet pour commencer.</div>
  {:else}
    <div class="wm-pull-stats-rows">
      {#each ROWS as rarity (rarity)}
        {@const count = stats.counts[rarity]}
        {@const percent = stats.percents[rarity]}
        <div class="wm-pull-stat-row" data-rarity={rarity.toLowerCase()}>
          <span class="wm-pull-stat-label">{rarity}</span>
          <span class="wm-pull-stat-track">
            {#if count > 0}
              <span class="wm-pull-stat-bar" style:width="{Math.max(0, Math.min(100, percent))}%"></span>
            {/if}
          </span>
          <span class="wm-pull-stat-percent">{formatPullPercent(percent)}</span>
          <span class="wm-pull-stat-count">{count}</span>
        </div>
      {/each}
    </div>
    <button type="button" class="wm-pull-stats-reset" onclick={reset}>Réinitialiser les statistiques</button>
  {/if}
{/if}
