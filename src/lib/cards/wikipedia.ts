import type { WikiMasterDB } from '../db/db';
import { normalizeTitle } from '../prices/lookup';

/** Lien Wikipédia d'une carte : celui du site s'il est connu, sinon construit depuis le titre (comme le legacy). */
export function wikipediaUrlFor(title: string, known?: string | null): string | null {
  if (known) return known;
  const normalized = normalizeTitle(title);
  return normalized ? `https://fr.wikipedia.org/wiki/${encodeURIComponent(normalized.replace(/ /g, '_'))}` : null;
}

/** Liens Wikipédia connus de la table cards, par titre. */
export async function knownWikipediaUrls(db: WikiMasterDB, names: readonly string[]): Promise<Record<string, string>> {
  const wanted = [...new Set(names.map(normalizeTitle).filter(Boolean))];
  const cards = await db.cards.where('name').anyOf(wanted).toArray();
  const urls: Record<string, string> = {};
  for (const card of cards) if (card.wikipedia_url) urls[normalizeTitle(card.name)] = card.wikipedia_url;
  return urls;
}
