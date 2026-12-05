<script lang="ts">
  import type { FamilyCardView } from '@/lib/families/families';
  import { badgeView } from '@/lib/prices/display';

  // Carte au format des cartes du site (createCardElement de card-extras.js dans l'ancienne extension) :
  // mêmes classes que /collection, fonds de rareté et logo servis par le site.
  let { view }: { view: FamilyCardView } = $props();

  const BACKGROUNDS = {
    L: '/legendaire.png',
    UR: '/ultra_rare.png',
    SR: '/super_rare.png',
    R: '/rare.png',
    PC: '/peu_commune.png',
    C: '/commune.png',
  } as const;

  const card = $derived(view.card);
  const rarity = $derived(card.rarity);
  const showImage = $derived(Boolean(card.image_url) && !card.hide_image);
  const stat = (value: number | null) => (value === null ? '—' : new Intl.NumberFormat('fr-FR').format(value));
  /** Prix moyen affiché sur les cartes manquantes seulement (badge des cartes de la collection). */
  const badge = $derived(view.status === 'missing' ? badgeView({ card_id: card.card_id, price: view.price, pending: view.pending }, Date.now()) : null);
  const copiesTitle = $derived(
    `${view.copies} exemplaire${view.copies > 1 ? 's' : ''} possédé${view.copies > 1 ? 's' : ''}` +
      (view.shiny ? `, dont ${view.shiny} brillant${view.shiny > 1 ? 's' : ''}` : ''),
  );
</script>

<div
  class="wm-family-native-card glow-{rarity.toLowerCase()} relative rounded-2xl overflow-hidden hover:z-10 transition-all duration-300 hover:scale-105"
  data-wm-card-id={card.card_id}
>
  <img
    alt=""
    decoding="async"
    class="object-cover scale-[1.8] wm-family-card-rarity-bg"
    src={BACKGROUNDS[rarity]}
    style="position:absolute;height:100%;width:100%;inset:0;color:transparent"
  />
  <div class="absolute inset-0 bg-gradient-to-b from-black/10 via-transparent to-transparent pointer-events-none z-10"></div>
  <div class="absolute top-0 left-0 right-0 h-[45%] z-20 bg-black/20 wm-family-card-art-layer">
    {#if showImage}
      <div class="relative h-full w-full min-h-0">
        <img
          alt={card.name}
          class="object-cover"
          src={card.image_url}
          loading="lazy"
          decoding="async"
          referrerpolicy="no-referrer"
          style="position:absolute;height:100%;width:100%;inset:0;color:transparent;object-position:center 28%"
        />
        <div class="absolute bottom-0 left-0 right-0 h-12 bg-gradient-to-t from-black/50 to-transparent"></div>
      </div>
    {:else}
      <div class="relative flex h-full w-full min-h-0 items-center justify-center p-1.5">
        <div class="relative aspect-[4/3] w-[52%] min-w-[4rem] max-w-[9rem]">
          <img
            alt="WikiMasters"
            class="object-contain opacity-70"
            src="/logo.png"
            style="position:absolute;height:100%;width:100%;inset:0;color:transparent"
          />
        </div>
      </div>
    {/if}
  </div>
  <div
    class="absolute top-2 left-2 px-2 py-0.5 rounded-md text-xs font-bold z-30 wm-family-card-rarity-badge"
    style="background-color:var(--color-rarity-{rarity.toLowerCase()});color:rgb(13,17,23);box-shadow:0 0 10px var(--color-rarity-{rarity.toLowerCase()})99"
  >
    {rarity}
  </div>
  {#if view.status === 'listed'}
    <div class="wm-family-card-status" data-status="listed" title="Ton exemplaire est en vente sur le marché">En vente</div>
  {:else if view.copies > 1 || view.shiny}
    <div class="wm-family-card-status" data-status="owned" title={copiesTitle}>
      {view.shiny ? '✦ ' : ''}×{view.copies}
    </div>
  {/if}
  <div class="absolute top-[45%] left-0 right-0 bottom-0 flex min-h-0 flex-col p-3 z-20 wm-family-card-text-layer">
    <h3
      class="text-xs shrink-0 font-bold leading-tight line-clamp-2 text-black drop-shadow-none"
      style="font-family:var(--font-heading)"
    >
      {card.name}
    </h3>
    {#if badge}
      <div class="wm-price-badge" data-variant={badge.variant} title={badge.title}>{badge.text}</div>
    {/if}
    {#if card.category}
      <p class="min-h-0 leading-snug text-neutral-900/90 overflow-hidden line-clamp-3 text-[9px] shrink-0">{card.category}</p>
    {/if}
    <div class="mt-auto flex min-h-0 w-full flex-col items-start gap-0.5 pt-1">
      <div class="flex w-full shrink-0 items-center justify-between border-t border-black/20 pt-1 py-1">
        <div class="text-[10px] flex items-center justify-center gap-1">
          <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-swords size-[1em] shrink-0 text-red-800" aria-hidden="true">
            <polyline points="14.5 17.5 3 6 3 3 6 3 17.5 14.5"></polyline>
            <line x1="13" x2="19" y1="19" y2="13"></line>
            <line x1="16" x2="20" y1="16" y2="20"></line>
            <line x1="19" x2="21" y1="21" y2="19"></line>
            <polyline points="14.5 6.5 18 3 21 3 21 6 17.5 9.5"></polyline>
            <line x1="5" x2="9" y1="14" y2="18"></line>
            <line x1="7" x2="4" y1="17" y2="20"></line>
            <line x1="3" x2="5" y1="19" y2="21"></line>
          </svg>
          <span class="font-bold text-black/90">{stat(card.atk)}</span>
        </div>
        <div class="text-[10px] flex items-center gap-1">
          <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-shield size-[1em] shrink-0 text-blue-800" aria-hidden="true">
            <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"></path>
          </svg>
          <span class="font-bold text-black/90">{stat(card.def)}</span>
        </div>
      </div>
    </div>
  </div>
  {#if rarity === 'L'}
    <div class="absolute inset-0 z-40 overflow-hidden pointer-events-none">
      <div class="legendary-shimmer-sheen" aria-hidden="true"></div>
    </div>
  {/if}
</div>
