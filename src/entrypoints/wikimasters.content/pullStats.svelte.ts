import { browser } from 'wxt/browser';
import type { PullStats, Request, Response } from '@/lib/messages';

/** Répartition des tirages affichée sur /pulls, relue après chaque paquet ouvert. */
export const pullStats = $state<{ data: PullStats | null }>({ data: null });

async function ask(request: Request): Promise<PullStats | null> {
  const res = (await browser.runtime.sendMessage(request)) as Response<PullStats>;
  if (res?.ok) pullStats.data = res.data;
  else console.warn('[WikiMasters] statistiques de tirage indisponibles', res?.error);
  return pullStats.data;
}

export const refreshPullStats = () => ask({ type: 'pulls:stats' });
export const resetPullStatsRemote = () => ask({ type: 'pulls:reset' });
