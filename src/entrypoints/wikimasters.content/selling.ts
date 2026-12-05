import { browser } from 'wxt/browser';
import { createListing, type ListingOutcome, type ListingProgress } from '@/lib/market/listing';
import type { Rarity } from '@/lib/db/schemas';
import type { Request, Response } from '@/lib/messages';

/**
 * Mise en vente d'une carte depuis une fenêtre de l'extension (« Plus chères », « Mes doublons ») :
 * même déroulé que le legacy, états du bouton compris.
 */
export type SellableRow = {
  card_id: string;
  name: string;
  rarity: Rarity;
  /** Exemplaires connus, dans l'ordre de préférence pour la vente. */
  copies: { copy_id: string; starred: boolean }[];
};

export type SellButtonState = { label: string; state?: 'pending' | 'success' | 'error'; title?: string; unowned?: boolean };

export type SellOptions = { allowStarred?: boolean; copy_id?: string | null; stale?: string[] };

const progressLabel: Record<ListingProgress, string> = {
  'resolving-id': 'Recherche ID…',
  'refreshing-id': 'ID expiré • recherche…',
  submitting: 'Mise en vente…',
};

const formatW = (n: number) => `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n)} W`;

const send = async <T,>(request: Request): Promise<T> => {
  const res = (await browser.runtime.sendMessage(request)) as Response<T>;
  if (!res?.ok) throw new Error(res?.error ?? 'Extension indisponible.');
  return res.data;
};

/**
 * Met la carte en vente. setButton reçoit chaque état ; needsStarred est appelé quand seul un favori
 * est disponible (le bouton reste « Confirmation… » jusqu'à la réponse). Renvoie l'exemplaire vendu, s'il y en a un.
 */
export async function sellRow(
  row: SellableRow,
  amount: number,
  minutes: number,
  options: SellOptions,
  setButton: (state: SellButtonState | null) => void,
  needsStarred: (copy_id: string, stale: string[]) => void,
): Promise<{ sold: string | null; removed: string[] }> {
  if (!(amount > 0) || !(minutes > 0)) return { sold: null, removed: [] };

  setButton({ label: 'Mise en vente…', state: 'pending' });
  const outcome: ListingOutcome = await createListing(
    {
      card_id: row.card_id,
      name: row.name,
      copies: row.copies.filter((c) => !options.stale?.includes(c.copy_id)),
      amount,
      durationMinutes: minutes,
      allowStarred: options.allowStarred,
      copy_id: options.copy_id,
    },
    { onProgress: (state) => setButton({ label: progressLabel[state], state: 'pending' }) },
  );
  const stale = [...(options.stale ?? []), ...('stale' in outcome ? outcome.stale : [])];

  switch (outcome.kind) {
    case 'needs-starred':
      setButton({ label: 'Confirmation…', state: 'pending' });
      needsStarred(outcome.copy_id, stale);
      return { sold: null, removed: [] };
    case 'listed': {
      // La collection n'est mise à jour qu'après la réponse positive du site.
      const saved = await send({
        type: 'sale:listed',
        sale: { card_id: row.card_id, rarity: row.rarity, copy_id: outcome.copy_id, amount, listing_id: outcome.listing_id, stale },
      }).then(
        () => true,
        () => false,
      );
      setButton({
        label: 'En vente ✓',
        state: 'success',
        title: `${formatW(amount)} pendant ${minutes} min${saved ? '' : ' · collection de l’extension non mise à jour, recharge-la'}`,
      });
      return { sold: outcome.copy_id, removed: [outcome.copy_id, ...stale] };
    }
    case 'not-owned':
      await send({ type: 'sale:not-owned', card_id: row.card_id }).catch(() => {});
      setButton({ label: 'Plus possédée', state: 'success', title: 'Cette carte n’est plus dans ta collection.', unowned: true });
      return { sold: null, removed: row.copies.map((c) => c.copy_id) };
    case 'auction-limit':
      // Rien n'a changé côté collection : on pourra réessayer après la fin d'une vente.
      setButton({
        label: outcome.limit ? `Limite d'enchères (${outcome.limit})` : "Limite d'enchères",
        state: 'error',
        title: outcome.message,
      });
      return { sold: null, removed: [] };
    case 'already-listed':
      setButton({ label: 'Déjà en vente', state: 'success', title: outcome.message });
      return { sold: null, removed: [] };
    case 'error':
      setButton({
        label: outcome.ownershipError ? 'ID invalide — réessayer' : 'Erreur — réessayer',
        state: 'error',
        title: outcome.message || 'Impossible de mettre cette carte en vente.',
      });
      return { sold: null, removed: stale };
  }
}
