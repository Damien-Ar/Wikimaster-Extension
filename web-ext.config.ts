import { resolve } from 'node:path';
import { defineWebExtConfig } from 'wxt';

// Navigateur lancé par `npm run dev` et `npm run dev:windows` (Brave sous Windows) ou `npm run dev:why`
// (Chromium de ce PC). Les scripts de `dev:*` posent WM_CHROMIUM_BINARY et WM_CHROMIUM_PROFILE ;
// sans eux, c'est la configuration Windows. Le profil garde la connexion à WikiMasters d'une session à l'autre
// (`.browser-profile/` est ignoré par git).
export default defineWebExtConfig({
  binaries: {
    chrome: process.env.WM_CHROMIUM_BINARY ?? 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
  },
  chromiumProfile: process.env.WM_CHROMIUM_PROFILE ?? resolve('.browser-profile'),
  keepProfileChanges: true,
  startUrls: ['https://www.wiki-masters.com/'],
});
