import type { Price } from '../db/schemas';
import { isAverageOutdated, isSingleSale } from './history';

export type BadgeView = {
  text: string;
  /** Infobulle : détail de la semaine retenue. */
  title: string;
  /** `stale` : moyenne vieille (semaine N-3 ou N-4), texte suivi de ⏳. */
  variant: 'price' | 'stale' | 'unsold' | 'loading' | 'unknown';
  /** Moyenne vieille (semaine retenue N-3 ou N-4) : ⏳ dans le texte. */
  stale: boolean;
  /** Moyenne d'une seule vente : prix en rouge (attribut `data-single-sale`). */
  singleSale: boolean;
};

export const STALE_TITLE = 'Moyenne vieille : la dernière semaine avec des ventes date de 3 ou 4 semaines.';
export const SINGLE_SALE_TITLE = 'Une seule vente cette semaine-là : prix peu fiable.';

/**
 * Indicateurs d'un prix moyen, pour les affichages qui n'utilisent pas le texte du badge
 * (« Plus chères », « Mes doublons ») : ⏳ si vieille, rouge si une seule vente.
 */
export function priceFlags(price: Pick<Price, 'count' | 'stats_date'>, now: number): { stale: boolean; singleSale: boolean } {
  if (price.count === 0 || price.stats_date === null) return { stale: false, singleSale: false };
  return { stale: isAverageOutdated(price, now), singleSale: isSingleSale(price) };
}

const NO_FLAGS = { stale: false, singleSale: false } as const;

/** Pose ou retire `data-single-sale` sur un élément du DOM (le CSS met alors le prix en rouge). */
export function applySingleSale(el: HTMLElement, view: Pick<BadgeView, 'singleSale'>) {
  if (view.singleSale) el.dataset.singleSale = '';
  else delete el.dataset.singleSale;
}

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
      ...NO_FLAGS,
    };
  }
  if (!price) {
    return pending
      ? { text: 'Prix…', title: 'Prix en attente de chargement.', variant: 'loading', ...NO_FLAGS }
      : { text: 'Prix ?', title: notLoadedTitle, variant: 'unknown', ...NO_FLAGS };
  }

  const loaded = `Chargé le ${when(price.loaded_at)}${pending ? ' · mise à jour en attente' : ''}.`;
  if (price.count === 0 || price.avg === null || price.stats_date === null) {
    return { text: 'Invendue', title: `Aucune vente sur les 4 dernières semaines. ${loaded}`, variant: 'unsold', ...NO_FLAGS };
  }

  const { stale, singleSale } = priceFlags(price, now);
  return {
    text: `Moy. ${formatW(price.avg)}${stale ? ' ⏳' : ''}`,
    title: `${priceDetail(price, now)} ${loaded}`,
    variant: stale ? 'stale' : 'price',
    stale,
    singleSale,
  };
}

/**
 * Infobulle d'un prix moyen connu : moyenne, min, max, ventes, semaine, puis les avertissements
 * (une seule vente, moyenne vieille). Chaîne vide pour une invendue.
 */
export function priceDetail(price: Price, now: number): string {
  if (price.count === 0 || price.avg === null || price.stats_date === null) return '';
  const { stale, singleSale } = priceFlags(price, now);
  const sales = `${price.count} vente${price.count > 1 ? 's' : ''}`;
  return [
    `Moyenne ${formatW(price.avg)} · min ${formatW(price.min ?? price.avg)} · max ${formatW(price.max ?? price.avg)} · ` +
      `${sales}, semaine du ${day(price.stats_date)}.`,
    singleSale ? SINGLE_SALE_TITLE : '',
    stale ? STALE_TITLE : '',
  ]
    .filter(Boolean)
    .join(' ');
}
