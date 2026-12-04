import type { LoadResult } from './load';
import type { CollectionLoadProgress, CollectionLoadResult } from './loadAll';

/** Phrase de résultat d'un chargement de collection (popup et barre d'action). */
export function collectionResultText({ saved, rejected, total }: LoadResult): string {
  const s = saved > 1 ? 's' : '';
  let text = `${saved} exemplaire${s} enregistré${s} (page 1)`;
  if (total != null) text += ` sur ${total} au total`;
  if (rejected) text += `, ${rejected} ignoré${rejected > 1 ? 's' : ''}`;
  return `${text}.`;
}

const plural = (n: number, word: string, plural = `${word}s`) => `${n} ${n > 1 ? plural : word}`;

/** « il y a 5 min », « il y a 2 h 10 min », « il y a 3 j » (comme l'ancienne extension). */
export function humanElapsed(since: number, now: number): string {
  const minutes = Math.max(1, Math.round((now - since) / 60000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours >= 48) return `${Math.floor(hours / 24)} j`;
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

/** Libellé court pour le bouton de la barre pendant un chargement. */
export function progressLabel(p: CollectionLoadProgress, now: number): string {
  if (p.waitingUntil) {
    const minutes = Math.max(1, Math.ceil((p.waitingUntil - now) / 60000));
    return `Limite du site, reprise dans ${minutes} min…`;
  }
  return p.totalPages ? `Collection ${p.loadedPages}/${p.totalPages}` : `Collection ${p.loadedPages}…`;
}

/** Détail de la progression pour la modale. */
export function progressText(p: CollectionLoadProgress, now: number): string {
  const pages = p.totalPages ? `Page ${p.loadedPages} / ${p.totalPages}` : `${plural(p.loadedPages, 'page lue', 'pages lues')}`;
  let text = `${pages} · ${plural(p.newCopies, 'nouvel exemplaire', 'nouveaux exemplaires')}`;
  if (p.waitingUntil) {
    const seconds = Math.max(0, Math.ceil((p.waitingUntil - now) / 1000));
    text += ` · limite du site, reprise dans ${seconds} s`;
  }
  return text;
}

/** Résumé d'un chargement terminé. */
export function loadSummary(r: CollectionLoadResult): string {
  const parts = [
    plural(r.loadedPages, 'page lue', 'pages lues'),
    plural(r.newCopies, 'nouvel exemplaire', 'nouveaux exemplaires'),
  ];
  if (r.removed) parts.push(plural(r.removed, 'exemplaire vendu ou échangé retiré', 'exemplaires vendus ou échangés retirés'));
  parts.push(`${plural(r.pricesQueued, 'prix', 'prix')} en file`);
  const end = r.stoppedOnKnown ? ' Arrêt aux cartes déjà connues.' : '';
  return `${parts.join(', ')}.${end}`;
}
