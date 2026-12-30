<script lang="ts">
  import { onMount } from 'svelte';
  import type { FamilyCardStatus, FamilyDetail, FamilySummary, MissingCardView } from '@/lib/families/families';
  import type { Family } from '@/lib/db/schemas';
  import type { FamilyTagState } from '@/lib/messages';
  import AddCardsModal from './AddCardsModal.svelte';
  import FamilyCard from './FamilyCard.svelte';
  import FamilyNameModal from './FamilyNameModal.svelte';
  import FamilyTagModal from './FamilyTagModal.svelte';
  import FamilyTransferModal from './FamilyTransferModal.svelte';
  import FriendList from './FriendList.svelte';
  import MarketPanel from './MarketPanel.svelte';
  import WishlistSyncModal from './WishlistSyncModal.svelte';
  import { market, searchAllMissing } from './familyMarket.svelte';
  import { errorText, goToFamilies, REFRESH_EVENT, ROUTE_EVENT, routeFamilyId, send } from './familiesRoute';

  // Page Familles : liste des familles (accueil) ou inspection d'une famille, selon l'URL.
  // Les données viennent du service worker ; la possession est calculée à partir de la collection de l'extension.

  const CARD_BATCH = 60;
  type Filter = 'all' | FamilyCardStatus;

  let familyId = $state<string | null>(routeFamilyId());
  let families = $state<FamilySummary[] | null>(null);
  let detail = $state<FamilyDetail | null>(null);
  let notFound = $state(false);
  let error = $state<string | null>(null);
  let editing = $state(false);
  /** Panneau du marché des cartes manquantes à la place de la grille (mode Marché du legacy). */
  let marketMode = $state(false);
  /** Accueil : marché des manquantes de toutes les familles à la place de la liste. */
  let homeMarket = $state(false);
  let missingAll = $state<MissingCardView[] | null>(null);
  let filter = $state<Filter>('all');
  let shown = $state(CARD_BATCH);
  let modal = $state<null | 'create' | 'rename' | 'delete' | 'add' | 'transfer' | 'wishlist' | 'tag-sync' | 'tag-import'>(null);
  let tagState = $state<FamilyTagState | null>(null);
  let actionError = $state<string | null>(null);

  let loadId = 0;
  async function load() {
    const id = ++loadId;
    const target = familyId;
    try {
      if (target) {
        const found = await send<FamilyDetail | null>({ type: 'families:detail', family_id: target });
        const tags = await send<FamilyTagState | null>({ type: 'families:tag-state', family_id: target });
        if (id !== loadId) return;
        tagState = tags;
        detail = found;
        notFound = !found;
      } else {
        const list = await send<FamilySummary[]>({ type: 'families:list' });
        if (id !== loadId) return;
        families = list;
        if (homeMarket) {
          const missing = await send<MissingCardView[]>({ type: 'families:missing' });
          if (id !== loadId) return;
          missingAll = missing;
        }
      }
      error = null;
    } catch (err) {
      if (id === loadId) error = errorText(err);
    }
  }

  // Tant que des prix sont en file, on relit la page toutes les 5 s pour afficher ceux qui arrivent.
  const PENDING_POLL_MS = 5000;
  const pendingPrices = $derived(familyId ? (detail?.value.pending ?? 0) : (families ?? []).reduce((n, f) => n + f.value.pending, 0));
  $effect(() => {
    if (!pendingPrices) return;
    const timer = setInterval(() => void load(), PENDING_POLL_MS);
    return () => clearInterval(timer);
  });

  const number = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
  const formatW = (n: number) => `${number.format(Math.round(n))} W`;

  onMount(() => {
    const onRoute = () => {
      const next = routeFamilyId();
      if (next === familyId) return;
      familyId = next;
      detail = null;
      tagState = null;
      notFound = false;
      editing = false;
      marketMode = false;
      homeMarket = false;
      filter = 'all';
      shown = CARD_BATCH;
      modal = null;
      actionError = null;
      void load();
      window.scrollTo({ top: 0 });
    };
    const onRefresh = () => void load();
    const onVisible = () => document.visibilityState === 'visible' && void load();
    window.addEventListener(ROUTE_EVENT, onRoute);
    window.addEventListener('popstate', onRoute);
    window.addEventListener(REFRESH_EVENT, onRefresh);
    document.addEventListener('visibilitychange', onVisible);
    void load();
    return () => {
      window.removeEventListener(ROUTE_EVENT, onRoute);
      window.removeEventListener('popstate', onRoute);
      window.removeEventListener(REFRESH_EVENT, onRefresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  });

  /** Action sur la famille ouverte, puis relecture ; l'erreur s'affiche sous l'en-tête. */
  async function act(run: () => Promise<unknown>) {
    actionError = null;
    try {
      await run();
    } catch (err) {
      actionError = errorText(err);
    }
    await load();
  }

  async function createFamily(name: string) {
    const family = await send<Family>({ type: 'families:create', name });
    modal = null;
    goToFamilies(family.family_id);
    // Nouvelle famille : mode édition et sélecteur de cartes ouverts, comme l'ancienne extension.
    editing = true;
    modal = 'add';
  }

  async function renameFamily(name: string) {
    if (!detail) return;
    await send({ type: 'families:rename', family_id: detail.family.family_id, name });
    modal = null;
    await load();
  }

  async function deleteFamily() {
    if (!detail) return;
    const id = detail.family.family_id;
    modal = null;
    try {
      await send({ type: 'families:delete', family_id: id });
      goToFamilies(null, { replace: true });
    } catch (err) {
      actionError = errorText(err);
    }
  }

  /** Accueil : ouvre le marché de toutes les familles et lance la recherche groupée des manquantes. */
  async function searchAllFamilies() {
    homeMarket = true;
    await load();
    if (homeMarket && missingAll?.length) void searchAllMissing(missingAll.map((v) => ({ card_id: v.card.card_id, name: v.card.name })));
  }

  const plural = (n: number, word: string) => `${n.toLocaleString('fr-FR')} ${word}${n > 1 ? 's' : ''}`;
  const percent = (owned: number, total: number) => (total ? Math.round((owned / total) * 100) : 0);

  const total = $derived(detail?.cards.length ?? 0);
  const visible = $derived(detail ? (filter === 'all' ? detail.cards : detail.cards.filter((c) => c.status === filter)) : []);
  const tagged = (list: FamilyTagState['add']) => list.reduce((n, g) => n + g.copy_ids.length, 0);
  const toTag = $derived(tagState ? tagged(tagState.add) : 0);
  const toUntag = $derived(tagState ? tagged(tagState.remove) : 0);
  const coverId = $derived(detail?.cover?.card_id ?? null);

  $effect(() => {
    // Un filtre vide (ex. plus aucune carte manquante) revient à « Toutes ».
    if (detail && filter !== 'all' && !visible.length) filter = 'all';
  });
</script>

<div class="wm-family-shell">
  {#if error}
    <div class="wm-family-detail-empty"><strong>Familles indisponibles</strong><span>{error}</span></div>
  {:else if familyId === null}
    <div class="wm-family-home">
      <div class="wm-family-page-head">
        <div>
          <h1>Familles</h1>
          <div class="wm-family-intro">
            <p>Crée tes propres familles et choisis les cartes qui en font partie.</p>
            <p>Les cartes possédées viennent de la collection chargée dans l’extension : rien n’est relu sur le site.</p>
          </div>
        </div>
        {#if families?.length}
          <div class="wm-family-home-actions">
            {#if homeMarket}
              <button type="button" class="wm-family-secondary wm-family-market-toggle" onclick={() => (homeMarket = false)}>
                Retour aux familles
              </button>
            {:else}
              {#if families.some((f) => f.total > f.owned)}
                <button
                  type="button"
                  class="wm-family-secondary wm-family-market-toggle"
                  title="Chercher sur le marché les cartes manquantes de toutes les familles"
                  onclick={searchAllFamilies}
                >
                  {market.running ? 'Voir la recherche en cours' : 'Rechercher toutes les manquantes'}
                </button>
              {/if}
              <button
                type="button"
                class="wm-family-secondary"
                title="Enregistrer des familles dans un fichier JSON, ou en importer un"
                onclick={() => (modal = 'transfer')}
              >
                Exporter / importer
              </button>
              <button
                type="button"
                class="wm-family-secondary"
                title="Échanger des cartes entre tes familles et ta liste de souhaits du site"
                onclick={() => (modal = 'wishlist')}
              >
                Liste de souhaits
              </button>
              <button type="button" class="wm-family-primary" onclick={() => (modal = 'create')}>Créer une famille</button>
            {/if}
          </div>
        {/if}
      </div>
      {#if homeMarket}
        {#if missingAll}
          {#if actionError}
            <div class="wm-family-modal-status" data-mode="error">{actionError}</div>
          {/if}
          <MarketPanel missing={missingAll} scope="all" onChange={act} />
        {:else}
          <div class="wm-family-detail-empty"><span>Chargement des cartes manquantes…</span></div>
        {/if}
      {:else}
      <div class="wm-family-grid">
        {#if families && !families.length}
          <div class="wm-family-empty">
            <strong>Aucune famille</strong>
            <span>Crée une famille puis ajoute les cartes que tu veux.</span>
            <div class="wm-family-empty-actions">
              <button type="button" class="wm-family-secondary" onclick={() => (modal = 'transfer')}>Importer un fichier</button>
              <button type="button" class="wm-family-primary" onclick={() => (modal = 'create')}>Créer une famille</button>
            </div>
          </div>
        {:else if families}
          {#each families as family (family.family_id)}
            <button
              type="button"
              class="wm-family-card"
              aria-label={`Ouvrir la famille ${family.name}`}
              onclick={() => goToFamilies(family.family_id)}
            >
              <span class="wm-family-card-thumb">
                {#if family.cover?.image_url && !family.cover.hide_image}
                  <img src={family.cover.image_url} alt="" loading="lazy" referrerpolicy="no-referrer" />
                {:else}
                  ✦
                {/if}
              </span>
              <span class="wm-family-card-body">
                <strong>{family.name}</strong>
                <span class="wm-family-card-numbers">
                  {family.total ? `${family.owned} / ${family.total} possédée${family.owned > 1 ? 's' : ''}` : 'Famille vide'}
                </span>
                <span class="wm-family-progress"><span style:width={`${percent(family.owned, family.total)}%`}></span></span>
                {#if family.total > family.owned}
                  <span
                    class="wm-family-card-price"
                    title={family.value.missingUnpriced
                      ? `${plural(family.value.missingUnpriced, 'carte manquante')} sans prix moyen (invendue ou pas encore chargée) : non comptée${family.value.missingUnpriced > 1 ? 's' : ''}.`
                      : 'Somme des prix moyens des cartes manquantes.'}
                  >
                    Pour compléter : {formatW(family.value.toComplete)}{family.value.missingUnpriced ? ' +' : ''}
                  </span>
                {/if}
              </span>
            </button>
          {/each}
          <button type="button" class="wm-family-add-card" onclick={() => (modal = 'create')}>
            <span>+</span><strong>Créer une famille</strong>
          </button>
        {/if}
      </div>
      {/if}
    </div>
  {:else if notFound}
    <div class="wm-family-detail">
      <div class="wm-family-detail-top">
        <button type="button" class="wm-family-link-button" onclick={() => goToFamilies(null)}>← Familles</button>
      </div>
      <div class="wm-family-detail-empty">
        <strong>Famille introuvable</strong>
        <span>Elle a peut-être été supprimée.</span>
      </div>
    </div>
  {:else if detail}
    {@const family = detail.family}
    <div class="wm-family-detail" class:is-editing={editing}>
      <div class="wm-family-detail-top">
        <button type="button" class="wm-family-link-button" onclick={() => goToFamilies(null)}>← Familles</button>
        <div class="wm-family-actions">
          {#if editing}
            <button type="button" class="wm-family-primary" onclick={() => (modal = 'add')}>+ Ajouter des cartes</button>
            {#if tagState?.tag_id}
              <button type="button" class="wm-family-secondary" onclick={() => (modal = 'tag-import')}>
                Importer depuis l’étiquette
              </button>
            {/if}
            <button type="button" class="wm-family-secondary" onclick={() => (modal = 'rename')}>Renommer</button>
            <button type="button" class="wm-family-secondary" onclick={() => (editing = false)}>Terminer</button>
            <button type="button" class="wm-family-danger" onclick={() => (modal = 'delete')}>Supprimer</button>
          {:else}
            {#if detail.missing || marketMode}
              <button
                type="button"
                class={marketMode ? 'wm-family-primary wm-family-market-toggle' : 'wm-family-secondary wm-family-market-toggle'}
                title={marketMode ? 'Quitter le mode Marché' : 'Chercher les cartes manquantes actuellement en vente'}
                onclick={() => (marketMode = !marketMode)}
              >
                {marketMode ? 'Retour aux cartes' : `Marché des manquantes (${detail.missing})`}
              </button>
            {/if}
            <button
              type="button"
              class={marketMode ? 'wm-family-secondary' : 'wm-family-primary'}
              onclick={() => ((marketMode = false), (editing = true))}
            >
              Modifier
            </button>
          {/if}
        </div>
      </div>

      {#if editing}
        <div class="wm-family-edit-banner">
          <strong>Mode édition</strong><span>Ajoute, retire ou choisis la carte qui sert d’image à la famille.</span>
        </div>
      {/if}

      <div class="wm-family-detail-head">
        <div>
          <h1>{family.name}</h1>
          <p>
            {plural(total, 'carte')} • {plural(detail.owned, 'possédée')} • {plural(detail.missing, 'manquante')}
          </p>
        </div>
        <strong>{percent(detail.owned, total)} %</strong>
      </div>
      <div class="wm-family-progress is-large"><span style:width={`${percent(detail.owned, total)}%`}></span></div>
      {#if total}
        {@const value = detail.value}
        <div class="wm-family-value">
          <span title="Somme des prix moyens de toutes les cartes de la famille (une fois par carte).">
            Valeur totale <strong>{formatW(value.total)}</strong>
          </span>
          {#if detail.missing}
            <span title="Somme des prix moyens des cartes manquantes.">
              Coût pour compléter <strong>{formatW(value.toComplete)}</strong>
            </span>
          {/if}
          {#if value.unpriced}
            <span class="wm-family-value-note">
              {plural(value.unpriced, 'carte')} sans prix moyen{value.missingUnpriced ? `, dont ${value.missingUnpriced} manquante${value.missingUnpriced > 1 ? 's' : ''}` : ''}{value.pending
                ? ` • ${value.pending} prix en cours de chargement`
                : ' (invendues sur le dernier mois)'}
            </span>
          {/if}
        </div>
      {/if}

      {#if editing || family.max_price}
        <div class="wm-family-max-price">
          {#if editing}
            <label title="Sur le marché, les annonces dont le prix actuel dépasse ce montant sont repliées. Vide : sans limite.">
              Prix maximum
              <input
                type="number"
                min="1"
                step="1"
                placeholder="sans limite"
                value={family.max_price ?? ''}
                onchange={(event) => {
                  const value = Math.floor(Number(event.currentTarget.value));
                  const max_price = value >= 1 ? value : null;
                  event.currentTarget.value = String(max_price ?? '');
                  void act(() => send({ type: 'families:set-max-price', family_id: family.family_id, max_price }));
                }}
              />
              W
            </label>
          {:else if family.max_price}
            <span title="Sur le marché, les annonces dont le prix actuel dépasse ce montant sont repliées.">
              Prix maximum <strong>{formatW(family.max_price)}</strong>
            </span>
          {/if}
        </div>
      {/if}

      {#if tagState && (editing ? tagState.tags.length : tagState.tag_id)}
        {@const linked = tagState.tags.find((t) => t.tag_id === tagState?.tag_id)}
        <div class="wm-family-tag">
          {#if editing}
            <label>
              Étiquette
              <select
                value={tagState.tag_id ?? ''}
                onchange={(event) => {
                  const tag_id = event.currentTarget.value || null;
                  void act(() => send({ type: 'families:set-tag', family_id: family.family_id, tag_id }));
                }}
              >
                <option value="">Aucune</option>
                {#each tagState.tags as tag (tag.tag_id)}
                  {@const other = tag.family && tag.family.family_id !== family.family_id ? tag.family : null}
                  <option value={tag.tag_id} disabled={Boolean(other)}>{tag.name}{other ? ` (famille ${other.name})` : ''}</option>
                {/each}
              </select>
            </label>
          {:else if linked}
            <span>Étiquette <strong>{linked.name}</strong></span>
          {/if}
          {#if tagState.tag_id}
            {#if toTag + toUntag}
              <span>{plural(toTag + toUntag, 'écart')} : {toTag} à ajouter, {toUntag} à retirer</span>
              <button type="button" class="wm-family-secondary" onclick={() => (modal = 'tag-sync')}>Synchroniser l’étiquette</button>
            {:else}
              <span>Étiquette à jour</span>
            {/if}
          {/if}
        </div>
      {/if}

      {#if actionError}
        <div class="wm-family-modal-status" data-mode="error">{actionError}</div>
      {/if}

      {#if marketMode && !editing}
        <MarketPanel missing={detail.cards.filter((c) => c.status === 'missing')} onChange={act} />
      {:else if total}
        <div class="wm-family-filters">
          <button type="button" class:is-active={filter === 'all'} onclick={() => ((filter = 'all'), (shown = CARD_BATCH))}>
            Toutes <strong>{total.toLocaleString('fr-FR')}</strong>
          </button>
          <button type="button" class:is-active={filter === 'owned'} onclick={() => ((filter = 'owned'), (shown = CARD_BATCH))}>
            Possédées <strong>{detail.owned.toLocaleString('fr-FR')}</strong>
          </button>
          <button type="button" class:is-active={filter === 'missing'} onclick={() => ((filter = 'missing'), (shown = CARD_BATCH))}>
            Manquantes <strong>{detail.missing.toLocaleString('fr-FR')}</strong>
          </button>
        </div>
        <div class="wm-family-toolbar">
          <span>{plural(visible.length, 'carte')}{visible.length > shown ? ` • ${shown} affichées` : ''}</span>
        </div>
      {:else}
        <div class="wm-family-detail-empty">
          <strong>Cette famille est vide.</strong>
          <span>{editing ? 'Utilise « Ajouter des cartes » pour commencer.' : 'Passe en mode édition pour ajouter des cartes.'}</span>
        </div>
      {/if}

      <div class="wm-family-results" hidden={marketMode && !editing}>
        {#each visible.slice(0, shown) as view (view.card.card_id)}
          {@const isCover = coverId === view.card.card_id}
          <div
            class="wm-family-card-slot relative isolate group"
            class:is-missing={view.status === 'missing'}
            class:is-cover-card={editing && isCover}
          >
            <FamilyCard {view} />
            {#if !editing && view.status === 'missing' && view.friends.length}
              <FriendList cardId={view.card.card_id} friends={view.friends} onChange={act} />
            {/if}
            {#if editing}
              <div class="wm-family-edit-controls">
                <button
                  type="button"
                  class="wm-family-cover-button"
                  class:is-selected={isCover}
                  disabled={isCover}
                  onclick={() => act(() => send({ type: 'families:set-cover', family_id: family.family_id, card_id: view.card.card_id }))}
                >
                  {isCover ? '★ Image actuelle' : '☆ Utiliser comme image'}
                </button>
                <button
                  type="button"
                  class="wm-family-card-remove"
                  onclick={() => act(() => send({ type: 'families:remove-card', family_id: family.family_id, card_id: view.card.card_id }))}
                >
                  Retirer
                </button>
              </div>
            {/if}
          </div>
        {/each}
      </div>
      {#if visible.length > shown && !(marketMode && !editing)}
        <button type="button" class="wm-family-secondary wm-family-more" onclick={() => (shown += CARD_BATCH)}>
          Afficher plus
        </button>
      {/if}
    </div>
  {:else}
    <div class="wm-family-detail-empty"><span>Chargement…</span></div>
  {/if}
</div>

{#if modal === 'create'}
  <FamilyNameModal
    title="Créer une famille"
    description="Crée la famille vide, puis choisis ses cartes."
    submitLabel="Créer"
    onSubmit={createFamily}
    onClose={() => (modal = null)}
  />
{:else if modal === 'rename' && detail}
  <FamilyNameModal
    title="Renommer la famille"
    description="Le nouveau nom remplace l’ancien."
    initial={detail.family.name}
    submitLabel="Renommer"
    onSubmit={renameFamily}
    onClose={() => (modal = null)}
  />
{:else if modal === 'delete' && detail}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="wm-family-modal-overlay" onclick={(event) => event.target === event.currentTarget && (modal = null)}>
    <div class="wm-family-modal" role="alertdialog" aria-modal="true" aria-label="Supprimer la famille">
      <h2>Supprimer « {detail.family.name} » ?</h2>
      <p>La famille et sa liste de cartes sont effacées. Tes cartes ne sont pas touchées.</p>
      <div class="wm-family-modal-actions">
        <button type="button" class="wm-family-secondary" onclick={() => (modal = null)}>Annuler</button>
        <button type="button" class="wm-family-danger" onclick={deleteFamily}>Supprimer</button>
      </div>
    </div>
  </div>
{:else if modal === 'transfer' && familyId === null}
  <FamilyTransferModal families={families ?? []} onChanged={() => void load()} onClose={() => (modal = null)} />
{:else if modal === 'wishlist' && familyId === null}
  <WishlistSyncModal onChanged={() => void load()} onClose={() => (modal = null)} />
{:else if (modal === 'tag-sync' || modal === 'tag-import') && familyId && tagState}
  <FamilyTagModal
    mode={modal === 'tag-sync' ? 'sync' : 'import'}
    familyId={familyId}
    {tagState}
    onChanged={() => void load()}
    onClose={() => (modal = null)}
  />
{:else if modal === 'add' && familyId}
  <AddCardsModal familyId={familyId} onChanged={() => void load()} onClose={() => (modal = null)} />
{/if}
