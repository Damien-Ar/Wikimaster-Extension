<script lang="ts">
  import type { Rarity } from '@/lib/db/schemas';

  /**
   * Rareté en pastille à la couleur du site (variables --color-rarity-* de wiki-masters.com).
   * Style dans style.css (.wm-rarity-pill), comme les autres composants du script de contenu.
   */
  let { rarity }: { rarity: Rarity } = $props();
</script>

<span class="wm-rarity-pill" style:--wm-rarity-color={`var(--color-rarity-${rarity.toLowerCase()})`}>{rarity}</span>
