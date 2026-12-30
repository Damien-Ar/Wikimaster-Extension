import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, isCompactPage, parseSettings, readSettings, SETTINGS_KEY, updateSettings, type SettingsStorage } from '../src/lib/settings';

function memoryStorage(initial: Record<string, unknown> = {}): SettingsStorage & { data: Record<string, unknown> } {
  const data = { ...initial };
  return {
    data,
    get: async (key) => (key in data ? { [key]: data[key] } : {}),
    set: async (items) => void Object.assign(data, items),
  };
}

describe('réglages d’affichage', () => {
  it('sont désactivés par défaut', async () => {
    expect(await readSettings(memoryStorage())).toEqual({ hideCardStats: false, compactMode: false, pausePrices: false });
  });

  it('complètent un réglage absent et ignorent une valeur invalide', () => {
    expect(parseSettings({ compactMode: true })).toEqual({ hideCardStats: false, compactMode: true, pausePrices: false });
    expect(parseSettings({ hideCardStats: 'oui', compactMode: true })).toEqual({ hideCardStats: false, compactMode: true, pausePrices: false });
    expect(parseSettings('n’importe quoi')).toEqual(DEFAULT_SETTINGS);
  });

  it('changent un réglage sans toucher l’autre', async () => {
    const storage = memoryStorage({ [SETTINGS_KEY]: { hideCardStats: true, compactMode: false } });
    expect(await updateSettings(storage, { compactMode: true })).toEqual({ hideCardStats: true, compactMode: true, pausePrices: false });
    expect(storage.data[SETTINGS_KEY]).toEqual({ hideCardStats: true, compactMode: true, pausePrices: false });
  });
});

describe('pages du mode compact', () => {
  it('collection et collection globale seulement, pas la page Familles', () => {
    expect(isCompactPage('/collection', '')).toBe(true);
    expect(isCompactPage('/collection', '?rarity=L')).toBe(true);
    expect(isCompactPage('/global-collection', '')).toBe(true);
    expect(isCompactPage('/collection', '?wm=familles&famille=abc')).toBe(false);
    expect(isCompactPage('/marketplace', '')).toBe(false);
    expect(isCompactPage('/collections', '')).toBe(false);
  });
});
