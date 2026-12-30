import { z } from 'zod';
import type { WikiMasterDB } from '../db/db';
import { familySchema, type Family } from '../db/schemas';
import { cardFromSupabaseRow } from '../cards/supabaseCard';
import { FAMILY_NAME_MAX } from './families';

/**
 * Export et import des familles en fichier JSON.
 * Format : un tableau, une entrée par famille :
 *   [{ "id": "<family_id>", "name": "…", "cards": ["<card_id>", …], "picture": "<card_id>" | null, "updated_at": "<ISO 8601>", "tag": "<tag_id>", "max_price": <entier> }]
 * tag (étiquette liée) n'est écrit que pour une famille liée. À l'import, un tag inconnu ou déjà lié à une autre
 * famille n'est pas repris.
 * max_price (prix maximum) n'est écrit que s'il est réglé ; absent à l'import : sans limite, même en écrasant.
 * À l'import, seul cards est obligatoire. Une entrée invalide fait refuser tout le fichier.
 */

/** Une famille dans le fichier. */
export type FamilyFileEntry = {
  id: string;
  name: string;
  cards: string[];
  picture: string | null;
  updated_at: string;
  tag?: string;
  max_price?: number;
};

/** Entrée du fichier validée et nettoyée, prête à importer. */
export type ImportEntry = {
  /** Id du fichier ; null : nouvelle famille (pas d'id, ou id déjà vu plus haut dans le fichier). */
  id: string | null;
  name: string;
  card_ids: string[];
  /** Image : null si absente ou si la carte n'est pas dans la famille. */
  cover_card_id: string | null;
  /** Date de dernière modification du fichier (ms) ; null si absente ou illisible. */
  updated_at: number | null;
  /** Étiquette liée dans le fichier ; absent si le fichier n’en a pas. */
  tag_id?: string;
  /** Prix maximum ; absent : sans limite. */
  max_price?: number;
};

/** Choix pour une famille du fichier dont l'id existe déjà. */
export type ConflictChoice = 'overwrite' | 'duplicate';

export type ImportPreviewItem = {
  /** Position de l'entrée dans le fichier (0 = première). */
  index: number;
  name: string;
  cards: number;
  updated_at: number | null;
  /** Famille de même id déjà présente : conflit à trancher. */
  existing: { family_id: string; name: string; cards: number; updated_at: number } | null;
};

export type ImportPreview = {
  items: ImportPreviewItem[];
  /** Cartes du fichier absentes de la table cards (à lire sur le site après l'import). */
  missing_cards: number;
};

export type ImportResult = {
  created: number;
  overwritten: number;
  duplicated: number;
  /** Ids des familles écrites, dans l'ordre du fichier. */
  family_ids: string[];
  /** Cartes des familles importées absentes de la table cards. */
  missing_card_ids: string[];
  /** Noms des familles importées sans le lien d'étiquette du fichier (inconnue ou déjà liée). */
  tags_skipped: string[];
};

/** Taille maximale d'un fichier importé. */
export const FAMILY_FILE_MAX_BYTES = 5 * 1024 * 1024;

const cardId = z.string().trim().min(1, 'id de carte vide').max(200);

const entrySchema = z.object({
  id: z.string().trim().max(200).nullish(),
  name: z.string().nullish(),
  cards: z.array(cardId),
  picture: z.string().trim().max(200).nullish(),
  updated_at: z.union([z.string(), z.number()]).nullish(),
  tag: z.string().trim().max(200).nullish(),
  max_price: z.number().int().positive().nullish(),
});

/** Nom par défaut d'une entrée sans nom (position dans le fichier, à partir de 1). */
export const defaultImportName = (index: number) => `Famille importée ${index + 1}`;

const cleanName = (name: string | null | undefined) =>
  String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, FAMILY_NAME_MAX).trim();

/** Date ISO 8601 (ou ms) → ms ; null si illisible ou absurde. */
function parseDate(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : null;
}

/** Premier problème d'une entrée, en français. */
function entryProblem(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'entrée invalide';
  const [field] = issue.path;
  if (issue.path.length === 0) return 'ce n’est pas un objet { "cards": […] }';
  if (field === 'cards') {
    if (issue.path.length === 1) return '« cards » doit être un tableau d’ids de cartes';
    return `« cards » contient une valeur invalide (position ${Number(issue.path[1]) + 1})`;
  }
  return `champ « ${String(field)} » invalide`;
}

/**
 * Valide le contenu d'un fichier (déjà lu en JSON) et le nettoie : doublons de cartes retirés, nom par défaut,
 * image hors de la famille ignorée. Un id présent deux fois : seule la première entrée le garde.
 * Lève une erreur lisible (avec le numéro de l'entrée fautive) : rien n'est importé.
 */
export function parseFamilyEntries(value: unknown): ImportEntry[] {
  if (!Array.isArray(value)) throw new Error('Fichier invalide : il doit contenir un tableau de familles [ … ].');
  if (!value.length) throw new Error('Le fichier ne contient aucune famille.');
  const seen = new Set<string>();
  return value.map((raw, index) => {
    const parsed = entrySchema.safeParse(raw);
    if (!parsed.success) throw new Error(`Fichier invalide : famille n° ${index + 1}, ${entryProblem(parsed.error)}. Rien n’a été importé.`);
    const entry = parsed.data;
    const card_ids = [...new Set(entry.cards)];
    const id = entry.id && !seen.has(entry.id) ? entry.id : null;
    if (id) seen.add(id);
    const picture = entry.picture || null;
    return {
      id,
      name: cleanName(entry.name) || defaultImportName(index),
      card_ids,
      cover_card_id: picture && card_ids.includes(picture) ? picture : null,
      updated_at: parseDate(entry.updated_at),
      ...(entry.tag ? { tag_id: entry.tag } : {}),
      ...(entry.max_price ? { max_price: entry.max_price } : {}),
    };
  });
}

/** Texte du fichier → entrées validées. Lève une erreur lisible. */
export function parseFamilyFile(text: string): ImportEntry[] {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new Error('Fichier invalide : ce n’est pas du JSON.');
  }
  return parseFamilyEntries(json);
}

/** Familles → entrées du fichier, triées par nom. ids : familles choisies (toutes si absent). */
export function exportFamilies(families: readonly Family[], ids?: ReadonlySet<string> | readonly string[]): FamilyFileEntry[] {
  const wanted = ids ? new Set(ids) : null;
  return families
    .filter((f) => !wanted || wanted.has(f.family_id))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'))
    .map((f) => ({
      id: f.family_id,
      name: f.name,
      cards: [...f.card_ids],
      picture: f.cover_card_id,
      updated_at: new Date(f.updated_at).toISOString(),
      ...(f.tag_id ? { tag: f.tag_id } : {}),
      ...(f.max_price ? { max_price: f.max_price } : {}),
    }));
}

/** Contenu du fichier : JSON indenté. */
export const familyFileText = (entries: readonly FamilyFileEntry[]) => `${JSON.stringify(entries, null, 2)}\n`;

/** Nom du fichier : wikimasters-familles-AAAA-MM-JJ.json (date locale). */
export function familyFileName(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `wikimasters-familles-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

/** Familles de la base choisies pour l'export. */
export async function exportFromDb(db: WikiMasterDB, familyIds: readonly string[]): Promise<FamilyFileEntry[]> {
  const families = (await db.families.bulkGet([...new Set(familyIds)])).filter((f): f is Family => Boolean(f));
  return exportFamilies(families);
}

async function unknownCards(db: WikiMasterDB, cardIds: Iterable<string>): Promise<string[]> {
  const ids = [...new Set(cardIds)];
  const cards = await db.cards.bulkGet(ids);
  return ids.filter((_, i) => !cards[i]);
}

/** Cartes de toutes les familles absentes de la table cards (import fait sans session du site, par exemple). */
export async function unknownFamilyCards(db: WikiMasterDB): Promise<string[]> {
  return unknownCards(db, (await db.families.toArray()).flatMap((f) => f.card_ids));
}

/** Ce que ferait l'import : familles en conflit (même id déjà présent) et cartes inconnues. */
export async function previewImport(db: WikiMasterDB, entries: readonly ImportEntry[]): Promise<ImportPreview> {
  const existing = await db.families.bulkGet(entries.map((e) => e.id ?? ''));
  const items = entries.map((entry, index) => {
    const found = entry.id ? existing[index] : undefined;
    return {
      index,
      name: entry.name,
      cards: entry.card_ids.length,
      updated_at: entry.updated_at,
      existing: found
        ? { family_id: found.family_id, name: found.name, cards: found.card_ids.length, updated_at: found.updated_at }
        : null,
    };
  });
  return { items, missing_cards: (await unknownCards(db, entries.flatMap((e) => e.card_ids))).length };
}

/** Nom d'une famille dupliquée : « (importée) » s'ajoute quand il serait identique à celui de la famille existante. */
function duplicateName(name: string, existingName: string): string {
  if (name !== existingName) return name;
  const suffix = ' (importée)';
  return `${name.slice(0, FAMILY_NAME_MAX - suffix.length).trim()}${suffix}`;
}

/**
 * Écrit les familles du fichier, dans une transaction.
 * - id déjà présent : choices[index] « overwrite » (la famille prend nom, cartes, image et date du fichier ;
 *   sa date de création est gardée) ou « duplicate » (nouvelle famille, nouvel id) ; sans choix : duplicate.
 * - sinon : nouvelle famille, avec l'id du fichier s'il y en a un (il est libre), sinon un nouvel id.
 * created_at = now pour toute famille créée ; updated_at = date du fichier si elle est valide, sinon now.
 */
export async function applyImport(
  db: WikiMasterDB,
  entries: readonly ImportEntry[],
  choices: Readonly<Record<number, ConflictChoice>> = {},
  { now = Date.now(), newId = () => crypto.randomUUID() }: { now?: number; newId?: () => string } = {},
): Promise<ImportResult> {
  const result: ImportResult = { created: 0, overwritten: 0, duplicated: 0, family_ids: [], missing_card_ids: [], tags_skipped: [] };
  await db.transaction('rw', db.families, db.cards, db.tags, async () => {
    for (const [index, entry] of entries.entries()) {
      const existing = entry.id ? await db.families.get(entry.id) : undefined;
      const updated_at = entry.updated_at ?? now;
      const content = { card_ids: entry.card_ids, cover_card_id: entry.cover_card_id, max_price: entry.max_price, updated_at };
      let family: Family;
      if (existing && choices[index] === 'overwrite') {
        family = { ...existing, ...content, name: entry.name };
        result.overwritten += 1;
      } else if (existing) {
        family = { ...content, family_id: newId(), name: duplicateName(entry.name, existing.name), created_at: now };
        result.duplicated += 1;
      } else {
        family = { ...content, family_id: entry.id ?? newId(), name: entry.name, created_at: now };
        result.created += 1;
      }
      if (entry.tag_id) {
        const taken = (await db.families.toArray()).some((f) => f.tag_id === entry.tag_id && f.family_id !== family.family_id);
        // Sinon la famille garde son lien actuel (écrasement) ou reste sans lien.
        if (!taken && (await db.tags.get(entry.tag_id))) family = { ...family, tag_id: entry.tag_id };
        else result.tags_skipped.push(family.name);
      }
      await db.families.put(familySchema.parse(family));
      result.family_ids.push(family.family_id);
    }
    result.missing_card_ids = await unknownCards(db, entries.flatMap((e) => e.card_ids));
  });
  return result;
}

/** Lignes Supabase lues pour l'import → cartes enregistrées ; renvoie les ids enregistrés. */
export async function saveCardRows(db: WikiMasterDB, rows: readonly unknown[], now = Date.now()): Promise<string[]> {
  const cards = rows.map((row) => cardFromSupabaseRow(row, now)).filter((c) => c !== null);
  if (cards.length) await db.cards.bulkPut(cards);
  return cards.map((c) => c.card_id);
}

/** Découpe une liste en lots. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export type MissingCardsLoad = {
  /** Cartes lues et enregistrées. */
  loaded: string[];
  /** Ids absents de la réponse du site (carte introuvable). */
  notFound: string[];
  /** Ids non demandés ou dont la lecture a échoué (session absente, erreur). */
  notLoaded: string[];
  /** La session Supabase du site n'a pas encore été vue. */
  noSession: boolean;
  error: string | null;
};

/**
 * Lit les cartes manquantes par lots, un lot à la fois, avec un écart de 1 à 2 s entre deux.
 * fetchBatch : lignes Supabase du lot (lève 'no-session' ou une autre erreur) ; save : enregistre les lignes,
 * renvoie les ids enregistrés. À la première erreur, les lots restants ne sont pas demandés.
 */
export async function loadMissingCards(
  cardIds: readonly string[],
  {
    fetchBatch,
    save,
    batchSize,
    noSessionError,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random = Math.random,
    onProgress,
  }: {
    fetchBatch: (ids: string[]) => Promise<unknown[]>;
    save: (rows: unknown[]) => Promise<string[]>;
    batchSize: number;
    noSessionError: string;
    sleep?: (ms: number) => Promise<unknown>;
    random?: () => number;
    onProgress?: (done: number, total: number) => void;
  },
): Promise<MissingCardsLoad> {
  const out: MissingCardsLoad = { loaded: [], notFound: [], notLoaded: [], noSession: false, error: null };
  const batches = chunk([...new Set(cardIds)], batchSize);
  for (const [i, batch] of batches.entries()) {
    if (i > 0) await sleep(1000 + random() * 1000);
    try {
      const saved = new Set(await save(await fetchBatch(batch)));
      for (const id of batch) (saved.has(id) ? out.loaded : out.notFound).push(id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      out.noSession = message === noSessionError;
      out.error = out.noSession ? null : message;
      out.notLoaded = batches.slice(i).flat();
      break;
    }
    onProgress?.(i + 1, batches.length);
  }
  return out;
}
