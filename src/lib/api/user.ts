/**
 * Id du joueur (uuid Supabase). Lu depuis la session du site, sans jamais garder ni transmettre les jetons :
 * seul l'id en sort.
 */

const USER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUserId = (value: unknown): value is string => typeof value === 'string' && USER_ID_PATTERN.test(value);

/** Décode du base64 ou du base64url (avec ou sans remplissage) en texte UTF-8. */
function decodeBase64(value: string): string {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/**
 * Id du joueur lu dans le cookie de session Supabase (`sb-<projet>-auth-token`, éventuellement découpé en
 * `.0`, `.1`…). Seul user.id est lu : les jetons du cookie ne sont jamais renvoyés ni gardés.
 */
export function parseUserIdFromCookies(cookieString: string | null | undefined): string | null {
  const chunks = new Map<number, string>();
  for (const part of String(cookieString || '').split(';')) {
    const entry = part.trim();
    const separator = entry.indexOf('=');
    if (separator < 0) continue;
    const match = entry.slice(0, separator).match(/^sb-[a-z0-9]+-auth-token(?:\.(\d+))?$/i);
    if (!match) continue;
    chunks.set(match[1] === undefined ? 0 : Number(match[1]), entry.slice(separator + 1));
  }
  if (!chunks.size) return null;

  let raw = [...chunks.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, value]) => value)
    .join('');
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // Valeur déjà décodée.
  }

  try {
    const json = raw.startsWith('base64-') ? decodeBase64(raw.slice(7)) : raw;
    const id = (JSON.parse(json) as { user?: { id?: unknown } } | null)?.user?.id;
    return isUserId(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * Id du joueur tiré de l'en-tête Authorization Supabase (`Bearer <jwt>`) : champ `sub` de la partie centrale.
 * Secours quand le cookie n'est pas lisible. Rien d'autre n'est lu ; le jeton n'est ni gardé ni journalisé.
 * Null si l'en-tête n'est pas un JWT ou si `sub` n'est pas un uuid (clé anonyme, par exemple).
 */
export function userIdFromAuthorization(authorization: string | null | undefined): string | null {
  const token = String(authorization || '')
    .replace(/^bearer\s+/i, '')
    .trim();
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const sub = (JSON.parse(decodeBase64(parts[1])) as { sub?: unknown } | null)?.sub;
    return isUserId(sub) ? sub : null;
  } catch {
    return null;
  }
}
