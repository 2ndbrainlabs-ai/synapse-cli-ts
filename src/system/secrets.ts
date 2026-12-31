// src/system/secrets.ts
//
// Does a piece of system metadata look like it contains a secret? Runs before
// anything is written or sent. The patterns are data (secret-patterns.json):
// the backend loads an identical copy and refuses the same text, so an older or
// modified CLI cannot get it stored either. tests/unit/system/secrets.test.ts
// pins the file and says how to change it.

import source from "./secret-patterns.json";

interface PatternSource {
  id: string;
  regex: string;
  ignore_case?: boolean;
  allowed_in_versions?: boolean;
}

const PATTERNS = (source.patterns as PatternSource[]).map((p) => ({
  regex: new RegExp(p.regex, p.ignore_case ? "iu" : "u"),
  allowedInVersions: p.allowed_in_versions === true,
}));

/** `version`: the text is a version, which may be a git commit. */
export function looksLikeSecret(text: string, opts: { version?: boolean } = {}): boolean {
  return PATTERNS.some((p) => !(opts.version && p.allowedInVersions) && p.regex.test(text));
}

/** Path of the first string that looks like a secret, or null. Never its value. */
export function findSecret(value: unknown, at = ""): string | null {
  if (typeof value === "string") {
    return looksLikeSecret(value, { version: at.startsWith("versions") }) ? at : null;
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
