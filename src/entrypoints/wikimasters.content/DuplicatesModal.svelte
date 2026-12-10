<script lang="ts">
  import RarityPill from './RarityPill.svelte';
  import { onDestroy, onMount } from 'svelte';
  import { humanElapsed } from '@/lib/collection/format';
  import { priceDetail, priceFlags } from '@/lib/prices/display';
  import { summarizeDuplicates, type DuplicateRow, type DuplicatesData } from '@/lib/collection/duplicates';
  import { refreshDuplicates } from './duplicates.svelte';
  import { sellRow, type SellButtonState, type SellOptions } from './selling';
  import { tagCopy } from './tagging';

  let { onClose }: { onClose: () => void } = $props();

  // Reprise de « Mes doublons » de l'ancienne extension (features/duplicates.js),
  // avec en plus la vente et les étiquettes directement depuis la liste.
  const DURATIONS: [number, string][] = [
    [10, '10 min'],
    [30, '30 min'],
    [60, '1 h'],
    [180, '3 h'],
    [360, '6 h'],
    [720, '12 h'],
  ];

  let data = $state<DuplicatesData | null>(null);
  let error = $state<string | null>(null);
  let loaded = $state(false);
  let price = $state('10');
  let duration = $state('60');
  let buttons = $state<Record<string, SellButtonState>>({});
  let confirm = $state<{ row: DuplicateRow; copy_id: string; stale: string[] } | null>(null);
  /** Étiquette en cours d'envoi ou en erreur, par carte. */
  let tagStatus = $state<Record<string, { busy: boolean; error: string | null }>>({});

  onMount(() => {
    refreshDuplicates()
      .then((d) => (data = d ? structuredClone($state.snapshot(d)) : null))
      .catch((err) => (error = err instanceof Error ? err.message : String(err)))
      .finally(() => (loaded = true));
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && !confirm && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  // Le compteur du bouton de la barre suit les ventes faites ici.
  onDestroy(() => void refreshDuplicates().catch(() => {}));

  /** Date d'ouverture de la fenêtre : référence des indicateurs ⏳ et « une seule vente ». */
  const now = Date.now();
  const formatW = (n: number) => `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n)} W`;
  const s = (n: number) => (n > 1 ? 's' : '');
  const saleValid = $derived(Number(price) > 0 && Number(duration) > 0);
  const tagById = $derived(new Map((data?.tags ?? []).map((t) => [t.tag_id, t])));

  const subtitle = $derived.by(() => {
    if (!data) return '';
    const summary = summarizeDuplicates(data.rows.filter((r) => r.copies > 1));
    const parts = [`${summary.cards} carte${s(summary.cards)} en double`, `${summary.extra_copies} exemplaire${s(summary.extra_copies)} en trop`];
    if (summary.priced_cards) {
      parts.push(
        `valeur des exemplaires en trop ≈ ${formatW(summary.extra_value)}${summary.priced_cards < summary.cards ? ` (${summary.priced_cards} cartes avec prix)` : ''}`,
      );
    }
    if (data.read_at) parts.push(`collection lue il y a ${humanElapsed(data.read_at, Date.now())}`);
    return parts.join(' • ');
  });

  /** Étiquettes présentes sur les exemplaires de la carte, avec le nombre d'exemplaires qui les portent. */
  function rowTags(row: DuplicateRow) {
    const counts = new Map<string, number>();
    for (const c of row.copies_detail) for (const t of c.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts].map(([tag_id, count]) => ({ tag_id, count, tag: tagById.get(tag_id) }));
  }

  /** Retire les exemplaires partis (vendus, absents) et met à jour les compteurs de la ligne. */
  function dropCopies(row: DuplicateRow, ids: string[]) {
    if (!ids.length) return;
    row.copies_detail = row.copies_detail.filter((c) => !ids.includes(c.copy_id));
    row.copies = row.copies_detail.length;
    row.extra_copies = Math.max(0, row.copies - 1);
    row.shiny_copies = row.copies_detail.filter((c) => c.shiny).length;
    row.starred = row.copies_detail.some((c) => c.starred);
    row.extra_value = row.average === null ? null : row.average * row.extra_copies;
  }

  async function sell(row: DuplicateRow, options: SellOptions = {}) {
    const { removed } = await sellRow(
      { card_id: row.card_id, name: row.name, copies: row.copies_detail },
      Number(price),
      Number(duration),
      options,
      (state) => {
        if (state) buttons[row.card_id] = state;
        else delete buttons[row.card_id];
      },
      (copy_id, stale) => (confirm = { row, copy_id, stale }),
    );
    dropCopies(row, removed);
  }

  function answerStarred(confirmed: boolean) {
    const pending = confirm;
    confirm = null;
    if (!pending) return;
    if (!confirmed) {
      delete buttons[pending.row.card_id];
      return;
    }
    void sell(pending.row, { allowStarred: true, copy_id: pending.copy_id, stale: pending.stale });
  }

  /** Ajout ou retrait sur tous les exemplaires de la carte concernés, un appel par exemplaire. */
  async function changeTag(row: DuplicateRow, op: 'add' | 'remove', tag_id: string) {
    const copies = row.copies_detail.filter((c) => (op === 'add' ? !c.tags.includes(tag_id) : c.tags.includes(tag_id)));
    if (!copies.length) return;
    tagStatus[row.card_id] = { busy: true, error: null };
    let error: string | null = null;
    for (const copy of copies) {
      try {
        await tagCopy(op, copy.copy_id, tag_id);
        copy.tags = op === 'add' ? [...copy.tags, tag_id] : copy.tags.filter((t) => t !== tag_id);
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }
    tagStatus[row.card_id] = { busy: false, error };
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="wm-modal-overlay wm-ranking-overlay" onclick={(event) => event.target === event.currentTarget && onClose()}>
  {#if loaded && (error || !data?.rows.length)}
    <div class="wm-modal wm-confirm-modal" role="dialog" aria-modal="true">
      <h2>{error ? 'Doublons indisponibles' : 'Aucun doublon trouvé'}</h2>
      <p>
        {error ??
          (data?.complete
            ? 'Ta collection ne contient aucune carte possédée en plusieurs exemplaires.'
            : 'Aucun doublon dans les cartes connues. La collection n’a pas encore été lue en entier : utilise « Charger la collection » avec « Toutes » pour la lire complètement, puis réessaie.')}
      </p>
      <div class="wm-modal-actions">
        <button type="button" class="wm-tool-button" onclick={onClose}>Fermer</button>
      </div>
    </div>
  {:else}
    <div class="wm-modal wm-ranking-modal wm-ranking-sales-enabled wm-duplicates-modal" role="dialog" aria-modal="true">
      <div class="wm-ranking-header">
        <div>
          <h2>Mes doublons</h2>
          <p>{data ? subtitle : 'Chargement…'}</p>
        </div>
        <button type="button" class="wm-ranking-close" aria-label="Fermer" onclick={onClose}>×</button>
      </div>

      {#if data && !data.complete}
        <div class="wm-ranking-cache-notice">
          <strong>Liste partielle</strong>
          <span>
            Toute la collection n’a pas encore été lue : seuls les doublons des cartes déjà connues sont affichés. Utilise
            « Charger la collection » avec « Toutes » pour compléter.
          </span>
        </div>
      {/if}

      <div class="wm-ranking-sale-controls">
        <label class="wm-ranking-sale-field">
          <span>Prix de mise en vente</span>
          <input type="number" min="1" step="1" inputmode="decimal" bind:value={price} />
        </label>
        <label class="wm-ranking-sale-field">
          <span>Durée</span>
          <select bind:value={duration}>
            {#each DURATIONS as [value, label] (value)}
              <option value={String(value)}>{label}</option>
            {/each}
          </select>
        </label>
        <div class="wm-ranking-sale-hint">
          Chaque bouton met en vente un exemplaire (ordinaire d’abord, puis brillant, le favori en dernier) avec ces deux valeurs.
        </div>
      </div>

      <div class="wm-ranking-list">
        {#each data?.rows ?? [] as row, index (row.card_id)}
          {@const button = buttons[row.card_id]}
          {@const status = tagStatus[row.card_id]}
          {@const present = rowTags(row)}
          <div class="wm-ranking-row" class:wm-ranking-row-unowned={button?.unowned}>
            <div class="wm-ranking-rank">{index + 1}</div>
            <div class="wm-ranking-thumb">
              {#if row.image_url}<img src={row.image_url} alt="" loading="lazy" />{/if}
            </div>
            <div class="wm-ranking-info">
              <div class="wm-ranking-title">
                {#if row.starred}<span class="wm-ranking-star" title="Carte en favori">★</span>{/if}{row.name}
              </div>
              <div class="wm-ranking-meta">
                <RarityPill rarity={row.rarity} />
                <span class="wm-ranking-count" title={`${row.copies} exemplaires possédés, ${row.extra_copies} en trop`}>×{row.copies}</span>
                {#if row.shiny_copies}
                  <span class="wm-ranking-tag">{row.shiny_copies} brillant{s(row.shiny_copies)}</span>
                {/if}
                {#each present as { tag_id, count, tag } (tag_id)}
                  <span class="wm-ranking-tag" title={`${count} exemplaire${s(count)} sur ${row.copies}`}>
                    {#if tag && /^#[0-9a-f]{3,8}$/i.test(tag.color ?? '')}
                      <span class="wm-ranking-tag-dot" style:background={tag.color}></span>
                    {/if}{tag?.name ?? 'Étiquette'}{count > 1 ? ` ×${count}` : ''}
                    <button
                      type="button"
                      class="wm-dup-tag-remove"
                      aria-label={`Retirer « ${tag?.name ?? 'cette étiquette'} » de tous les exemplaires`}
                      title="Retirer de tous les exemplaires"
                      disabled={status?.busy}
                      onclick={() => changeTag(row, 'remove', tag_id)}>×</button
                    >
                  </span>
                {/each}
                {#if data?.tags.length && row.copies_detail.length}
                  <select
                    class="wm-ranking-filter-tag wm-dup-tag-add"
                    aria-label="Étiqueter tous les exemplaires"
                    disabled={status?.busy}
                    onchange={(event) => {
                      const select = event.currentTarget;
                      if (select.value) void changeTag(row, 'add', select.value);
                      select.value = '';
                    }}
                  >
                    <option value="">{status?.busy ? 'Envoi…' : '+ Étiquette'}</option>
                    {#each data.tags.filter((t) => row.copies_detail.some((c) => !c.tags.includes(t.tag_id))) as tag (tag.tag_id)}
                      <option value={tag.tag_id}>{tag.name}</option>
                    {/each}
                  </select>
                {/if}
                {#if status?.error}
                  <span class="wm-activity-error" title={status.error}>Étiquette refusée</span>
                {/if}
              </div>
            </div>
            {#if row.average !== null}
              {@const flags = row.price ? priceFlags(row.price, now) : null}
              <div
                class="wm-ranking-price"
                data-single-sale={flags?.singleSale ? '' : undefined}
                title={(row.extra_copies > 1
                  ? `Prix moyen unitaire • ${row.extra_copies} en trop ≈ ${formatW(row.extra_value ?? 0)}.`
                  : 'Prix moyen unitaire.') + (row.price ? ` ${priceDetail(row.price, now)}` : '')}
              >
                {formatW(row.average)}{flags?.stale ? ' ⏳' : ''}
              </div>
            {:else}
              <div class="wm-ranking-price wm-ranking-price-empty" title="Prix pas encore chargé ou carte invendue">—</div>
            {/if}
            <button
              type="button"
              class="wm-tool-button wm-ranking-sell-button"
              data-state={button?.state}
              title={button?.title ?? 'Mettre en vente un exemplaire'}
              disabled={button?.state === 'pending' || button?.state === 'success' || !saleValid || !row.copies_detail.length}
              onclick={() => sell(row)}
            >
              {button?.label ?? 'Mettre en vente'}
            </button>
          </div>
        {/each}
      </div>
    </div>
  {/if}
</div>

{#if confirm}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="wm-modal-overlay" onclick={(event) => event.target === event.currentTarget && answerStarred(false)}>
    <div class="wm-modal wm-confirm-modal" role="alertdialog" aria-modal="true">
      <h2>Vendre ton exemplaire favori ?</h2>
      <p>« {confirm.row.name} » : le seul exemplaire disponible est en favori. Le mettre en vente quand même ?</p>
      <div class="wm-modal-actions">
        <button type="button" class="wm-tool-button wm-secondary-button" onclick={() => answerStarred(false)}>
          Garder la carte
        </button>
        <button type="button" class="wm-tool-button wm-danger-button" onclick={() => answerStarred(true)}>
          Vendre le favori
        </button>
      </div>
    </div>
  </div>
{/if}
