import { resolve } from 'node:path';
import { defineWebExtConfig } from 'wxt';

// Navigateur lancé par `npm run dev`. Le profil est gardé dans `.browser-profile/`
// (ignoré par git) pour conserver la connexion à WikiMasters d'une session à l'autre.
export default defineWebExtConfig({
  binaries: {
    chrome: 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
  },
  chromiumProfile: resolve('.browser-profile'),
  keepProfileChanges: true,
  startUrls: ['https://www.wiki-masters.com/'],
});
