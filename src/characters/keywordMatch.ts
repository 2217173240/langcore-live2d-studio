const HAS_ASCII_ALNUM_RE = /[a-z0-9]/i;

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Splits a whitespace-delimited keyword string or keyword array into normalized tokens.
 */
export function parseKeywordTokens(raw?: string | readonly string[] | null): string[] {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : [raw];
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    for (const tok of item.trim().split(/\s+/)) {
      if (tok.length > 0) out.push(tok);
    }
  }
  return out;
}

/**
 * Generic Unicode-aware keyword matcher for voice/text triggers.
 *
 * - Normalizes both query and tokens with NFKC + lowercase.
 * - Tokens containing Latin/ASCII letters or digits require Unicode word boundaries
 *   `(?<![\p{L}\p{N}_])tok(?![\p{L}\p{N}_])` so substrings inside longer words (e.g.
 *   `"streamer"`/`"game"`/`"camera"` vs `"ame"`, `"alive"` vs `"live"`, `"category"` vs `"cat"`)
 *   never false-trigger.
 * - CJK / Kana / non-ASCII tokens require length >= 2 substring match.
 */
export function matchesKeywordQuery(query: string, keywords: readonly string[]): boolean {
  const normalizedQuery = query.normalize('NFKC').toLowerCase().trim();
  if (!normalizedQuery || keywords.length === 0) return false;

  for (const rawTok of keywords) {
    if (typeof rawTok !== 'string') continue;
    const tok = rawTok.normalize('NFKC').toLowerCase().trim();
    if (tok.length < 2) continue;

    if (HAS_ASCII_ALNUM_RE.test(tok)) {
      const pattern = new RegExp(
        `(?<![\\p{L}\\p{N}_])${escapeRegExp(tok)}(?![\\p{L}\\p{N}_])`,
        'u'
      );
      if (pattern.test(normalizedQuery)) return true;
    } else if (normalizedQuery.includes(tok)) {
      return true;
    }
  }

  return false;
}
