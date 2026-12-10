// Helpers for lazy SQL autocomplete (extracting referenced tables) and cursor identifier lookup.

/** Extracts known table names referenced in `sql` as whole tokens (case-insensitive). */
export function extractReferencedTables(sql: string, knownTables: string[]): string[] {
  if (!sql.trim() || knownTables.length === 0) return [];
  const lower = sql.toLowerCase();
  const seen = new Set<string>();
  const out: string[] = [];

  for (const name of knownTables) {
    if (seen.has(name)) continue;
    const shortName = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
    const candidates = shortName !== name ? [name.toLowerCase(), shortName.toLowerCase()] : [name.toLowerCase()];
    const matched = candidates.some((cand) => {
      if (!cand) return false;
      let idx = lower.indexOf(cand);
      while (idx !== -1) {
        const before = idx === 0 ? "" : lower[idx - 1];
        const after = idx + cand.length >= lower.length ? "" : lower[idx + cand.length];
        if (!/[a-z0-9_$]/.test(before) && !/[a-z0-9_$]/.test(after)) return true;
        idx = lower.indexOf(cand, idx + cand.length);
      }
      return false;
    });
    if (matched) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

/** Extracts the identifier (optionally `schema.table`) around `pos`, stripping surrounding quotes. */
export function wordAtCursor(doc: string, pos: number): string | null {
  if (!doc) return null;
  const identChar = /[A-Za-z0-9_$.`"[\]]/;
  let start = Math.min(pos, doc.length);
  while (start > 0 && identChar.test(doc[start - 1])) start--;
  let end = Math.min(pos, doc.length);
  while (end < doc.length && identChar.test(doc[end])) end++;
  const raw = doc.slice(start, end).trim();
  if (!raw) return null;
  const cleaned = raw.replace(/[`"[\]]/g, "");
  return cleaned || null;
}
