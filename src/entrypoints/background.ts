import { db } from '@/lib/db';

export default defineBackground(() => {
  // Ouvre la base au démarrage pour qu'elle soit créée dès l'installation.
  db.open()
    .then(() => console.info(`[WikiMasters] base « ${db.name} » prête (v${db.verno})`))
    .catch((err) => console.error('[WikiMasters] ouverture de la base impossible', err));
});
