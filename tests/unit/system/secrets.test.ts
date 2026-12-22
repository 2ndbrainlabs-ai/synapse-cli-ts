import { describe, expect, it } from "vitest";
import { findSecret, looksLikeSecret } from "../../../src/system/secrets.js";

// Fake credentials, put together at run time so scanners don't flag this file.
const j = (...parts: string[]): string => parts.join("");

const SECRETS = [
  j("sk", "-ant-api03-", "abcdef123456"),
  j("sk", "_live_", "51HxAbCdEfGh1234"),
  j("syn", "_live_", "abcdefgh1234"),
  j("syn", "-api-", "k".repeat(20)),
  j("ghp", "_", "a1B2".repeat(9)),
  j("AK", "IA", "ABCDEFGH12345678"),
  j("xox", "b-", "1234567890-abc"),
  j("ey", "JhbGciOiJIUzI1", ".", "eyJzdWIiOiIx"),
  j("-----BEGIN ", "PRIVATE KEY-----"),
  j("Authorization: Bearer ", "abcdEFGH12345678"),
  j("postgres://bob:", "hunter22@db.example.com/x"),
  j("the password", "=hunter22"),
  j("api_key: ", "abc123def"),
  j("https://example.com/x?sig=", "abcdef123"),
  j("aB3dE5fG7hJ9kL1m", "N2pQ4rS6tU8vW0xY"),
  "0123456789abcdef".repeat(2),
];

describe("looksLikeSecret", () => {
  it.each(SECRETS)("refuses sample %#", (s) => {
    expect(looksLikeSecret(s)).toBe(true);
    expect(looksLikeSecret(`see ${s} for details`)).toBe(true);
  });

  it.each([
    "Resets a password: sends the user a link",
    "Uses API keys and bearer tokens",
    "Basic authentication over TLS",
    "Rotate secret: replaces it",
    "sk-learn-based-forecasting",
    "Reads https://example.com/docs?page=2",
    "Customer_Invoice_Reconciliation_Service_V2_Production",
    "55555555-5555-5555-5555-55555555555a",
    "password=${DB_PASSWORD}",
    "api_key=<your key>",
  ])("allows ordinary text: %s", (s) => {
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
