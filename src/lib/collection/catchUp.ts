import { RARITIES } from '../db/schemas';
import type { CollectionLoadOptions } from './loadAll';

/**
 * Rattrapage après une vente annulée sur le site : la carte revient avec un nouvel id d'exemplaire, en tête de
 * sort=added. On relance le chargement incrémental (celui du bouton « Charger la collection » sans « Relire toute
 * la collection ») : il s'arrête à la première page entièrement connue, donc en général après une ou deux pages.
 */
export const CATCH_UP_OPTIONS: CollectionLoadOptions = { rarities: RARITIES, fullReload: false };

/** Le site peut mettre un instant à remettre la carte dans la collection. */
export const SALE_CANCELLED_DELAY_MS = 1000;

export type CatchUpDeps = {
  /** Un chargement de la collection tourne déjà. */
  isRunning: () => boolean;
  start: (options: CollectionLoadOptions) => void;
  sleep?: (ms: number) => Promise<void>;
  delayMs?: number;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Renvoie le gestionnaire des annulations : après le délai, lance le chargement s'il n'y en a pas déjà un.
 * Plusieurs annulations rapprochées partagent la même attente et donc un seul chargement.
 * Résultat : true si ce gestionnaire a lancé le chargement.
 */
export function createSaleCancelledHandler(deps: CatchUpDeps): () => Promise<boolean> {
  const { isRunning, start, sleep = defaultSleep, delayMs = SALE_CANCELLED_DELAY_MS } = deps;
  let pending: Promise<boolean> | null = null;
  return () => {
    pending ??= sleep(delayMs).then(() => {
      pending = null;
      if (isRunning()) return false;
      start(CATCH_UP_OPTIONS);
      return true;
    });
    return pending;
  };
}
