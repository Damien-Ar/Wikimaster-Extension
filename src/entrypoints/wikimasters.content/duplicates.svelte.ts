import { browser } from 'wxt/browser';
import type { DuplicatesData } from '@/lib/collection/duplicates';
import type { Request, Response } from '@/lib/messages';

/** Doublons de la collection, partagés par le bouton de la barre et la fenêtre. */
export const duplicates = $state<{ data: DuplicatesData | null }>({ data: null });

export async function refreshDuplicates(): Promise<DuplicatesData | null> {
  const request: Request = { type: 'collection:duplicates' };
  const res = (await browser.runtime.sendMessage(request)) as Response<DuplicatesData>;
  if (res?.ok) duplicates.data = res.data;
  return duplicates.data;
}
