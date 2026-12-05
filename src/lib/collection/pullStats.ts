import type { WikiMasterDB } from '../db/db';
import { RARITIES, type Pull, type Rarity } from '../db/schemas';

/** Répartition des cartes tirées par rareté (panneau « Vos statistiques » de /pulls). */
export type PullStats = {
  counts: Record<Rarity, number>;
  total: number;
  /** Part de chaque rareté, de 0 à 100 ; 0 partout si rien n'est compté. */
  percents: Record<Rarity, number>;
};

/**
 * Ajoute des tirages au journal. Un tirage déjà enregistré (même pull_id) garde sa date :
 * rejouer la même réponse du site ne compte pas deux fois. Renvoie le nombre de nouveaux tirages.
 */
export async function recordPulls(db: WikiMasterDB, pulls: Pull[]): Promise<number> {
  if (!pulls.length) return 0;
  return db.transaction('rw', db.pulls, async () => {
    const existing = await db.pulls.bulkGet(pulls.map((p) => p.pull_id));
    const fresh = new Map<string, Pull>();
    pulls.forEach((pull, i) => {
      if (!existing[i] && !fresh.has(pull.pull_id)) fresh.set(pull.pull_id, pull);
    });
    await db.pulls.bulkAdd([...fresh.values()]);
    return fresh.size;
  });
}

/** Total et pourcentages à partir des comptes par rareté. */
export function pullDistribution(counts: Partial<Record<Rarity, number>>): PullStats {
  const full = {} as Record<Rarity, number>;
  for (const rarity of RARITIES) full[rarity] = Math.max(0, counts[rarity] ?? 0);
  const total = RARITIES.reduce((sum, rarity) => sum + full[rarity], 0);
  const percents = {} as Record<Rarity, number>;
  for (const rarity of RARITIES) percents[rarity] = total > 0 ? (full[rarity] / total) * 100 : 0;
  return { counts: full, total, percents };
}

/** Répartition des tirages enregistrés, comptée sur l'index rarity. */
export async function readPullStats(db: WikiMasterDB): Promise<PullStats> {
  const counts = await Promise.all(RARITIES.map((rarity) => db.pulls.where('rarity').equals(rarity).count()));
  return pullDistribution(Object.fromEntries(RARITIES.map((rarity, i) => [rarity, counts[i]!])));
}

/** Vide le journal des tirages (« Réinitialiser les statistiques »). */
export async function resetPullStats(db: WikiMasterDB): Promise<void> {
  await db.pulls.clear();
}

/** Pourcentage affiché comme le legacy : français, 0 à 1 décimale (« 33,3 % »). */
export function formatPullPercent(percent: number): string {
  return `${percent.toLocaleString('fr-FR', { minimumFractionDigits: 0, maximumFractionDigits: 1 })} %`;
}
