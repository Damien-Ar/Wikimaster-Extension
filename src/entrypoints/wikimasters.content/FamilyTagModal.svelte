<script lang="ts">
  import { onMount } from 'svelte';
  import { sendToWishlist, WISHLIST_STOP_MESSAGES, WishlistAbortedError, type WishlistSendProgress, type WishlistSendResult } from '@/lib/families/wishlist';
  import type { FamilyTagState, TagCardGroup } from '@/lib/messages';
  import { errorText, send } from './familiesRoute';
  import { requestTagCopy } from './tagging';

  // Famille ↔ étiquette, toujours avec un aperçu avant d'agir.
  // sync : pose et retire l'étiquette sur le site, une requête à la fois (mêmes pauses que la liste de souhaits) ;
  // fermer la fenêtre arrête l'envoi. import : ajoute à la famille les cartes étiquetées (n'en retire aucune).
  let { mode, familyId, tagState, onChanged, onClose }: {
    mode: 'sync' | 'import';
    familyId: string;
    tagState: FamilyTagState;
    onChanged: () => void;
    onClose: () => void;
  } = $props();

  // Aperçu figé à l'ouverture : on envoie exactement ce qui est montré.
  // svelte-ignore state_referenced_locally
  const { tag_id, add, remove, importable, tags } = tagState;
  const tagName = tags.find((t) => t.tag_id === tag_id)?.name ?? '';
  const operations = [
    ...add.flatMap((g) => g.copy_ids.map((id) => `add:${id}`)),
    ...remove.flatMap((g) => g.copy_ids.map((id) => `remove:${id}`)),
  ];
  const copies = (list: TagCardGroup[]) => list.reduce((n, g) => n + g.copy_ids.length, 0);
  const plural = (n: number, word: string) => `${n.toLocaleString('fr-FR')} ${word}${n > 1 ? 's' : ''}`;
  const time = new Intl.DateTimeFormat('fr-FR', { timeStyle: 'medium' });

  let running = $state(false);
  let progress = $state<WishlistSendProgress | null>(null);
  let result = $state<WishlistSendResult | null>(null);
  let imported = $state<number | null>(null);
  let error = $state<string | null>(null);
  let controller: AbortController | null = null;

  async function synchronize() {
    if (running || !tag_id) return;
    controller = new AbortController();
    running = true;
    error = null;
    try {
      result = await sendToWishlist({
        card_ids: operations,
        signal: controller.signal,
        add: (operation) => {
          const [op, copyId] = [operation.slice(0, operation.indexOf(':')), operation.slice(operation.indexOf(':') + 1)];
          return requestTagCopy(op as 'add' | 'remove', copyId, tag_id);
        },
        onProgress: (next) => (progress = next),
      });
    } catch (err) {
      if (!(err instanceof WishlistAbortedError)) error = errorText(err);
    } finally {
      running = false;
      onChanged();
    }
  }

  async function importCards() {
    if (running) return;
    running = true;
    error = null;
    try {
      imported = await send<number>({ type: 'families:add-cards', family_id: familyId, card_ids: importable.map((g) => g.card_id) });
      onChanged();
    } catch (err) {
      error = errorText(err);
    }
    running = false;
  }

  const done = $derived(result !== null || imported !== null);

  onMount(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      controller?.abort();
    };
  });
</script>

{#snippet preview(title: string, list: TagCardGroup[])}
  {#if list.length}
    <h3>{title}</h3>
    <div class="wm-family-transfer-list">
      {#each list as group (group.card_id)}
        <div class="wm-family-transfer-row">
          <span class="wm-family-transfer-name">{group.name}</span>
          <span class="wm-family-transfer-meta">{plural(group.copy_ids.length, 'exemplaire')}</span>
        </div>
      {/each}
    </div>
  {/if}
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="wm-family-modal-overlay" onclick={(event) => event.target === event.currentTarget && !running && onClose()}>
  <div class="wm-family-modal wm-family-share-modal wm-family-transfer-modal" role="dialog" aria-modal="true" aria-label={`Étiquette ${tagName}`}>
    {#if mode === 'sync'}
      <h2>Synchroniser l’étiquette « {tagName} »</h2>
      <p>La famille fait foi. La collection utilisée est celle de l’extension.</p>
      {@render preview(`À ajouter (${plural(copies(add), 'exemplaire')})`, add)}
      {@render preview(`À retirer (${plural(copies(remove), 'exemplaire')})`, remove)}
      {#if !operations.length}
        <div class="wm-family-transfer-empty">Aucun écart : l’étiquette est à jour.</div>
      {/if}
    {:else}
      <h2>Importer les cartes étiquetées « {tagName} »</h2>
      <p>Ces cartes seront ajoutées à la famille. Aucune carte n’est retirée.</p>
      {@render preview(`À importer (${plural(importable.length, 'carte')})`, importable)}
      {#if !importable.length}
        <div class="wm-family-transfer-empty">Toutes les cartes étiquetées sont déjà dans la famille.</div>
      {/if}
    {/if}

    {#if error}
      <div class="wm-family-modal-status" data-mode="error">{error}</div>
    {:else if progress?.waitingUntil}
      <div class="wm-family-modal-status">Le site demande une pause : reprise vers {time.format(progress.waitingUntil)}…</div>
    {:else if running && progress}
      <div class="wm-family-modal-status">{progress.done} / {progress.total}…</div>
    {/if}
    {#if result}
      <ul class="wm-family-transfer-summary">
        <li>{result.added.length + result.duplicates.length} réussie(s), {result.failed.length} en échec.</li>
        {#if result.stopped}
          <li class="is-warning">Arrêt, {result.remaining.length} non envoyée(s) : {WISHLIST_STOP_MESSAGES[result.stopped]}</li>
        {/if}
      </ul>
    {/if}
    {#if imported !== null}
      <div class="wm-family-modal-status" data-mode="success">{plural(imported, 'carte')} ajoutée{imported > 1 ? 's' : ''} à la famille.</div>
    {/if}

    <div class="wm-family-modal-actions">
      <button type="button" class="wm-family-secondary" onclick={onClose}>{running ? 'Arrêter' : 'Fermer'}</button>
      {#if !done}
        <button
          type="button"
          class="wm-family-primary"
          disabled={running || !(mode === 'sync' ? operations.length : importable.length)}
          onclick={() => void (mode === 'sync' ? synchronize() : importCards())}
        >
          {mode === 'sync' ? `Synchroniser (${operations.length})` : `Importer (${importable.length})`}
        </button>
      {/if}
    </div>
  </div>
</div>
