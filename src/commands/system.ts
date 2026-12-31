// src/commands/system.ts
//
// `synapse system`: describe one of your systems and send that description to
// Synapse, where it is analysed and linked to your other systems.
//
//   synapse system create    write synapse.system.json (prompts, or flags)
//   synapse system edit      change it
//   synapse system show      print it, and which connections have a match
//   synapse system push      send it (create or update; safe to repeat)
//
// The CLI only creates and sends the file. It reads no code for this and does
// no analysis. A system described this way has no tools: agents know about it
// and cannot call it until `synapse build` adds tools.

import fs from "node:fs";
import path from "node:path";
import { readServerBinding, writeServerBinding } from "../backend/server-sync.js";
import { createSystem, getSystem, updateSystem, UiBackendError, type UiSystem } from "../backend/ui-client.js";
import { resolveApiKey } from "../config/manager.js";
import {
  AUTH_TYPES,
  parseCapability,
  parseConnection,
  parseSystem,
  readSystemFile,
  systemFilePath,
  SystemMetadataError,
  writeSystemFile,
  type SystemMetadata,
} from "../system/metadata.js";
import { roundedBox } from "../ui/box.js";
import { kvGrid, type KvRow } from "../ui/kv-grid.js";
import { nextSteps } from "../ui/next-steps.js";
import { askConfirm, askSelect, askText, canPrompt } from "../ui/prompt.js";
import { sectionHeader, stepInfo, stepOk, stepWarn, t } from "../ui/theme.js";

export interface SystemFlags {
  name?: string;
  description?: string;
  auth?: string;
  source?: string;
  ownerOrg?: string;
  /** Repeatable. On edit, giving one replaces the whole list; "" empties it. */
  systemVersion?: string[];
  capability?: string[];
  connection?: string[];
  file?: string;
}

export interface SystemPushOptions {
  file?: string;
  systemId?: string;
}

function fail(title: string, message: string): void {
  roundedBox(title, "✖", t.err, message.split("\n"));
  process.exitCode = 1;
}

/** Runs a handler; a problem the user can fix is printed, anything else is a bug and propagates. */
async function guarded(title: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    if (err instanceof SystemMetadataError) fail(title, err.message);
    else throw err;
  }
}

function hasFlags(f: SystemFlags): boolean {
  return (
    [f.name, f.description, f.auth, f.source, f.ownerOrg].some((v) => v !== undefined) ||
    [f.systemVersion, f.capability, f.connection].some((v) => (v?.length ?? 0) > 0)
  );
}

function list<T>(raw: string[] | undefined, parse: (s: string) => T): T[] | undefined {
  return raw && raw.length > 0 ? raw.filter((s) => s.trim()).map(parse) : undefined;
}

/** `base` with the given flags applied. An empty value removes an optional field. */
function applyFlags(base: Record<string, unknown>, f: SystemFlags): Record<string, unknown> {
  const given: Record<string, unknown> = {
    name: f.name,
    description: f.description,
    capabilities: list(f.capability, parseCapability),
    auth_type: f.auth,
    owner_org: f.ownerOrg,
    source: f.source,
    versions: list(f.systemVersion, (v) => v.trim()),
    connections: list(f.connection, parseConnection),
  };
  const out = { ...base };
  for (const [key, value] of Object.entries(given)) {
    if (value === undefined) continue;
    const empty = Array.isArray(value) ? value.length === 0 : value === "";
    if (empty && key !== "name") delete out[key];
    else out[key] = value;
  }
  return out;
}

/** Prompt validation: the same rules as the file, applied to one field. */
function check(field: string, wrap: (v: string) => unknown = (v) => v) {
  return (value: string): true | string => {
    if (!value.trim() && field !== "name") return true;
    try {
      parseSystem({ name: "x", [field]: wrap(value) });
      return true;
    } catch (err) {
      return err instanceof SystemMetadataError ? err.message : "invalid value";
    }
  };
}

async function askList(field: "capability" | "connection", message: string): Promise<string[]> {
  const out: string[] = [];
  const validate =
    field === "capability"
      ? check("capabilities", (v) => [parseCapability(v)])
      : check("connections", (v) => [parseConnection(v)]);
  for (;;) {
    const value = await askText({ message, validate });
    if (!value.trim()) return out;
    out.push(value);
  }
}

async function promptAll(current: Partial<SystemMetadata>, suggestedName: string): Promise<SystemFlags> {
  const flags: SystemFlags = {
    name: await askText({ message: "System name", defaultValue: current.name ?? suggestedName, validate: check("name") }),
    description: await askText({
      message: "What does it do?",
      defaultValue: current.description ?? "",
      validate: check("description"),
    }),
    auth: await askSelect<string>({
      message: "How do callers authenticate? (the type only, never a key)",
      choices: AUTH_TYPES.map((a) => ({ name: a, value: a })),
      defaultValue: current.auth_type ?? "none",
    }),
    source: await askText({
      message: "Where does it live? (repository or docs link, optional)",
      defaultValue: current.source ?? "",
      validate: check("source"),
    }),
  };
  const keep = async (what: string, n: number): Promise<boolean> =>
    n > 0 && (await askConfirm({ message: `Keep the ${n} ${what}?`, defaultValue: true }));
  if (!(await keep("capabilities", current.capabilities?.length ?? 0))) {
    const caps = await askList("capability", 'Capability, as "name: description" (Enter to finish)');
    flags.capability = caps.length > 0 ? caps : [""];
  }
  if (!(await keep("connections", current.connections?.length ?? 0))) {
    const conns = await askList("connection", 'Connected system, as "name" or "name:kind" (Enter to finish)');
    flags.connection = conns.length > 0 ? conns : [""];
  }
  return flags;
}

function printSystem(s: SystemMetadata): void {
  const rows: KvRow[] = [{ key: "Name", value: s.name }];
  const add = (key: string, value: string | undefined): void => {
    if (value) rows.push({ key, value });
  };
  add("Description", s.description);
  add("Auth", s.auth_type);
  add("Owner org", s.owner_org);
  add("Source", s.source);
  add("Versions", s.versions?.join(", "));
  add("Capabilities", s.capabilities?.map((c) => c.name).join(", "));
  add("Connections", s.connections?.map((c) => `${c.system} (${c.kind})`).join(", "));
  kvGrid(rows);
}

/**
 * Which declared connections have a system to link to, as the backend sees it
 * now. It only matches systems you can see, and may leave out connections
 * someone else declared.
 */
function printConnections(system: UiSystem): void {
  for (const c of system.connections) {
    if (c.matched) stepOk(`${c.system} (${c.kind})`, "found, will be linked");
    else stepInfo(`${c.system} (${c.kind})`, "no single system you can see has this name or id; linked once there is one");
  }
}

// -----------------------------------------------------------------------------
// create / edit / show
// -----------------------------------------------------------------------------

export async function runSystemCreate(flags: SystemFlags): Promise<void> {
  await guarded("System Not Created", async () => {
    const cwd = process.cwd();
    const file = systemFilePath(cwd, flags.file);
    if (fs.existsSync(file)) {
      throw new SystemMetadataError(`${path.basename(file)} already exists. Change it with \`synapse system edit\`.`);
    }
    let given = flags;
    if (!flags.name) {
      if (!canPrompt()) throw new SystemMetadataError("No terminal to ask in. Pass --name <name>.");
      given = { ...(await promptAll({}, path.basename(cwd))), ...definedOnly(flags) };
    }
    const system = parseSystem(applyFlags({}, given));
    writeSystemFile(file, system);
    sectionHeader("System metadata");
    printSystem(system);
    stepOk(`Wrote ${path.basename(file)}`, "nothing was sent yet");
    console.log();
    for (const line of nextSteps([{ text: "Send it to Synapse:", cmd: "synapse system push" }])) console.log(`  ${line}`);
  });
}

function definedOnly(flags: SystemFlags): SystemFlags {
  return Object.fromEntries(
    Object.entries(flags).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0)),
  );
}

export async function runSystemEdit(flags: SystemFlags): Promise<void> {
  await guarded("System Not Changed", async () => {
    const cwd = process.cwd();
    const file = systemFilePath(cwd, flags.file);
    const before = readSystemFile(file);
    let given = flags;
    if (!hasFlags(flags)) {
      if (!canPrompt()) {
        throw new SystemMetadataError("No terminal to ask in. Pass what to change, e.g. --description <text>.");
      }
      given = await promptAll(before, before.name);
    }
    const after = parseSystem(applyFlags(before, given));
    writeSystemFile(file, after);
    if (after.name !== before.name) {
      // Renamed, still the same system: the next push must update it.
      const bound = readServerBinding(cwd, before.name);
      if (bound && !readServerBinding(cwd, after.name)) writeServerBinding(cwd, after.name, bound.id);
    }
    sectionHeader("System metadata");
    printSystem(after);
    stepOk(`Updated ${path.basename(file)}`, "send it with `synapse system push`");
  });
}

export async function runSystemShow(opts: { file?: string }): Promise<void> {
  await guarded("System Metadata", async () => {
    const cwd = process.cwd();
    const system = readSystemFile(systemFilePath(cwd, opts.file));
    sectionHeader("System metadata");
    printSystem(system);
    const bound = readServerBinding(cwd, system.name);
    if (!bound) {
      stepInfo("Not sent from this project yet", "`synapse system push`");
      return;
    }
    stepInfo("System id", bound.id);
    if (!resolveApiKey(cwd)) return;
    try {
      printConnections((await getSystem({ systemId: bound.id, workingDir: cwd })).system);
    } catch {
      stepWarn("Could not read its status from Synapse"); // the file is what was asked for
    }
  });
}

// -----------------------------------------------------------------------------
// push
// -----------------------------------------------------------------------------

function explain(err: unknown): string {
  if (!(err instanceof UiBackendError)) return "Could not reach Synapse. Check your connection and try again.";
  switch (err.status) {
    case 401:
      return "Synapse did not accept the API key. Save a valid one with `synapse config set-key`, or set SYNAPSE_API_KEY.";
    case 404:
      return err.detail === "Not Found"
        ? "This Synapse backend does not support system metadata yet. Try again later."
        : "No such system for this API key's organisation. Check --system-id, or leave it out to create the system.";
    case 409:
      return `${err.detail}\nTo update that system, run \`synapse system push --system-id <id>\`.`;
    case 429:
      return `You have reached your limit of MCP servers and systems. ${err.detail}`;
    case 503:
      return "System metadata is not available on this Synapse backend yet. Try again later.";
    default:
      return err.status >= 500 ? "Synapse had an error. Try again later." : err.detail;
  }
}

export async function runSystemPush(opts: SystemPushOptions): Promise<void> {
  await guarded("System Not Sent", async () => {
    const cwd = process.cwd();
    const system = readSystemFile(systemFilePath(cwd, opts.file));
    if (!resolveApiKey(cwd)) {
      throw new SystemMetadataError("No Synapse API key. Run `synapse init`, or set SYNAPSE_API_KEY.");
    }
    const known = opts.systemId ?? readServerBinding(cwd, system.name)?.id;
    let sent: UiSystem | undefined;
    let action = "updated";
    try {
      if (known) {
        try {
          sent = (await updateSystem({ systemId: known, system, workingDir: cwd })).system;
        } catch (err) {
          const gone = err instanceof UiBackendError && err.status === 404 && err.detail !== "Not Found";
          if (!gone || opts.systemId) throw err;
          stepWarn("The system this project was linked to no longer exists", "creating it again");
        }
      }
      if (!sent) {
        sent = (await createSystem({ system, workingDir: cwd })).system;
        action = "created";
      }
    } catch (err) {
      throw new SystemMetadataError(explain(err));
    }
    writeServerBinding(cwd, system.name, sent.id);
    stepOk(`${sent.name} ${action}`, sent.id);
    stepInfo("Saved in", sent.org_id ? "your organisation" : "your personal space");
    printConnections(sent);
    stepInfo(
      sent.callable ? "Its tools are unchanged" : "It has no tools, so agents know about it but cannot call it",
    );
    stepInfo("Synapse analyses it in the background", "links to related systems appear in the console");
  });
}
