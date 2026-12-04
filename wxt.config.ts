import { defineConfig } from 'wxt';

// https://wxt.dev/api/config.html
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-svelte'],
  manifest: {
    name: 'WikiMasters Extension',
    short_name: 'WikiMasters',
    description: 'Collection, prix et marché pour WikiMasters.',
    host_permissions: ['https://www.wiki-masters.com/*'],
    // alarms : reprise du job des prix après une pause ; storage : état du job.
    permissions: ['alarms', 'storage'],
  },
});
