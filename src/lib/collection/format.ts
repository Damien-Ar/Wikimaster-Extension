import type { LoadResult } from './load';

/** Phrase de résultat d'un chargement de collection (popup et barre d'action). */
export function collectionResultText({ saved, rejected, total }: LoadResult): string {
  const s = saved > 1 ? 's' : '';
  let text = `${saved} exemplaire${s} enregistré${s} (page 1)`;
  if (total != null) text += ` sur ${total} au total`;
  if (rejected) text += `, ${rejected} ignoré${rejected > 1 ? 's' : ''}`;
  return `${text}.`;
}
