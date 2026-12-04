<script lang="ts">
  import { db } from '@/lib/db';

  const counts = Promise.all([db.copies.count(), db.prices.count(), db.listings.count()]);
</script>

<main>
  <h1>WikiMasters</h1>
  {#await counts}
    <p>Ouverture de la base…</p>
  {:then [copies, prices, listings]}
    <ul>
      <li>Exemplaires : {copies}</li>
      <li>Prix : {prices}</li>
      <li>Ventes : {listings}</li>
    </ul>
  {:catch err}
    <p class="error">Base indisponible : {err.message}</p>
  {/await}
</main>

<style>
  main {
    min-width: 220px;
    padding: 12px 16px;
    font-family: system-ui, sans-serif;
    font-size: 14px;
  }
  h1 {
    margin: 0 0 8px;
    font-size: 16px;
  }
  ul {
    margin: 0;
    padding-left: 18px;
  }
  .error {
    color: #b00020;
  }
</style>
