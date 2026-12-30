<script lang="ts">
  import { onDestroy } from 'svelte';
  import { browser } from 'wxt/browser';
  import { db } from '@/lib/db';
  import { DEFAULT_SETTINGS, readSettings, updateSettings, type Settings } from '@/lib/settings';
  import type { Request, WorkerStatus } from '@/lib/messages';

  let counts = $state(readCounts());
  let worker = $state<WorkerStatus | null>(null);
  let now = $state(Date.now());
  let settings = $state<Settings>({ ...DEFAULT_SETTINGS });

  // Réglages : appliqués en direct (storage.onChanged) par les onglets du site et le service worker.
  readSettings(browser.storage.local).then((s) => (settings = s));
  async function setSetting(key: keyof Settings, value: boolean) {
    settings = await updateSettings(browser.storage.local, { [key]: value });
  }

  function readCounts() {
    return Promise.all([db.cards.count(), db.copies.count(), db.prices.count(), db.pulls.count()]);
  }

  const send = <T,>(request: Request) => browser.runtime.sendMessage(request) as Promise<T>;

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

  const PRIORITY_LABELS: Record<number, string> = { 0: 'inspectée', 1: 'à l’écran', 5: 'liste des familles', 10: 'collection' };

  const time = (ms: number) => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

  function workerText(w: WorkerStatus | null): string | null {
    if (!w) return null;
    if (w.state === 'disabled') return `Chargement des prix coupé. File : ${w.queued}.`;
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
  {:then [cards, copies, prices, pulls]}
    <ul>
      <li>Cartes : {cards}</li>
      <li>Exemplaires : {copies}</li>
      <li>Prix : {prices}</li>
      <li>Tirages : {pulls}</li>
    </ul>
  {:catch err}
    <p class="error">Base indisponible : {err.message}</p>
  {/await}

  {#if workerText(worker)}
    <p class={worker?.state === 'paused' ? 'error' : 'ok'}>{workerText(worker)}</p>
  {/if}
  <fieldset class="settings">
    <legend>Affichage</legend>
    <label title="Masque les valeurs d’attaque et de défense sur les cartes et dans leur fiche.">
      <input type="checkbox" checked={settings.hideCardStats} onchange={(e) => setSetting('hideCardStats', e.currentTarget.checked)} />
      Masquer ATK / DEF
    </label>
    <label title="Réduit la taille des cartes de la collection et de la collection globale.">
      <input type="checkbox" checked={settings.compactMode} onchange={(e) => setSetting('compactMode', e.currentTarget.checked)} />
      Mode compact
    </label>
  </fieldset>

  <fieldset class="settings">
    <legend>Prix</legend>
    <label title="Aucune demande de prix n’est envoyée au site. La file est gardée et reprend quand la case est décochée.">
      <input type="checkbox" checked={settings.pausePrices} onchange={(e) => setSetting('pausePrices', e.currentTarget.checked)} />
      Ne pas charger les prix
    </label>
  </fieldset>

  {#if worker?.next.length}
    <p class="next-title">Prochains prix :</p>
    <ol class="next">
      {#each worker.next as item (item.card_id + item.rarity)}
        <li title={`Priorité ${item.priority} (${PRIORITY_LABELS[item.priority] ?? 'autre'})`}>
          {item.name ?? item.card_id} · {item.rarity} · <span class="prio">p{item.priority}</span>
        </li>
      {/each}
    </ol>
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
  p {
    margin: 6px 0 0;
  }
  .settings {
    margin: 12px 0 0;
    padding: 6px 10px 8px;
    border: 1px solid #d1d5db;
    border-radius: 6px;
  }
  .settings legend {
    padding: 0 4px;
    font-weight: 600;
  }
  .settings label {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 4px;
    cursor: pointer;
  }
  .next-title {
    margin-top: 10px;
    font-weight: 600;
  }
  .next {
    margin: 4px 0 0;
    padding-left: 20px;
    font-size: 12px;
  }
  .prio {
    color: #6b7280;
  }
  .ok {
    color: #1b6e2a;
  }
  .error {
    color: #b00020;
  }
</style>
