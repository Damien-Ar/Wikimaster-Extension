<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { FamilySummary } from '@/lib/families/families';
  import {
    FAMILY_FILE_MAX_BYTES,
    familyFileName,
    familyFileText,
    type ConflictChoice,
    type FamilyFileEntry,
    type ImportPreview,
    type ImportResult,
    type MissingCardsLoad,
  } from '@/lib/families/transfer';
  import { errorText, send } from './familiesRoute';
  import { downloadText, loadImportedCards } from './familyTransfer';

  // Export et import des familles en fichier JSON (fenêtre de la liste des familles).
  let {
    families,
    onChanged,
    onClose,
  }: {
    families: FamilySummary[];
    onChanged: () => void;
    onClose: () => void;
  } = $props();

  type Step = 'export' | 'import' | 'working' | 'done';
  let step = $state<Step>('export');
  let status = $state<string | null>(null);
  let error = $state<string | null>(null);
  let busy = $state(false);

  // Export : toutes les familles cochées au départ.
  let selected = $state(untrack(() => new Set(families.map((f) => f.family_id))));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    selected = next;
  };

  // Import.
  let fileInput: HTMLInputElement | undefined = $state();
  let fileName = $state('');
  let fileText = $state('');
  let preview = $state<ImportPreview | null>(null);
  let choices = $state<Record<number, ConflictChoice>>({});
  let result = $state<ImportResult | null>(null);
  let cardsLoad = $state<MissingCardsLoad | null>(null);
  /** Cartes des familles inconnues de l'extension (import fait sans session du site). */
  let unknownCards = $state<string[]>([]);

  const conflicts = $derived(preview?.items.filter((i) => i.existing) ?? []);
  const fresh = $derived(preview?.items.filter((i) => !i.existing) ?? []);

  const dateTime = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
  const formatDate = (ms: number | null) => (ms === null ? 'date inconnue' : dateTime.format(ms));
  const plural = (n: number, word: string) => `${n.toLocaleString('fr-FR')} ${word}${n > 1 ? 's' : ''}`;

  async function refreshUnknown() {
    try {
      unknownCards = await send<string[]>({ type: 'families:unknown-cards' });
    } catch {
      unknownCards = [];
    }
  }

  onMount(() => {
    void refreshUnknown();
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && step !== 'working' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  async function download() {
    if (busy || !selected.size) return;
    busy = true;
    error = null;
    try {
      const entries = await send<FamilyFileEntry[]>({ type: 'families:export', family_ids: [...selected] });
      const name = familyFileName();
      downloadText(familyFileText(entries), name);
      status = `${plural(entries.length, 'famille')} dans ${name}.`;
    } catch (err) {
      error = errorText(err);
    }
    busy = false;
  }

  async function pickFile(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    error = null;
    status = null;
    if (file.size > FAMILY_FILE_MAX_BYTES) {
      error = 'Fichier trop gros (5 Mo au plus).';
      return;
    }
    busy = true;
    try {
      const text = await file.text();
      const found = await send<ImportPreview>({ type: 'families:import-preview', text });
      fileName = file.name;
      fileText = text;
      preview = found;
      // Par défaut, une famille déjà présente est dupliquée : rien n'est perdu sans choix explicite.
      choices = Object.fromEntries(found.items.filter((i) => i.existing).map((i) => [i.index, 'duplicate' as ConflictChoice]));
      step = 'import';
    } catch (err) {
      error = errorText(err);
    }
    busy = false;
  }

  const chooseAll = (choice: ConflictChoice) => {
    choices = Object.fromEntries(conflicts.map((i) => [i.index, choice]));
  };

  async function loadCards(ids: string[]) {
    status = `Lecture de ${plural(ids.length, 'carte')} sur le site…`;
    const load = await loadImportedCards(ids, (done, total) => {
      status = `Lecture des cartes sur le site : lot ${done} / ${total}…`;
    });
    status = null;
    return load;
  }

  async function runImport() {
    if (busy || !preview) return;
    busy = true;
    error = null;
    step = 'working';
    status = 'Import des familles…';
    try {
      result = await send<ImportResult>({ type: 'families:import', text: fileText, choices: $state.snapshot(choices) });
      onChanged();
      cardsLoad = result.missing_card_ids.length ? await loadCards(result.missing_card_ids) : null;
      if (cardsLoad?.loaded.length) onChanged();
      step = 'done';
    } catch (err) {
      error = errorText(err);
      step = result ? 'done' : 'import';
    }
    status = null;
    busy = false;
    void refreshUnknown();
  }

  /** Charge les cartes des familles encore inconnues (après un import sans session du site). */
  async function loadUnknown() {
    if (busy) return;
    busy = true;
    error = null;
    const ids = unknownCards;
    step = 'working';
    try {
      result = null;
      cardsLoad = await loadCards(ids);
      if (cardsLoad.loaded.length) onChanged();
      step = 'done';
    } catch (err) {
      error = errorText(err);
      step = 'export';
    }
    status = null;
    busy = false;
    void refreshUnknown();
  }

  function backToExport() {
    step = 'export';
    preview = null;
    result = null;
    cardsLoad = null;
    error = null;
    status = null;
    selected = new Set(families.map((f) => f.family_id));
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="wm-family-modal-overlay" onclick={(event) => event.target === event.currentTarget && step !== 'working' && onClose()}>
  <div class="wm-family-modal wm-family-share-modal wm-family-transfer-modal" role="dialog" aria-modal="true" aria-label="Exporter ou importer des familles">
    <input bind:this={fileInput} type="file" accept=".json,application/json" hidden onchange={pickFile} />

    {#if step === 'export'}
      <h2>Exporter / importer les familles</h2>
      <p>
        Le fichier JSON garde, pour chaque famille, son nom, ses cartes, son image et sa date de modification. Tes
        exemplaires ne sont pas inclus.
      </p>
      {#if families.length}
        <div class="wm-family-transfer-tools">
          <button type="button" class="wm-family-link-button" onclick={() => (selected = new Set(families.map((f) => f.family_id)))}>
            Tout cocher
          </button>
          <button type="button" class="wm-family-link-button" onclick={() => (selected = new Set())}>Tout décocher</button>
          <span>{selected.size} / {families.length}</span>
        </div>
        <div class="wm-family-transfer-list">
          {#each families as family (family.family_id)}
            <label class="wm-family-transfer-row">
              <input
                type="checkbox"
                checked={selected.has(family.family_id)}
                onchange={(event) => toggle(family.family_id, event.currentTarget.checked)}
              />
              <span class="wm-family-transfer-name">{family.name}</span>
              <span class="wm-family-transfer-meta">{plural(family.total, 'carte')} • {formatDate(family.updated_at)}</span>
            </label>
          {/each}
        </div>
      {:else}
        <div class="wm-family-transfer-empty">Aucune famille à exporter pour l’instant.</div>
      {/if}
      {#if unknownCards.length}
        <div class="wm-family-transfer-note">
          {plural(unknownCards.length, 'carte')} de tes familles {unknownCards.length > 1 ? 'sont inconnues' : 'est inconnue'} de
          l’extension (non {unknownCards.length > 1 ? 'affichées' : 'affichée'}).
          <button type="button" class="wm-family-link-button" disabled={busy} onclick={loadUnknown}>Les lire sur le site</button>
        </div>
      {/if}
      <div class="wm-family-modal-status" data-mode={error ? 'error' : status ? 'success' : undefined}>{error ?? status ?? ''}</div>
      <div class="wm-family-modal-actions wm-family-transfer-actions">
        <button type="button" class="wm-family-secondary" disabled={busy} onclick={() => fileInput?.click()}>Importer un fichier</button>
        <span></span>
        <button type="button" class="wm-family-secondary" onclick={onClose}>Fermer</button>
        {#if families.length}
          <button type="button" class="wm-family-primary" disabled={busy || !selected.size} onclick={download}>
            Télécharger ({selected.size})
          </button>
        {/if}
      </div>
    {:else if step === 'import' && preview}
      <h2>Importer des familles</h2>
      <p>
        {fileName} : {plural(preview.items.length, 'famille')}{conflicts.length
          ? `, dont ${conflicts.length} déjà présente${conflicts.length > 1 ? 's' : ''}`
          : ''}.
        {#if preview.missing_cards}
          {plural(preview.missing_cards, 'carte')} inconnue{preview.missing_cards > 1 ? 's' : ''} de l’extension
          {preview.missing_cards > 1 ? 'seront lues' : 'sera lue'} sur le site.
        {/if}
      </p>
      {#if conflicts.length}
        <div class="wm-family-transfer-tools">
          <strong>Déjà présentes</strong>
          <button type="button" class="wm-family-link-button" onclick={() => chooseAll('overwrite')}>Tout écraser</button>
          <button type="button" class="wm-family-link-button" onclick={() => chooseAll('duplicate')}>Tout dupliquer</button>
        </div>
        <div class="wm-family-transfer-list">
          {#each conflicts as item (item.index)}
            {@const existing = item.existing!}
            {@const fileNewer = item.updated_at !== null && item.updated_at > existing.updated_at}
            <div class="wm-family-transfer-conflict">
              <div class="wm-family-transfer-versions">
                <span>
                  <em>Fichier</em>
                  <strong>{item.name}</strong>
                  {plural(item.cards, 'carte')} • {formatDate(item.updated_at)}{fileNewer ? ' • plus récente' : ''}
                </span>
                <span>
                  <em>Actuelle</em>
                  <strong>{existing.name}</strong>
                  {plural(existing.cards, 'carte')} • {formatDate(existing.updated_at)}{!fileNewer && item.updated_at !== existing.updated_at
                    ? ' • plus récente'
                    : ''}
                </span>
              </div>
              <div class="wm-family-transfer-choice">
                <label>
                  <input type="radio" name={`wm-import-${item.index}`} value="overwrite" bind:group={choices[item.index]} />
                  Écraser
                </label>
                <label>
                  <input type="radio" name={`wm-import-${item.index}`} value="duplicate" bind:group={choices[item.index]} />
                  Dupliquer
                </label>
              </div>
            </div>
          {/each}
        </div>
        <div class="wm-family-share-meta">Écraser : la famille actuelle prend le nom, les cartes et l’image du fichier. Dupliquer : une nouvelle famille est créée.</div>
      {/if}
      {#if fresh.length}
        <div class="wm-family-transfer-note">
          {fresh.length > 1 ? 'Nouvelles familles' : 'Nouvelle famille'} : {fresh.map((i) => `${i.name} (${i.cards})`).join(', ')}
        </div>
      {/if}
      <div class="wm-family-modal-status" data-mode={error ? 'error' : undefined}>{error ?? ''}</div>
      <div class="wm-family-modal-actions">
        <button type="button" class="wm-family-secondary" onclick={backToExport}>Retour</button>
        <button type="button" class="wm-family-primary" disabled={busy} onclick={runImport}>Importer</button>
      </div>
    {:else if step === 'working'}
      <h2>Import en cours</h2>
      <div class="wm-family-modal-status">{status ?? 'Patiente…'}</div>
    {:else}
      <h2>{result ? 'Import terminé' : 'Lecture des cartes terminée'}</h2>
      <ul class="wm-family-transfer-summary">
        {#if result}
          <li>
            {plural(result.created, 'famille')} créée{result.created > 1 ? 's' : ''}, {result.overwritten} écrasée{result.overwritten > 1 ? 's' : ''},
            {result.duplicated} dupliquée{result.duplicated > 1 ? 's' : ''}.
          </li>
          {#if result.tags_skipped.length}
            <li class="is-warning">Étiquette inconnue ou déjà liée, lien non repris : {result.tags_skipped.join(', ')}.</li>
          {/if}
        {/if}
        {#if cardsLoad}
          <li>{plural(cardsLoad.loaded.length, 'carte')} chargée{cardsLoad.loaded.length > 1 ? 's' : ''} depuis le site.</li>
          {#if cardsLoad.notFound.length}
            <li>
              {plural(cardsLoad.notFound.length, 'carte')} introuvable{cardsLoad.notFound.length > 1 ? 's' : ''} sur le site (gardée{cardsLoad.notFound.length > 1 ? 's' : ''}
              dans les familles, non affichée{cardsLoad.notFound.length > 1 ? 's' : ''}) :
              <code class="wm-family-transfer-ids">{cardsLoad.notFound.join(', ')}</code>
            </li>
          {/if}
          {#if cardsLoad.notLoaded.length}
            <li class="is-warning">
              {plural(cardsLoad.notLoaded.length, 'carte')} non chargée{cardsLoad.notLoaded.length > 1 ? 's' : ''}
              {#if cardsLoad.noSession}
                : l’extension n’a pas encore vu ta session du site. Ouvre le détail d’une carte dans Collection, reviens sur
                Familles sans recharger la page, puis « Exporter / importer » → « Les lire sur le site ».
              {:else}
                ({cardsLoad.error}). Réessaie plus tard depuis « Exporter / importer » → « Les lire sur le site ».
              {/if}
            </li>
          {/if}
        {:else if result}
          <li>Toutes les cartes étaient déjà connues.</li>
        {/if}
      </ul>
      <div class="wm-family-modal-status" data-mode={error ? 'error' : undefined}>{error ?? ''}</div>
      <div class="wm-family-modal-actions">
        {#if cardsLoad?.notLoaded.length && !cardsLoad.noSession}
          <button type="button" class="wm-family-secondary" disabled={busy} onclick={() => ((unknownCards = cardsLoad?.notLoaded ?? []), loadUnknown())}>
            Réessayer
          </button>
        {/if}
        <button type="button" class="wm-family-primary" onclick={onClose}>Fermer</button>
      </div>
    {/if}
  </div>
</div>
