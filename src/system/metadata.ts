// src/system/metadata.ts
//
// The system metadata file (`synapse.system.json`): schema, validation, read
// and write. Validation messages name the field and never repeat its value.

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { findSecret } from "./secrets.js";

export const SYSTEM_FILE = "synapse.system.json";

export const AUTH_TYPES = ["none", "api_key", "bearer", "basic", "oauth2", "other"] as const;
export const CONNECTION_KINDS = ["feeds", "depends_on", "syncs_with", "shares_data"] as const;
export const DEFAULT_KIND: ConnectionKind = "depends_on";

export type ConnectionKind = (typeof CONNECTION_KINDS)[number];

const text = (max: number) => z.string().trim().min(1, "must not be empty").max(max, `at most ${max} characters`);

const capabilitySchema = z.strictObject({
  name: text(200),
  description: z.string().trim().max(1000, "at most 1000 characters").optional(),
});

const connectionSchema = z.strictObject({
  system: text(200),
  kind: z.enum(CONNECTION_KINDS, { error: `must be one of ${CONNECTION_KINDS.join(", ")}` }).default(DEFAULT_KIND),
});

const systemSchema = z.strictObject({
  name: text(200),
  description: z.string().trim().max(4000, "at most 4000 characters").optional(),
  capabilities: z.array(capabilitySchema).max(100, "at most 100 entries").optional(),
  auth_type: z.enum(AUTH_TYPES, { error: `must be one of ${AUTH_TYPES.join(", ")}` }).optional(),
  owner_org: text(200).optional(),
  source: text(500).optional(),
  versions: z.array(text(100)).max(20, "at most 20 entries").optional(),
  connections: z.array(connectionSchema).max(50, "at most 50 entries").optional(),
});

export type SystemMetadata = z.infer<typeof systemSchema>;

/** A problem the user can fix; `message` is printed as is. */
export class SystemMetadataError extends Error {}

export function parseSystem(raw: unknown): SystemMetadata {
  // First, so that no later message can repeat a secret.
  const secret = findSecret(raw);
  if (secret !== null) {
    throw new SystemMetadataError(
      `${secret} looks like it contains a secret. Remove it: metadata must never hold keys, tokens or passwords.`,
    );
  }
  const parsed = systemSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const lines = parsed.error.issues.map((i) => {
    const at = i.path.map((p) => (typeof p === "number" ? `[${p}]` : `.${String(p)}`)).join("").replace(/^\./, "");
    return `${at || "file"}: ${i.message}`;
  });
  throw new SystemMetadataError(lines.join("\n"));
}

/** "name: description" → a capability. */
export function parseCapability(raw: string): { name: string; description?: string } {
  const i = raw.indexOf(":");
  if (i < 0) return { name: raw.trim() };
  const description = raw.slice(i + 1).trim();
  return { name: raw.slice(0, i).trim(), ...(description ? { description } : {}) };
}

/** "System" or "System:kind" → a connection. A name with a colon in it goes in the file. */
export function parseConnection(raw: string): { system: string; kind: ConnectionKind } {
  const i = raw.lastIndexOf(":");
  if (i < 0) return { system: raw.trim(), kind: DEFAULT_KIND };
  const kind = CONNECTION_KINDS.find((k) => k === raw.slice(i + 1).trim());
  if (!kind) {
    throw new SystemMetadataError(
      `--connection takes "System" or "System:kind", with kind one of ${CONNECTION_KINDS.join(", ")}.`,
    );
  }
  return { system: raw.slice(0, i).trim(), kind };
}

export function systemFilePath(workingDir: string, file?: string): string {
  return path.resolve(workingDir, file ?? SYSTEM_FILE);
}

export function readSystemFile(filePath: string): SystemMetadata {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf-8");
  } catch {
    throw new SystemMetadataError(
      `${path.basename(filePath)} not found. Create it with \`synapse system create\`, or pass --file.`,
    );
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    // The parser's own message quotes the text around the error.
    throw new SystemMetadataError(`${path.basename(filePath)} is not valid JSON.`);
  }
  return parseSystem(data);
}

export function writeSystemFile(filePath: string, system: SystemMetadata): void {
  fs.writeFileSync(filePath, `${JSON.stringify(system, null, 2)}\n`, "utf-8");
}

/** The description declared for this server, if the project has metadata for it. Never throws. */
export function declaredDescription(workingDir: string, serverName: string): string | undefined {
  try {
    const system = readSystemFile(systemFilePath(workingDir));
    return system.name === serverName ? system.description || undefined : undefined;
  } catch {
    return undefined;
  }
}
