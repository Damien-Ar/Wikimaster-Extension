import { z } from 'zod';

/**
 * Réglages du joueur, dans chrome.storage.local (pas dans la base : ce ne sont pas des données métier).
 * - hideCardStats : masque l'attaque et la défense des cartes et de leur fiche (legacy n° 25).
 * - compactMode : réduit les cartes de /collection et /global-collection (legacy n° 26).
 * - pausePrices : coupe le job qui charge les prix (la file se remplit toujours, les badges ne changent pas).
 */
export const SETTINGS_KEY = 'displaySettings';

export const SettingsSchema = z.object({
  hideCardStats: z.boolean().catch(false),
  compactMode: z.boolean().catch(false),
  pausePrices: z.boolean().catch(false),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: Settings = { hideCardStats: false, compactMode: false, pausePrices: false };

/** Valeur stockée, complétée ou corrigée : un champ absent ou invalide prend sa valeur par défaut. */
export function parseSettings(raw: unknown): Settings {
  const parsed = SettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : { ...DEFAULT_SETTINGS };
}

/** Accès minimal à chrome.storage.local, injecté pour les tests. */
export interface SettingsStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export async function readSettings(storage: SettingsStorage): Promise<Settings> {
  const stored = await storage.get(SETTINGS_KEY);
  return parseSettings(stored[SETTINGS_KEY]);
}

/** Change un ou plusieurs réglages en gardant les autres. */
export async function updateSettings(storage: SettingsStorage, patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await readSettings(storage)), ...patch };
  await storage.set({ [SETTINGS_KEY]: next });
  return next;
}

/** Pages où le mode compact s'applique (comme le legacy). /collection?wm=familles n'en fait pas partie. */
export function isCompactPage(pathname: string, search: string): boolean {
  if (new URLSearchParams(search).get('wm') === 'familles') return false;
  return ['/collection', '/global-collection'].some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
