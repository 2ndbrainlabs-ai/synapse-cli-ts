// src/system/secrets.ts
//
// Does a piece of system metadata look like it contains a secret? Runs before
// anything is written or sent. The backend refuses the same patterns, so an
// older or modified CLI cannot get them stored either.

const PATTERNS: RegExp[] = [
  /\b(?:sk|pk|rk)[-_](?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{12,}/,
  /\bsyn(?:_live_|_test_|-api-)[A-Za-z0-9_-]{8,}/,
  /\b(?:gh[pousr]_|github_pat_|glpat-)[A-Za-z0-9_-]{12,}/,
  /\bxox[a-z]-[A-Za-z0-9-]{8,}/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{12,}/,
  /\bAIza[A-Za-z0-9_-]{20,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /-----BEGIN [A-Z ]*(?:KEY|CERTIFICATE)/,
  /\b(?:[Bb]earer|BEARER|[Bb]asic|BASIC)\s+(?=\S*[0-9A-Z=])[A-Za-z0-9._~+/=-]{16,}/,
  // user:password@ in a URL
  /:\/\/[^\s/@:]*:[^\s/@]+@/,
  /(?:passw(?:or)?d|pwd|secret|token|api[-_ ]?key|access[-_ ]?key|credential)["']?\s*=\s*["']?(?![<$])[^\s"']{4,}/i,
  /(?:passw(?:or)?d|pwd|secret|token|api[-_ ]?key|access[-_ ]?key|credential)["']?\s*:\s*["']?(?![<$])(?=\S*\d)[^\s"']{6,}/i,
  /[?&](?:key|sig|signature|auth|code)=[^\s&]{6,}/i,
  // Random-looking: a long run of letters and digits, or a longer one with
  // - and _ and at least five digits.
  /(?<![A-Za-z0-9])(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[A-Z])(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{32,}/,
  /(?<![\w-])(?=[\w-]*[a-z])(?=[\w-]*[A-Z])(?=(?:[A-Za-z_-]*\d){5})[A-Za-z0-9_-]{40,}/,
];

const LONG_HEX = /(?<![A-Za-z0-9])[0-9a-fA-F]{32,}(?![A-Za-z0-9])/;

/** `allowHex`: a version may be a git commit. */
export function looksLikeSecret(text: string, opts: { allowHex?: boolean } = {}): boolean {
  return PATTERNS.some((p) => p.test(text)) || (!opts.allowHex && LONG_HEX.test(text));
}

/** Path of the first string that looks like a secret, or null. Never its value. */
export function findSecret(value: unknown, at = ""): string | null {
  if (typeof value === "string") {
    return looksLikeSecret(value, { allowHex: at.startsWith("versions") }) ? at : null;
  }
  if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) {
      const found = findSecret(v, `${at}[${i}]`);
      if (found !== null) return found;
    }
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (looksLikeSecret(k)) return at ? `${at} (a field name)` : "a field name";
      const found = findSecret(v, at ? `${at}.${k}` : k);
      if (found !== null) return found;
    }
  }
  return null;
}
