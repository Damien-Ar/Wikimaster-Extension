<script lang="ts">
  import { onDestroy } from 'svelte';
  import { browser } from 'wxt/browser';
  import { db } from '@/lib/db';
  import type { LoadFirstPageResponse, PriceJobState, Request } from '@/lib/messages';

  let counts = $state(readCounts());
  let loading = $state(false);
  let status = $state<{ kind: 'ok' | 'error'; text: string } | null>(null);
  let priceJob = $state<PriceJobState>({ state: 'idle' });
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

  // Le chargement des prix tourne dans le service worker ; le popup suit son état.
  async function refreshPrices() {
    const previous = priceJob.state;
    priceJob = await send<PriceJobState>({ type: 'prices:status' });
    now = Date.now();
    if (priceJob.state === 'running' || previous === 'running') counts = readCounts();
  }
  const timer = setInterval(refreshPrices, 1000);
  refreshPrices();
  onDestroy(() => clearInterval(timer));

  async function loadPrices() {
    priceJob = await send<PriceJobState>({ type: 'prices:start' });
  }

  function priceText(job: PriceJobState): string | null {
    if (job.state === 'idle') return null;
    if (job.state === 'error') return `Arrêt : ${job.error}`;
    const { total, done, failed, waitingUntil } = job.progress;
    let text = job.state === 'running' ? `Prix : ${done} / ${total} cartes` : `Prix chargés : ${done} carte${done > 1 ? 's' : ''}`;
    if (failed) text += `, ${failed} en échec`;
    if (job.state === 'finished' && total === 0) text = 'Prix déjà à jour.';
    if (waitingUntil) text += ` — limite du site, reprise dans ${Math.max(0, Math.ceil((waitingUntil - now) / 1000))} s`;
    return text;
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

  <button onclick={loadPrices} disabled={priceJob.state === 'running'}>
    {priceJob.state === 'running' ? 'Prix en cours…' : 'Charger les prix'}
  </button>
  {#if priceText(priceJob)}
    <p class={priceJob.state === 'error' ? 'error' : 'ok'}>{priceText(priceJob)}</p>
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
