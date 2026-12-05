import { browser } from 'wxt/browser';
import { DEFAULT_SETTINGS, isCompactPage, parseSettings, readSettings, SETTINGS_KEY, type Settings } from '@/lib/settings';

/** Réglages d'affichage, changés depuis le popup seulement. */
const display: Settings = { ...DEFAULT_SETTINGS };

/** Classes posées sur <html> : le CSS (style.css) fait le reste. */
export function applyDisplay() {
  const root = document.documentElement;
  root.classList.toggle('wm-hide-card-stats', display.hideCardStats);
  root.classList.toggle('wm-compact-mode', display.compactMode && isCompactPage(location.pathname, location.search));
}

/** Lit les réglages et suit leurs changements (popup). Renvoie la fonction d'arrêt. */
export function watchDisplay(): () => void {
  void readSettings(browser.storage.local).then((settings) => {
    Object.assign(display, settings);
    applyDisplay();
  });
  const onChanged = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== 'local' || !(SETTINGS_KEY in changes)) return;
    Object.assign(display, parseSettings(changes[SETTINGS_KEY]!.newValue));
    applyDisplay();
  };
  browser.storage.onChanged.addListener(onChanged);
  return () => {
    browser.storage.onChanged.removeListener(onChanged);
    document.documentElement.classList.remove('wm-hide-card-stats', 'wm-compact-mode');
  };
}
