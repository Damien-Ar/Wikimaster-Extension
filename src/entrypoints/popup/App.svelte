<script lang="ts">
  import { browser } from 'wxt/browser';
  import { db } from '@/lib/db';
  import type { LoadFirstPageResponse, Request } from '@/lib/messages';

  let counts = $state(readCounts());
  let loading = $state(false);
  let status = $state<{ kind: 'ok' | 'error'; text: string } | null>(null);

  function readCounts() {
    return Promise.all([db.cards.count(), db.copies.count(), db.prices.count(), db.listings.count()]);
  }

  async function loadCollection() {
    loading = true;
    status = null;
    try {
      const request: Request = { type: 'collection:load-first-page' };
      const res = (await browser.runtime.sendMessage(request)) as LoadFirstPageResponse;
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
</main>

<style>
  main {
    width: 260px;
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
    padding: 6px 10px;
    font: inherit;
    cursor: pointer;
  }
  button:disabled {
    cursor: progress;
  }
  .ok {
    color: #1b6e2a;
  }
  .error {
    color: #b00020;
  }
</style>
