<script lang="ts">
  import { onMount } from 'svelte';
  import { parseUserIdFromCookies } from '@/lib/api/user';
  import { SITE_RARITY_ORDER } from '@/lib/cards/catalog';
  import {
    cardsOutsideFamilies,
    cardsToAdd,
    loadWishlist,
    sendToWishlist,
    withAddedCards,
    WISHLIST_FAMILY_DEFAULT_NAME,
    WISHLIST_STOP_MESSAGES,
    WishlistAbortedError,
    type WishlistLoadProgress,
    type WishlistLoadResult,
    type WishlistSendProgress,
    type WishlistSendResult,
  } from '@/lib/families/wishlist';
  import type { WishlistFamilies, WishlistIntoFamilyResult, WishlistPageOutcome } from '@/lib/messages';
  import RarityPill from './RarityPill.svelte';
  import { errorText, send } from './familiesRoute';
  import { addToWishlist } from './wishlistAdd';

  // Familles → liste de souhaits du site (fenêtre ouverte depuis la liste des familles).
  // Étape 1 : lecture de toute la liste dès l'ouverture, puis résumé (nombre de cartes, répartition par rareté).
  // La boucle tourne ici (une page par message au service worker, qui lit le site avec ses cookies et enregistre
  // les cartes) : fermer la fenêtre l'arrête.
  // Étape 2 : cases à cocher par famille ; « Synchroniser » ajoute à la liste les cartes des familles cochées qui n'y
  // sont pas, une requête Supabase à la fois partie de la page. Fermer la fenêtre arrête aussi l'envoi.
  // Étape 3 : les cartes de la liste qui ne sont dans aucune famille sont chargées dans une famille existante ou
  // nouvelle (service worker, sans requête au site) ; onChanged relit la liste des familles.
  let { onChanged, onClose }: { onChanged: () => void; onClose: () => void } = $props();

  let progress = $state<WishlistLoadProgress | null>(null);
  let result = $state<WishlistLoadResult | null>(null);
  let error = $state<string | null>(null);
  let running = $state(false);
  let controller: AbortController | null = null;

  // Familles et envoi.
  let families = $state<WishlistFamilies | null>(null);
  let familiesError = $state<string | null>(null);
  let selected = $state(new Set<string>());
  /** Case « Inclure les cartes déjà possédées » : décochée, les cartes possédées ne sont pas envoyées. */
  let includeOwned = $state(false);
  let sending = $state(false);
  let sendProgress = $state<WishlistSendProgress | null>(null);
  let sendResult = $state<WishlistSendResult | null>(null);
  let sendError = $state<string | null>(null);
  let sendController: AbortController | null = null;

  // Chargement dans une famille.
  let target = $state<'new' | 'existing'>('new');
  let newName = $state(WISHLIST_FAMILY_DEFAULT_NAME);
  let targetFamilyId = $state('');
  let loadingInto = $state(false);
  let intoResult = $state<WishlistIntoFamilyResult | null>(null);
  let intoError = $state<string | null>(null);

  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    selected = next;
  };

  async function loadFamilies() {
    try {
      families = await send<WishlistFamilies>({ type: 'families:wishlist-families' });
      const ids = families.families.map((f) => f.family_id);
      if (!ids.includes(targetFamilyId)) targetFamilyId = ids[0] ?? '';
    } catch (err) {
      familiesError = errorText(err);
    }
  }

  async function run() {
    controller?.abort();
    const current = new AbortController();
    controller = current;
    running = true;
    error = null;
    result = null;
    progress = null;
    try {
      const loaded = await loadWishlist({
        signal: current.signal,
        fetchPage: (page) => send<WishlistPageOutcome>({ type: 'cards:wishlist-page', page }),
        onProgress: (next) => {
          if (!current.signal.aborted) progress = next;
        },
      });
      if (current.signal.aborted) return;
      result = loaded;
    } catch (err) {
      if (current.signal.aborted || err instanceof WishlistAbortedError) return;
      error = errorText(err);
    } finally {
      if (controller === current) running = false;
    }
  }

  async function synchronize() {
    if (sending || running || loadingInto || !result || !families || !toAdd.length) return;
    const card_ids = toAdd;
    const rarities = families.rarities;
    const current = new AbortController();
    sendController = current;
    sending = true;
    sendError = null;
    sendResult = null;
    sendProgress = null;
    // Id du joueur : cookie de session du site ; à défaut (null), la page le tire du jeton Supabase capturé.
    const user_id = parseUserIdFromCookies(document.cookie);
    try {
      const done = await sendToWishlist({
        card_ids,
        signal: current.signal,
        add: (card_id) => addToWishlist(user_id, card_id),
        onProgress: (next) => {
          if (!current.signal.aborted) sendProgress = next;
        },
      });
      if (current.signal.aborted) return;
      if (done.failed.length) console.warn('[WikiMasters] liste de souhaits : cartes non ajoutées', done.failed);
      if (result) result = withAddedCards(result, done, rarities);
      sendResult = done;
    } catch (err) {
      if (current.signal.aborted || err instanceof WishlistAbortedError) return;
      sendError = errorText(err);
    } finally {
      if (sendController === current) sending = false;
    }
  }

  async function loadIntoFamily() {
    if (loadingInto || sending || running || !result || !outside.length) return;
    if (target === 'existing' && !targetFamilyId) return;
    if (target === 'new' && !newName.trim()) {
      intoError = 'Donne un nom à la famille.';
      return;
    }
    loadingInto = true;
    intoError = null;
    intoResult = null;
    try {
      // Les ids envoyés sont ceux des cartes lues (enregistrées dans cards) ; le service worker recalcule
      // « dans aucune famille » au moment du clic.
      intoResult = await send<WishlistIntoFamilyResult>({
        type: 'families:load-wishlist',
        card_ids: result.cards.map((c) => c.card_id),
        target: target === 'existing' ? { family_id: targetFamilyId } : { name: newName },
      });
      if (intoResult.family_id) onChanged();
      await loadFamilies();
    } catch (err) {
      intoError = errorText(err);
    }
    loadingInto = false;
  }

  onMount(() => {
    void run();
    void loadFamilies();
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      controller?.abort();
      sendController?.abort();
    };
  });

  const plural = (n: number, word: string) => `${n.toLocaleString('fr-FR')} ${word}${n > 1 ? 's' : ''}`;
  const time = new Intl.DateTimeFormat('fr-FR', { timeStyle: 'medium' });

  const total = $derived(result?.total ?? progress?.total ?? null);
  const counts = $derived(SITE_RARITY_ORDER.filter((r) => result?.rarityCounts[r]).map((r) => [r, result!.rarityCounts[r]!] as const));

  /** Cartes lues de la liste qui ne sont dans aucune famille (les ids jamais lus, sans fiche, ne sont pas chargés). */
  const outside = $derived(result && families ? cardsOutsideFamilies(result.cards.map((c) => c.card_id), families.families) : []);

  const toAdd = $derived(
    result && families ? cardsToAdd(families.families, selected, result.card_ids, { owned: families.owned, includeOwned }) : [],
  );

  const sendStatus = $derived.by(() => {
    if (sendError) return sendError;
    if (sendProgress?.waitingUntil) return `Le site demande une pause : reprise vers ${time.format(sendProgress.waitingUntil)}…`;
    if (sending && sendProgress) {
      const extra = [
        sendProgress.duplicates ? `${sendProgress.duplicates} déjà présente${sendProgress.duplicates > 1 ? 's' : ''}` : '',
        sendProgress.failed ? `${sendProgress.failed} en échec` : '',
      ].filter(Boolean);
      return `${sendProgress.added.toLocaleString('fr-FR')} / ${sendProgress.total.toLocaleString('fr-FR')} ajoutée${sendProgress.added > 1 ? 's' : ''}${extra.length ? ` (${extra.join(', ')})` : ''}…`;
    }
    if (sending) return 'Envoi…';
    return null;
  });

  const status = $derived.by(() => {
    if (error) return error;
    if (progress?.waitingUntil) return `Le site demande une pause : reprise vers ${time.format(progress.waitingUntil)}…`;
    if (running) {
      const read = progress?.cards.length ?? 0;
      return `Page ${(progress?.pages ?? 0) + 1}… ${plural(read, 'carte')} lue${read > 1 ? 's' : ''}${total !== null ? ` sur ${total.toLocaleString('fr-FR')}` : ''}.`;
    }
    return null;
  });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="wm-family-modal-overlay" onclick={(event) => event.target === event.currentTarget && onClose()}>
  <div
    class="wm-family-modal wm-family-share-modal wm-family-transfer-modal wm-family-wishlist-modal"
    role="dialog"
    aria-modal="true"
    aria-label="Synchroniser avec la liste de souhaits"
  >
    <h2>Synchroniser avec la liste de souhaits</h2>
    <p>À gauche, envoyer des familles vers ta liste de souhaits du site (rien n’est retiré) ; à droite, ranger dans une famille les cartes de la liste qui n’en ont pas.</p>

    {#if result}
      <div class="wm-family-wishlist-head">
        <strong>{plural(result.card_ids.length, 'carte')}</strong>
        {#each counts as [rarity, count] (rarity)}
          <span class="wm-family-wishlist-count"><RarityPill {rarity} /> {count.toLocaleString('fr-FR')}</span>
        {/each}
      </div>
    {/if}

    <div class="wm-family-modal-status" data-mode={error ? 'error' : undefined}>{status ?? ''}</div>

    {#if result && !result.card_ids.length}
      <div class="wm-family-transfer-empty">Ta liste de souhaits est vide.</div>
    {/if}
    {#if result?.stoppedOnEmpty}
      <div class="wm-family-transfer-note">Lecture arrêtée sur une page vide : la liste est peut-être incomplète.</div>
    {/if}

    {#if familiesError}
      <div class="wm-family-modal-status" data-mode="error">{familiesError}</div>
    {:else if families}
      <div class="wm-family-wishlist-columns">
        <section class="wm-family-wishlist-section">
          <h3>Familles → liste de souhaits</h3>
          {#if !families.families.length}
            <div class="wm-family-transfer-empty">Aucune famille pour l’instant.</div>
          {:else}
            <div class="wm-family-transfer-tools">
              <button
                type="button"
                class="wm-family-link-button"
                disabled={sending}
                onclick={() => (selected = new Set(families?.families.map((f) => f.family_id)))}
              >
                Tout cocher
              </button>
              <button type="button" class="wm-family-link-button" disabled={sending} onclick={() => (selected = new Set())}>
                Tout décocher
              </button>
              <span>{selected.size} / {families.families.length}</span>
            </div>
            <div class="wm-family-transfer-list">
              {#each families.families as family (family.family_id)}
                <label class="wm-family-transfer-row">
                  <input
                    type="checkbox"
                    checked={selected.has(family.family_id)}
                    disabled={sending}
                    onchange={(event) => toggle(family.family_id, event.currentTarget.checked)}
                  />
                  <span class="wm-family-transfer-name">{family.name}</span>
                  <span class="wm-family-transfer-meta">{plural(family.card_ids.length, 'carte')}</span>
                </label>
              {/each}
            </div>
            <label class="wm-family-wishlist-option">
              <input type="checkbox" bind:checked={includeOwned} disabled={sending} />
              Inclure les cartes déjà possédées
            </label>
            <div class="wm-family-transfer-note">
              {#if !result}
                Lecture de la liste de souhaits en cours…
              {:else if !selected.size}
                Coche au moins une famille.
              {:else if toAdd.length}
                {plural(toAdd.length, 'carte')} à ajouter à la liste de souhaits.
              {:else}
                Rien à ajouter : les cartes de ces familles sont déjà dans la liste de souhaits{includeOwned ? '' : ' ou déjà possédées'}.
              {/if}
            </div>
          {/if}

          {#if sendStatus}
            <div class="wm-family-modal-status" data-mode={sendError ? 'error' : undefined}>{sendStatus}</div>
          {/if}
          {#if sendResult}
            <ul class="wm-family-transfer-summary">
              <li>
                {plural(sendResult.added.length, 'carte')} ajoutée{sendResult.added.length > 1 ? 's' : ''},
                {sendResult.duplicates.length} déjà présente{sendResult.duplicates.length > 1 ? 's' : ''},
                {sendResult.failed.length} en échec{sendResult.failed.length ? ' (ids en console)' : ''}.
              </li>
              {#if sendResult.stopped}
                <li class="is-warning">
                  Envoi arrêté, {plural(sendResult.remaining.length, 'carte')} non envoyée{sendResult.remaining.length > 1 ? 's' : ''} :
                  {WISHLIST_STOP_MESSAGES[sendResult.stopped]}
                </li>
              {/if}
            </ul>
          {/if}
          <button
            type="button"
            class="wm-family-primary"
            disabled={running || sending || loadingInto || !result || !families || !toAdd.length}
            onclick={() => void synchronize()}
          >
            Synchroniser{toAdd.length ? ` (${toAdd.length})` : ''}
          </button>
        </section>

        <section class="wm-family-wishlist-section">
          <h3>Liste de souhaits → famille</h3>
          <div class="wm-family-transfer-note">
            {#if !result}
              Lecture de la liste de souhaits en cours…
            {:else}
              {plural(outside.length, 'carte')} de la liste {outside.length > 1 ? 'ne sont' : 'n’est'} dans aucune famille.
            {/if}
          </div>
          <div class="wm-family-wishlist-target">
            <label class="wm-family-wishlist-option">
              <input type="radio" name="wm-wishlist-target" value="new" bind:group={target} disabled={loadingInto} />
              Nouvelle famille
            </label>
            <input
              type="text"
              aria-label="Nom de la nouvelle famille"
              maxlength="80"
              autocomplete="off"
              bind:value={newName}
              disabled={loadingInto || target !== 'new'}
            />
            <label class="wm-family-wishlist-option">
              <input
                type="radio"
                name="wm-wishlist-target"
                value="existing"
                bind:group={target}
                disabled={loadingInto || !families.families.length}
              />
              Famille existante
            </label>
            <select
              aria-label="Famille existante"
              bind:value={targetFamilyId}
              disabled={loadingInto || target !== 'existing' || !families.families.length}
            >
              {#each families.families as family (family.family_id)}
                <option value={family.family_id}>{family.name} ({family.card_ids.length})</option>
              {/each}
            </select>
          </div>
          {#if intoError}
            <div class="wm-family-modal-status" data-mode="error">{intoError}</div>
          {:else if intoResult}
            <div class="wm-family-modal-status" data-mode="success">
              {#if intoResult.family_id}
                {plural(intoResult.added, 'carte')} ajoutée{intoResult.added > 1 ? 's' : ''} à la famille {intoResult.name}{intoResult.created
                  ? ' (créée)'
                  : ''}.
              {:else}
                Aucune carte à charger : aucune famille créée.
              {/if}
            </div>
          {/if}
          <button
            type="button"
            class="wm-family-primary"
            disabled={loadingInto || sending || running || !result || !outside.length || (target === 'existing' && !targetFamilyId)}
            onclick={() => void loadIntoFamily()}
          >
            Charger dans la famille{outside.length ? ` (${outside.length})` : ''}
          </button>
        </section>
      </div>
    {/if}

    <div class="wm-family-modal-actions">
      <button type="button" class="wm-family-secondary" disabled={running || sending || loadingInto} onclick={() => void run()} title="Relit la liste de souhaits du site (pas les familles ni la collection)">Recharger la liste de souhaits</button>
      <button type="button" class="wm-family-secondary" onclick={onClose}>Fermer</button>
    </div>
  </div>
</div>
