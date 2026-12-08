import { describe, expect, it } from 'vitest';
import { CATCH_UP_OPTIONS, createSaleCancelledHandler, SALE_CANCELLED_DELAY_MS } from '../src/lib/collection/catchUp';
import { RARITIES } from '../src/lib/db/schemas';
import type { CollectionLoadOptions } from '../src/lib/collection/loadAll';

/** Attentes contrôlées par le test : release() termine toutes celles en cours. */
function manualSleep() {
  const waits: number[] = [];
  let resolvers: (() => void)[] = [];
  return {
    waits,
    sleep: (ms: number) => {
      waits.push(ms);
      return new Promise<void>((resolve) => resolvers.push(resolve));
    },
    release: () => {
      resolvers.forEach((r) => r());
      resolvers = [];
    },
  };
}

describe('rattrapage après une vente annulée', () => {
  it('lance un chargement incrémental de toutes les raretés après le délai', async () => {
    const clock = manualSleep();
    const started: CollectionLoadOptions[] = [];
    const handle = createSaleCancelledHandler({ isRunning: () => false, start: (o) => started.push(o), sleep: clock.sleep });
    const result = handle();
    expect(clock.waits).toEqual([SALE_CANCELLED_DELAY_MS]);
    expect(started).toEqual([]);
    clock.release();
    expect(await result).toBe(true);
    expect(started).toEqual([CATCH_UP_OPTIONS]);
    expect(CATCH_UP_OPTIONS).toEqual({ rarities: RARITIES, fullReload: false });
  });

  it('ne lance rien si un chargement tourne déjà', async () => {
    const clock = manualSleep();
    let starts = 0;
    const handle = createSaleCancelledHandler({ isRunning: () => true, start: () => starts++, sleep: clock.sleep });
    const result = handle();
    clock.release();
    expect(await result).toBe(false);
    expect(starts).toBe(0);
  });

  it('regarde l’état au moment de lancer, pas à la réception', async () => {
    const clock = manualSleep();
    let running = true;
    let starts = 0;
    const handle = createSaleCancelledHandler({ isRunning: () => running, start: () => starts++, sleep: clock.sleep });
    const result = handle();
    running = false; // le chargement précédent s'est terminé pendant l'attente
    clock.release();
    expect(await result).toBe(true);
    expect(starts).toBe(1);
  });

  it('plusieurs annulations rapprochées ne lancent qu’un chargement', async () => {
    const clock = manualSleep();
    let running = false;
    let starts = 0;
    const handle = createSaleCancelledHandler({
      isRunning: () => running,
      start: () => {
        starts++;
        running = true;
      },
      sleep: clock.sleep,
    });
    const first = handle();
    const second = handle();
    expect(clock.waits).toHaveLength(1);
    clock.release();
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(starts).toBe(1);
    // Une annulation suivante, pendant ce chargement, ne lance rien de plus.
    const third = handle();
    clock.release();
    expect(await third).toBe(false);
    expect(starts).toBe(1);
  });
});
