<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { errorText } from './familiesRoute';

  // Création ou renommage d'une famille (fenêtre « Créer une famille » de l'ancienne extension).
  let {
    title,
    description,
    initial = '',
    submitLabel,
    onSubmit,
    onClose,
  }: {
    title: string;
    description: string;
    initial?: string;
    submitLabel: string;
    onSubmit: (name: string) => Promise<void>;
    onClose: () => void;
  } = $props();

  // Valeur de départ seulement : la saisie ne suit plus initial ensuite.
  let name = $state(untrack(() => initial));
  let error = $state<string | null>(null);
  let busy = $state(false);
  let input: HTMLInputElement | undefined = $state();

  onMount(() => input?.focus());

  async function submit() {
    if (busy) return;
    if (!name.trim()) {
      error = 'Entre un nom.';
      return;
    }
    busy = true;
    error = null;
    try {
      await onSubmit(name);
    } catch (err) {
      error = errorText(err);
      busy = false;
    }
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="wm-family-modal-overlay" onclick={(event) => event.target === event.currentTarget && onClose()}>
  <div class="wm-family-modal" role="dialog" aria-modal="true" aria-label={title}>
    <h2>{title}</h2>
    <p>{description}</p>
    <label>
      Nom
      <input
        bind:this={input}
        bind:value={name}
        type="text"
        placeholder="Ex. K-pop"
        autocomplete="off"
        maxlength="80"
        onkeydown={(event) => {
          if (event.key === 'Enter') void submit();
          if (event.key === 'Escape') onClose();
        }}
      />
    </label>
    <div class="wm-family-modal-status" data-mode={error ? 'error' : undefined}>{error ?? ''}</div>
    <div class="wm-family-modal-actions">
      <button type="button" class="wm-family-secondary" onclick={onClose}>Annuler</button>
      <button type="button" class="wm-family-primary" disabled={busy} onclick={submit}>{submitLabel}</button>
    </div>
  </div>
</div>
