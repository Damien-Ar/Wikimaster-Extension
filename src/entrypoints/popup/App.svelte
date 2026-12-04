<script lang="ts">
  import { onDestroy } from 'svelte';
  import { browser } from 'wxt/browser';
  import { db } from '@/lib/db';
  import type { EnqueueResponse, LoadFirstPageResponse, Request, WorkerStatus } from '@/lib/messages';

  let counts = $state(readCounts());
  let loading = $state(false);
  let status = $state<{ kind: 'ok' | 'error'; text: string } | null>(null);
  let worker = $state<WorkerStatus | null>(null);
  let priceMessage = $state<{ kind: 'ok' | 'error'; text: string } | null>(null);
  let now = $state(Date.now());

  function readCounts() {
    return Promise.all([db.cards.count(), db.copies.count(), db.prices.count(), db.listings.count()]);
  }

  const send = <T,>(request: Request) => browser.runtime.sendMessage(request) as Promise<T>;

  async function loadCollection() {
    loading = true;
    status = null;
    try {
      const res = await send<LoadFirstPageResponse>({ type: 'collection:load-first-page' });
      if (res.ok) {
        const { saved, rejected, total } = res.data;
        let text = `${saved} exemplaire${saved > 1 ? 's' : ''} enregistré${saved > 1 ? 's' : ''} (page 1)`;
        if (total != null) text += ` sur ${total} au total`;
        if (rejected) text += `, ${rejected} ignoré${rejected > 1 ? 's' : ''}`;
        status = { kind: 'ok', text: `${text}.` };
      } else {
        status = { kind: 'error', text: res.error };
      }
    } catch (err) {
      status = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    } finally {
      loading = false;
      counts = readCounts();
    }
  }

  // Les prix sont chargés par le job du service worker ; le popup suit la file.
  async function refreshWorker() {
    const before = worker?.queued;
    worker = await send<WorkerStatus>({ type: 'prices:status' });
    now = Date.now();
    if (before !== undefined && before !== worker.queued) counts = readCounts();
  }
  const timer = setInterval(refreshWorker, 1000);
  refreshWorker();
  onDestroy(() => clearInterval(timer));

  async function loadPrices() {
    const res = await send<EnqueueResponse>({ type: 'prices:enqueue-collection' });
    priceMessage = res.ok
      ? { kind: 'ok', text: res.data.added ? `${res.data.added} prix ajoutés à la file.` : 'Prix de la collection déjà à jour.' }
      : { kind: 'error', text: res.error };
    await refreshWorker();
  }

  const time = (ms: number) => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

  function workerText(w: WorkerStatus | null): string | null {
    if (!w) return null;
    if (w.state === 'paused' && w.pausedUntil) {
      const left = Math.max(0, Math.ceil((w.pausedUntil - now) / 1000));
      return `En pause : ${w.pauseReason} Reprise à ${time(w.pausedUntil)} (${left} s). File : ${w.queued}.`;
    }
    if (w.queued === 0) return null;
    return `File des prix : ${w.queued} en attente${w.state === 'running' ? ' (en cours)' : ''}.`;
  }
</script>

<main>
  <h1>WikiMasters</h1>

  {#await counts}
    <p>Ouverture de la base…</p>
  {:then [cards, copies, prices, listings]}
    <ul>
      <li>Cartes : {cards}</li>
      <li>Exemplaires : {copies}</li>
      <li>Prix : {prices}</li>
      <li>Ventes : {listings}</li>
    </ul>
  {:catch err}
    <p class="error">Base indisponible : {err.message}</p>
  {/await}

  <button onclick={loadCollection} disabled={loading}>
    {loading ? 'Chargement…' : 'Charger la collection'}
  </button>
  {#if status}
    <p class={status.kind}>{status.text}</p>
  {/if}

  <button onclick={loadPrices}>Charger les prix</button>
  {#if priceMessage}
    <p class={priceMessage.kind}>{priceMessage.text}</p>
  {/if}
  {#if workerText(worker)}
    <p class={worker?.state === 'paused' ? 'error' : 'ok'}>{workerText(worker)}</p>
  {/if}
</main>

<style>
  main {
    width: 280px;
    padding: 12px 16px;
    font-family: system-ui, sans-serif;
    font-size: 14px;
  }
  h1 {
    margin: 0 0 8px;
    font-size: 16px;
  }
  ul {
    margin: 0 0 12px;
    padding-left: 18px;
  }
  button {
    width: 100%;
    margin-top: 8px;
    padding: 6px 10px;
    font: inherit;
    cursor: pointer;
  }
  button:disabled {
    cursor: progress;
  }
  p {
    margin: 6px 0 0;
  }
  .ok {
    color: #1b6e2a;
  }
  .error {
    color: #b00020;
  }
</style>
