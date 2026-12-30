<script lang="ts">
  import { parseUserIdFromCookies } from '@/lib/api/user';
  import type { FamilyCardView } from '@/lib/families/families';
  import { isTooExpensive, offerStatus, type MarketOffer, type OfferStatus } from '@/lib/families/market';
  import { badgeView } from '@/lib/prices/display';
  import { availableFriends, missingGroup, unwillingFriends, type MissingGroup } from '@/lib/friends/friends';
  import FriendList from './FriendList.svelte';
  import { emptyCardMarket, market, searchAllMissing, searchOneCard } from './familyMarket.svelte';

  // Panneau « Marché des cartes manquantes » de l'ancienne extension : enchères en cours pour chaque carte manquante,
  // rangées en trois catégories (chez un ami, sur le marché, ni l'un ni l'autre).
  // scope family : cartes d'une famille ; all : manquantes de toutes les familles (accueil), avec leurs familles.
  type MissingView = FamilyCardView & { families?: { family_id: string; name: string }[] };
  let {
    missing,
    scope = 'family',
    onChange,
  }: {
    missing: MissingView[];
    scope?: 'family' | 'all';
    /** Exécute l'action (marquage d'un ami) puis relit la page. */
    onChange: (run: () => Promise<unknown>) => void;
  } = $props();

  const OFFERS_SHOWN = 4;
  /** Id du joueur, pour signaler les enchères où il participe ; null si la session n'est pas lisible. */
  const userId = parseUserIdFromCookies(document.cookie);

  const searched = $derived(missing.filter((c) => market.cards[c.card.card_id]?.searchedAt || market.cards[c.card.card_id]?.loading).length);
  const available = $derived(missing.filter((c) => market.cards[c.card.card_id]?.offers.length).length);

  /** Annonces de la carte : dans le prix maximum, et au-dessus (repliées). */
  function splitOffers(view: MissingView) {
    const visible: MarketOffer[] = [];
    const expensive: MarketOffer[] = [];
    for (const offer of market.cards[view.card.card_id]?.offers ?? []) {
      (isTooExpensive(offer, view.max_price, statusOf(offer)) ? expensive : visible).push(offer);
    }
    return { visible, expensive };
  }

  const GROUPS: { key: MissingGroup; title: string }[] = [
    { key: 'market', title: 'Trouvées sur le marché' },
    { key: 'friends', title: 'Trouvées chez des amis' },
    { key: 'expensive', title: 'Trop chères' },
    { key: 'none', title: 'Ni chez un ami, ni sur le marché' },
  ];
  /** Catégories non vides, cartes par ordre alphabétique. */
  const groups = $derived.by(() => {
    const sorted = [...missing].sort((a, b) => a.card.name.localeCompare(b.card.name, 'fr', { sensitivity: 'base' }));
    return GROUPS.map((group) => ({
      ...group,
      cards: sorted.filter((c) => {
        const { visible, expensive } = splitOffers(c);
        return missingGroup(c.friends, visible.length, expensive.length) === group.key;
      }),
    })).filter((group) => group.cards.length);
  });

  const number = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
  const endFormat = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const formatEnd = (value: string | null) => {
    const time = value ? Date.parse(value) : NaN;
    return Number.isFinite(time) ? endFormat.format(time) : '';
  };
  const statusOf = (offer: MarketOffer) => offerStatus(offer, userId, market.myBidIds);
  const STATUS_VIEW: Record<NonNullable<OfferStatus>, { label: string; title: string }> = {
    leading: { label: 'En tête', title: 'Tu es le meilleur enchérisseur' },
    outbid: { label: 'Dépassée', title: 'Tu as déjà misé sur cette enchère et tu as été dépassé' },
    bid: { label: 'Déjà misé', title: 'Tu as déjà misé sur cette enchère' },
  };
  /** Fin la plus proche d'abord (ordre du legacy) ; sans date à la fin. */
  const byEnd = (a: MarketOffer, b: MarketOffer) => {
    const ea = a.end_at ? Date.parse(a.end_at) : NaN;
    const eb = b.end_at ? Date.parse(b.end_at) : NaN;
    if (Number.isFinite(ea) && Number.isFinite(eb)) return ea - eb;
    return Number.isFinite(ea) ? -1 : Number.isFinite(eb) ? 1 : 0;
  };
  const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;
</script>

{#snippet offerLink(offer: MarketOffer)}
  {@const status = statusOf(offer)}
  <a class="wm-family-market-offer" data-status={status} href={`/marketplace/${encodeURIComponent(offer.auction_id)}`} target="_blank" rel="noopener noreferrer">
    <span class="wm-family-market-offer-copy">
      <strong>{offer.price === null ? 'Voir l’annonce' : `${number.format(offer.price)} W`}</strong>
      <span>{[offer.seller ? `par ${offer.seller}` : '', formatEnd(offer.end_at) ? `fin ${formatEnd(offer.end_at)}` : ''].filter(Boolean).join(' • ')}</span>
    </span>
    <span class="wm-family-market-offer-badges">
      {#if status}<em data-kind={status} title={STATUS_VIEW[status].title}>{STATUS_VIEW[status].label}</em>{/if}
      <em data-kind="rarity" style:--wm-chip-color={`var(--color-rarity-${offer.rarity.toLowerCase()})`}>{offer.rarity}</em>
      {#if offer.shiny}<em>Shiny</em>{/if}
    </span>
    <span class="wm-family-market-arrow">↗</span>
  </a>
{/snippet}

<section class="wm-family-market-panel">
  <div class="wm-family-market-head">
    <div>
      <h2>{scope === 'all' ? 'Marché des manquantes de toutes les familles' : 'Marché des cartes manquantes'}</h2>
      <p>
        Cherche une carte par son nom sur le marché, ou toutes les manquantes d’un coup : les amis qui les ont
        (liste de souhaits), puis le marché avec quelques mots partagés par leurs titres.
        Les enchères sont reconnues par carte, quelle que soit la rareté de l’exemplaire vendu.
      </p>
    </div>
    <button
      type="button"
      class="wm-family-primary wm-family-market-all"
      disabled={market.running || !missing.length}
      onclick={() => searchAllMissing(missing.map((c) => ({ card_id: c.card.card_id, name: c.card.name })))}
    >
      {market.running ? 'Recherche en cours…' : 'Rechercher toutes les manquantes'}
    </button>
  </div>

  <div class="wm-family-market-summary" data-mode={market.running ? 'loading' : market.error ? 'error' : undefined}>
    {#if market.running}
      {market.progress || 'Recherche des cartes manquantes…'}
    {:else if market.error}
      Recherche interrompue : {market.error}
    {:else if searched}
      {searched} / {missing.length} recherchée{searched > 1 ? 's' : ''} • {plural(available, 'carte')} en vente
    {:else}
      {missing.length} carte{missing.length > 1 ? 's' : ''} manquante{missing.length > 1 ? 's' : ''} • aucune recherche lancée
    {/if}
  </div>

  {#if market.friendsError}
    <div class="wm-family-market-card-status is-error">Les amis n’ont pas pu être relus : {market.friendsError}</div>
  {/if}

  {#if market.myBidsFailed}
    <div class="wm-family-market-card-status is-error">Tes mises n’ont pas pu être lues : les enchères où tu as été dépassé ne sont pas signalées.</div>
  {/if}

  {#snippet cardEntry(view: MissingView)}
      {@const card = view.card}
      {@const state = market.cards[card.card_id] ?? emptyCardMarket()}
      <!-- Mes enchères d'abord : jamais cachées sous « Voir autres annonces ». -->
      {@const split = splitOffers(view)}
      {@const offers = split.visible.sort((a, b) => Number(!!statusOf(b)) - Number(!!statusOf(a)) || byEnd(a, b))}
      {@const expensive = split.expensive.sort(byEnd)}
      {@const joined = offers.some(statusOf)}
      {@const badge = badgeView({ card_id: card.card_id, price: view.price, pending: view.pending }, Date.now())}
      {@const askable = availableFriends(view.friends)}
      {@const unwilling = unwillingFriends(view.friends)}
      <article class="wm-family-market-card">
        <div class="wm-family-market-card-head">
          <div class="wm-family-market-thumb">
            {#if card.image_url && !card.hide_image}
              <img src={card.image_url} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
            {:else}
              <img class="wm-family-market-logo" src="/logo.png" alt="WikiMasters" loading="lazy" decoding="async" />
            {/if}
          </div>
          <div>
            <strong>{card.name}</strong>
            <span>
              {card.rarity} • {state.loading
                ? 'Recherche en cours…'
                : state.error
                  ? 'Erreur de recherche'
                  : state.searchedAt
                    ? state.offers.length
                      ? `${plural(state.offers.length, 'annonce')} trouvée${state.offers.length > 1 ? 's' : ''}`
                      : 'Aucune annonce'
                    : 'Pas encore recherchée'}
            </span>
            {#if joined}<span class="wm-family-market-joined">Tu participes déjà</span>{/if}
            {#if scope === 'all' && view.families?.length}
              <span class="wm-family-market-families" title={view.families.map((f) => f.name).join(', ')}>
                {view.families.length > 1 ? 'Familles' : 'Famille'} : {view.families.map((f) => f.name).join(', ')}
              </span>
            {/if}
            <div class="wm-price-badge" data-variant={badge.variant} data-single-sale={badge.singleSale ? '' : undefined} title={badge.title}>{badge.text}</div>
          </div>
          <button
            type="button"
            class="wm-family-secondary wm-family-market-search"
            disabled={state.loading || market.running}
            onclick={() => searchOneCard({ card_id: card.card_id, name: card.name })}
          >
            {state.loading ? 'Recherche…' : state.searchedAt ? 'Rechercher à nouveau' : 'Chercher sur le marché'}
          </button>
        </div>
        {#if askable.length}
          <FriendList cardId={card.card_id} friends={askable} {onChange} note={false} />
        {/if}
        {#if state.error}
          <div class="wm-family-market-card-status is-error">Impossible de vérifier cette carte : {state.error}</div>
        {:else if state.searchedAt && !state.loading && !state.offers.length}
          <div class="wm-family-market-card-status">Aucune annonce active trouvée pour cette carte.</div>
        {:else if offers.length}
          <div class="wm-family-market-offers">
            {#each offers.slice(0, OFFERS_SHOWN) as offer (offer.auction_id)}
              {@render offerLink(offer)}
            {/each}
            {#if offers.length > OFFERS_SHOWN}
              {@const extra = offers.length - OFFERS_SHOWN}
              <details class="wm-family-market-more">
                <summary>Voir {extra} autre{extra > 1 ? 's' : ''} annonce{extra > 1 ? 's' : ''}</summary>
                <div>
                  {#each offers.slice(OFFERS_SHOWN) as offer (offer.auction_id)}
                    {@render offerLink(offer)}
                  {/each}
                </div>
              </details>
            {/if}
          </div>
        {/if}
        {#if expensive.length && view.max_price !== null}
          <details class="wm-family-market-more wm-family-market-expensive">
            <summary>{plural(expensive.length, 'offre')} au-dessus de {number.format(view.max_price)} W</summary>
            <div>
              {#each expensive as offer (offer.auction_id)}
                {@render offerLink(offer)}
              {/each}
            </div>
          </details>
        {/if}
        {#if unwilling.length}
          <div class="wm-family-market-unwilling">
            <span>Ne veulent pas l’échanger</span>
            <FriendList cardId={card.card_id} friends={unwilling} {onChange} note={false} />
          </div>
        {/if}
      </article>
  {/snippet}

  <div class="wm-family-market-groups">
    {#each groups as group (group.key)}
      <h3 class="wm-family-market-group-title">{group.title} <span>({group.cards.length})</span></h3>
      {#each group.cards as view (view.card.card_id)}
        {@render cardEntry(view)}
      {/each}
    {:else}
      <div class="wm-family-market-empty"><strong>Aucune carte manquante</strong><span>{scope === 'all' ? 'Toutes les cartes de tes familles sont possédées.' : 'Toutes les cartes de la famille sont possédées.'}</span></div>
    {/each}
  </div>
</section>
