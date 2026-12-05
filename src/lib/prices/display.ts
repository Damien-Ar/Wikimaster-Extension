import type { Price } from '../db/schemas';
import { isAverageOutdated } from './history';

export type BadgeView = {
  text: string;
  /** Infobulle : détail de la semaine retenue. */
  title: string;
  variant: 'price' | 'stale' | 'unsold' | 'loading' | 'unknown';
};

const number = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
/** Montant en WikiBidous, arrondi : « 1 234 W ». */
export const formatW = (n: number) => `${number.format(Math.round(n))} W`;
const day = (iso: string) => {
  const [, m, d] = iso.split('-');
  return `${d}/${m}`;
};
const when = (ms: number) =>
  new Date(ms).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/** Contenu du badge d'une carte selon son prix. */
export function badgeView(
  input: { card_id: string | null; price: Price | null; pending: boolean },
  now: number,
  /** Infobulle d'un prix absent et non demandé (ex. carte du marché pas encore inspectée). */
  notLoadedTitle = 'Prix indisponible.',
): BadgeView {
  const { card_id, price, pending } = input;
  if (!card_id) {
    return {
      text: 'Prix ?',
      title: notLoadedTitle === 'Prix indisponible.' ? 'Carte inconnue de l’extension : charge la collection depuis la barre.' : notLoadedTitle,
      variant: 'unknown',
    };
  }
  if (!price) {
    return pending
      ? { text: 'Prix…', title: 'Prix en attente de chargement.', variant: 'loading' }
      : { text: 'Prix ?', title: notLoadedTitle, variant: 'unknown' };
  }

  const loaded = `Chargé le ${when(price.loaded_at)}${pending ? ' · mise à jour en attente' : ''}.`;
  if (price.count === 0 || price.avg === null || price.stats_date === null) {
    return { text: 'Invendue', title: `Aucune vente sur les 4 dernières semaines. ${loaded}`, variant: 'unsold' };
  }

  const outdated = isAverageOutdated(price, now);
  const sales = `${price.count} vente${price.count > 1 ? 's' : ''}`;
  const detail =
    `Moyenne ${formatW(price.avg)} · min ${formatW(price.min ?? price.avg)} · max ${formatW(price.max ?? price.avg)} · ` +
    `${sales}, semaine du ${day(price.stats_date)}.`;
  return {
    text: `Moy. ${formatW(price.avg)}${outdated ? ' ⏳' : ''}`,
    title: `${detail}${outdated ? ' Moyenne de plus de deux semaines.' : ''} ${loaded}`,
    variant: outdated ? 'stale' : 'price',
  };
}
