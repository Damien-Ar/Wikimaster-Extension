import { z } from 'zod';

/**
 * Zod 4 compile ses schémas avec `new Function` quand c'est permis, et le teste au démarrage. Le CSP d'une
 * extension MV3 interdit eval : le test échoue sans conséquence, mais Chrome le signale dans la console
 * (« Hash of blocked script: eval-sha256-… »). Ce module est importé en premier par chaque point d'entrée,
 * avant la création des schémas : la validation reste correcte, sans compilation ni message.
 */
z.config({ jitless: true });
