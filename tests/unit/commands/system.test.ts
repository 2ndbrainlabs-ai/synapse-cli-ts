// `synapse system create|edit|show|push`, against an in-memory /systems backend
// behind a fake `fetch`. HOME and cwd are redirected; prompts are mocked.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-system-home-"));

vi.mock("../../../src/config/paths.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/config/paths.js")>();
  return {
    ...actual,
    GLOBAL_SYNAPSE_DIR: path.join(TMP_HOME, ".synapse"),
    GLOBAL_CONFIG_PATH: path.join(TMP_HOME, ".synapse", "config.json"),
  };
});

const prompt = vi.hoisted(() => ({
  canPrompt: vi.fn(() => false),
  askText: vi.fn(),
  askSelect: vi.fn(),
  askConfirm: vi.fn(),
}));
vi.mock("../../../src/ui/prompt.js", () => prompt);

const { runSystemCreate, runSystemEdit, runSystemPush, runSystemShow } = await import(
  "../../../src/commands/system.js"
);
const { readServerBinding, writeServerBinding } = await import("../../../src/backend/server-sync.js");
const { declaredDescription } = await import("../../../src/system/metadata.js");

const API = "https://api.example.test";
const FAKE_KEY = "syn_test_fake";
const SECRET = ["sk", "-ant-api03-", "abcdef123456"].join("");

interface Stored {
  id: string;
  name: string;
  body: Record<string, unknown>;
}

class FakeBackend {
  systems = new Map<string, Stored>();
  calls: string[] = [];
  auth: string[] = [];
  /** Answer every call with this instead. */
  broken: { status: number; detail: string } | "offline" | null = null;

  fetch = async (url: string | URL, init: RequestInit = {}): Promise<Response> => {
    const u = new URL(String(url));
    const method = init.method ?? "GET";
    this.calls.push(`${method} ${u.pathname}`);
    this.auth.push((init.headers as Record<string, string>).Authorization);
    if (this.broken === "offline") throw new TypeError("fetch failed");
    const json = (status: number, data: unknown): Response => new Response(JSON.stringify(data), { status });
    if (this.broken) return json(this.broken.status, { detail: this.broken.detail });
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const id = u.pathname.match(/^\/systems\/([^/]+)$/)?.[1];
    if (method === "POST" && u.pathname === "/systems") {
      const clash = [...this.systems.values()].find((s) => s.name === body.name);
      if (clash) return json(409, { detail: `a system with this name already exists (id ${clash.id})` });
      const s = { id: `sys-${this.systems.size + 1}`, name: String(body.name), body };
      this.systems.set(s.id, s);
      return json(201, { system: this.view(s) });
    }
    const s = id ? this.systems.get(id) : undefined;
    if (!s) return json(404, { detail: "Server not found or access denied" });
    if (method === "PUT") Object.assign(s, { name: body.name, body });
    return json(200, { system: this.view(s) });
  };

  private view(s: Stored): unknown {
    const conns = (s.body.connections ?? []) as Array<{ system: string; kind: string }>;
    return {
      id: s.id,
      org_id: "org-1",
      name: s.name,
      callable: false,
      connections: conns.map((c) => {
        const hit = [...this.systems.values()].find((o) => o.name === c.system);
        return { ...c, matched: Boolean(hit), system_id: hit?.id ?? null };
      }),
    };
  }
}

let cwd: string;
let out: string[];
let backend: FakeBackend;

const file = (): string => path.join(cwd, "synapse.system.json");
const saved = (): Record<string, unknown> => JSON.parse(fs.readFileSync(file(), "utf-8"));
const printed = (): string => out.join("\n");

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-system-"));
  fs.mkdirSync(path.join(cwd, ".synapse"));
  fs.writeFileSync(path.join(cwd, ".synapse", "config.json"), JSON.stringify({ initialized: true }));
  backend = new FakeBackend();
  out = [];
  process.exitCode = undefined;
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.stubGlobal("fetch", backend.fetch);
  vi.stubEnv("SYNAPSE_API_URL", API);
  vi.stubEnv("SYNAPSE_API_KEY", FAKE_KEY);
  prompt.canPrompt.mockReturnValue(false);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
  fs.rmSync(cwd, { recursive: true, force: true });
});

const BILLING = {
  name: "Billing",
  description: "Invoices",
  auth: "oauth2",
  capability: ["create invoice: bills a customer", "list invoices"],
  connection: ["Ledger:feeds", "CRM"],
  systemVersion: ["2.4.0"],
};

describe("create", () => {
  it("writes the file from flags and sends nothing", async () => {
    await runSystemCreate(BILLING);
    expect(process.exitCode).toBeUndefined();
    expect(saved()).toEqual({
      name: "Billing",
      description: "Invoices",
      auth_type: "oauth2",
      capabilities: [{ name: "create invoice", description: "bills a customer" }, { name: "list invoices" }],
      connections: [
        { system: "Ledger", kind: "feeds" },
        { system: "CRM", kind: "depends_on" },
      ],
      versions: ["2.4.0"],
    });
    expect(backend.calls).toEqual([]);
  });

  it("without a terminal and without --name says which flag to pass", async () => {
    await runSystemCreate({});
    expect(process.exitCode).toBe(1);
    expect(printed()).toContain("--name");
    expect(fs.existsSync(file())).toBe(false);
  });

  it("asks when there is a terminal; flags win over answers", async () => {
    prompt.canPrompt.mockReturnValue(true);
    prompt.askText
      .mockResolvedValueOnce("Asked name")
      .mockResolvedValueOnce("Asked description")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("list things")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("Ledger:feeds")
      .mockResolvedValueOnce("");
    prompt.askSelect.mockResolvedValueOnce("bearer");
    await runSystemCreate({ description: "From a flag", capability: [], connection: [], systemVersion: [] });
    expect(saved()).toEqual({
      name: "Asked name",
      description: "From a flag",
      auth_type: "bearer",
      capabilities: [{ name: "list things" }],
      connections: [{ system: "Ledger", kind: "feeds" }],
    });
  });

  it("does not overwrite an existing file", async () => {
    await runSystemCreate({ name: "One" });
    await runSystemCreate({ name: "Two" });
    expect(process.exitCode).toBe(1);
    expect(saved().name).toBe("One");
  });

  it.each([
    [{ name: "x", auth: "magic" }, "auth_type"],
    [{ name: "x", connection: ["CRM:owns"] }, "--connection"],
    [{ name: "x".repeat(201) }, "name"],
    [{ name: "x", connection: Array.from({ length: 51 }, (_, i) => `s${i}`) }, "connections"],
  ])("refuses bad input %#", async (flags, field) => {
    await runSystemCreate(flags);
    expect(process.exitCode).toBe(1);
    expect(printed()).toContain(field);
    expect(fs.existsSync(file())).toBe(false);
  });

  it.each([
    { name: SECRET },
    { name: "x", description: `use ${SECRET}` },
    { name: "x", auth: SECRET },
    { name: "x", capability: [`call it: with ${SECRET}`] },
    { name: "x", connection: [SECRET] },
    { name: "x", source: "https://bob:hunter22@example.com/repo" },
    { name: "x", systemVersion: [SECRET] },
  ])("refuses a secret, never repeating it %#", async (flags) => {
    await runSystemCreate(flags);
    expect(process.exitCode).toBe(1);
    expect(printed()).toContain("secret");
    expect(printed()).not.toContain(SECRET);
    expect(printed()).not.toContain("hunter22");
    expect(fs.existsSync(file())).toBe(false);
  });
});

describe("edit", () => {
  it("changes what is given, keeps the rest, and empties with an empty value", async () => {
    await runSystemCreate(BILLING);
    await runSystemEdit({ description: "", connection: ["HR:syncs_with"], systemVersion: [""] });
    const s = saved();
    expect(s.connections).toEqual([{ system: "HR", kind: "syncs_with" }]);
    expect(s).not.toHaveProperty("description");
    expect(s).not.toHaveProperty("versions");
    expect(s.capabilities).toHaveLength(2);
  });

  it("without a terminal needs a flag, and needs the file", async () => {
    await runSystemEdit({ name: "x" });
    expect(printed()).toContain("not found");
    await runSystemCreate({ name: "Billing" });
    process.exitCode = undefined;
    await runSystemEdit({});
    expect(process.exitCode).toBe(1);
  });

  it("a renamed system is still updated, not created again", async () => {
    await runSystemCreate({ name: "Billing" });
    await runSystemPush({});
    await runSystemEdit({ name: "Invoicing" });
    await runSystemPush({});
    expect(backend.calls).toEqual(["POST /systems", "PUT /systems/sys-1"]);
    expect([...backend.systems.values()].map((s) => s.name)).toEqual(["Invoicing"]);
  });
});

describe("push", () => {
  it("creates, then updates the same system, with the API key", async () => {
    await runSystemCreate(BILLING);
    await runSystemPush({});
    await runSystemPush({});
    expect(process.exitCode).toBeUndefined();
    expect(backend.calls).toEqual(["POST /systems", "PUT /systems/sys-1"]);
    expect(backend.auth[0]).toBe(`Bearer ${FAKE_KEY}`);
    expect(backend.systems.get("sys-1")?.body).toEqual(saved());
    expect(printed()).toContain("cannot call it");
    expect(printed()).not.toContain(FAKE_KEY);
  });

  it("uses the server `synapse build` made for this project", async () => {
    backend.systems.set("srv-9", { id: "srv-9", name: "Billing", body: {} });
    writeServerBinding(cwd, "Billing", "srv-9");
    await runSystemCreate({ name: "Billing" });
    await runSystemPush({});
    expect(backend.calls).toEqual(["PUT /systems/srv-9"]);
  });

  it("creates it again when the linked system is gone, but not for --system-id", async () => {
    await runSystemCreate({ name: "Billing" });
    writeServerBinding(cwd, "Billing", "gone");
    await runSystemPush({});
    expect(backend.calls).toEqual(["PUT /systems/gone", "POST /systems"]);
    expect(readServerBinding(cwd, "Billing")?.id).toBe("sys-1");
    await runSystemPush({ systemId: "other" });
    expect(process.exitCode).toBe(1);
    expect(backend.systems.size).toBe(1);
  });

  it("in CI a taken name points to --system-id", async () => {
    backend.systems.set("sys-7", { id: "sys-7", name: "Billing", body: {} });
    await runSystemCreate({ name: "Billing" });
    await runSystemPush({});
    expect(process.exitCode).toBe(1);
    expect(printed()).toContain("sys-7");
    expect(printed()).toContain("--system-id");
    process.exitCode = undefined;
    await runSystemPush({ systemId: "sys-7" });
    expect(process.exitCode).toBeUndefined();
  });

  it.each([
    [{ status: 404, detail: "Not Found" }, "does not support system metadata"],
    [{ status: 503, detail: "x" }, "not available"],
    [{ status: 401, detail: "x" }, "API key"],
    [{ status: 403, detail: "owner_org is not the organisation" }, "owner_org"],
    [{ status: 429, detail: "Contact us" }, "limit"],
    [{ status: 500, detail: "stack" }, "had an error"],
    ["offline" as const, "Could not reach"],
  ])("explains a failure %#", async (broken, message) => {
    await runSystemCreate({ name: "Billing" });
    backend.broken = broken;
    await runSystemPush({});
    expect(process.exitCode).toBe(1);
    expect(printed()).toContain(message);
    expect(readServerBinding(cwd, "Billing")).toBeUndefined();
  });

  it("an old backend is not mistaken for a deleted system", async () => {
    await runSystemCreate({ name: "Billing" });
    writeServerBinding(cwd, "Billing", "srv-1");
    backend.broken = { status: 404, detail: "Not Found" };
    await runSystemPush({});
    expect(backend.calls).toEqual(["PUT /systems/srv-1"]);
    expect(readServerBinding(cwd, "Billing")?.id).toBe("srv-1");
  });

  it("sends nothing without a key, or when a hand-edited file holds a secret or is invalid", async () => {
    await runSystemCreate({ name: "Billing" });
    vi.stubEnv("SYNAPSE_API_KEY", "");
    await runSystemPush({});
    expect(printed()).toContain("No Synapse API key");
    vi.stubEnv("SYNAPSE_API_KEY", FAKE_KEY);
    for (const text of [
      JSON.stringify({ name: "Billing", source: SECRET }),
      JSON.stringify({ name: "Billing", tools: [] }),
      `{"name": "${SECRET}"`,
    ]) {
      process.exitCode = undefined;
      fs.writeFileSync(file(), text);
      await runSystemPush({});
      expect(process.exitCode).toBe(1);
    }
    expect(backend.calls).toEqual([]);
    expect(printed()).not.toContain(SECRET);
  });
});

describe("show", () => {
  it("shows which connections have a match", async () => {
    backend.systems.set("sys-7", { id: "sys-7", name: "CRM", body: {} });
    await runSystemCreate(BILLING);
    await runSystemShow({});
    expect(printed()).toContain("Not sent");
    await runSystemPush({});
    out.length = 0;
    await runSystemShow({});
    expect(printed()).toMatch(/CRM \(depends_on\).*found/);
    expect(printed()).toMatch(/Ledger \(feeds\).*no single system/);
    backend.broken = "offline";
    await runSystemShow({});
    expect(process.exitCode).toBeUndefined();
  });
});

it("a build keeps the declared description of the server with the same name", async () => {
  expect(declaredDescription(cwd, "Billing")).toBeUndefined();
  await runSystemCreate(BILLING);
  expect(declaredDescription(cwd, "Billing")).toBe("Invoices");
  expect(declaredDescription(cwd, "Other")).toBeUndefined();
});
