import { createHash } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findSecret, looksLikeSecret } from "../../../src/system/secrets.js";

const PATTERNS = fileURLToPath(new URL("../../../src/system/secret-patterns.json", import.meta.url));
const VECTORS = fileURLToPath(new URL("./secret-vectors.json", import.meta.url));

// The Synapse backend has identical copies of both files and pins the same
// checksums. To change one: make the same change there, and update the checksum
// in both repositories.
const CHECKSUMS = [
  [PATTERNS, "16f7fccfe36f68d70cdf600ef27c3cdd2fb096f033ade23b8a03de9593c21e0f"],
  [VECTORS, "8c9ec5d3b6b55148a5a4ff669cf839877a9487143b49ad7503c55535823cdca5"],
];

const vectors = JSON.parse(fs.readFileSync(VECTORS, "utf-8")) as {
  secret: string[][];
  secret_except_in_versions: string[][];
  ordinary: string[];
};
// Fake credentials, put together at run time so scanners don't flag the file.
const SECRETS = vectors.secret.map((parts) => parts.join(""));
const HEX = vectors.secret_except_in_versions.map((parts) => parts.join(""));

describe("the shared files", () => {
  it.each(CHECKSUMS)("%s is the one the backend has", (file, checksum) => {
    expect(createHash("sha256").update(fs.readFileSync(file)).digest("hex")).toBe(checksum);
  });
});

describe("looksLikeSecret", () => {
  it.each(SECRETS)("refuses sample %#", (s) => {
    expect(looksLikeSecret(s)).toBe(true);
    expect(looksLikeSecret(`see ${s} for details`)).toBe(true);
    expect(looksLikeSecret(s, { version: true })).toBe(true);
  });

  it.each(HEX)("refuses a long hex string, except as a version %#", (s) => {
    expect(looksLikeSecret(s)).toBe(true);
    expect(looksLikeSecret(s, { version: true })).toBe(false);
  });

  it.each(vectors.ordinary)("allows ordinary text: %s", (s) => {
    expect(looksLikeSecret(s)).toBe(false);
  });
});

describe("findSecret", () => {
  it("names the field and not the value", () => {
    const at = findSecret({ name: "x", capabilities: [{ name: "a" }, { name: "b", description: SECRETS[0] }] });
    expect(at).toBe("capabilities[1].description");
    expect(findSecret({ [SECRETS[0]]: "x" })).toBe("a field name");
  });

  it("allows a git commit as a version only", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    expect(findSecret({ versions: [sha] })).toBeNull();
    expect(findSecret({ source: sha })).toBe("source");
    expect(findSecret({ versions: [SECRETS[1]] })).toBe("versions[0]");
  });
});
