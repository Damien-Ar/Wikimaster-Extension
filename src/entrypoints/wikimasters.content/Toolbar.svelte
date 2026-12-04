<script lang="ts">
  import { browser } from 'wxt/browser';
  import { collectionResultText } from '@/lib/collection/format';
  import type { LoadFirstPageResponse, Request } from '@/lib/messages';

  let { version, onLoaded }: { version: string; onLoaded: () => void } = $props();

  let loading = $state(false);
  let status = $state<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function loadCollection() {
    loading = true;
    status = { kind: 'ok', text: 'Chargement de la collection…' };
    try {
      const request: Request = { type: 'collection:load-first-page' };
      const res = (await browser.runtime.sendMessage(request)) as LoadFirstPageResponse;
      status = res.ok ? { kind: 'ok', text: collectionResultText(res.data) } : { kind: 'error', text: res.error };
      if (res.ok) onLoaded();
    } catch (err) {
      status = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    } finally {
      loading = false;
    }
  }
</script>

<small class="wm-toolbar-version" title="Extension WikiMasters">WikiMasters v{version}</small>
<button
  type="button"
  class="wm-tool-button"
  disabled={loading}
  title="Lit la première page de ta collection et l'enregistre dans l'extension"
  onclick={loadCollection}
>
  {loading ? 'Chargement…' : 'Charger la collection'}
</button>
{#if status}
  <span class="wm-tools-status" data-kind={status.kind}>{status.text}</span>
{/if}
