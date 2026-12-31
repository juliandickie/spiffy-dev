// Faults found in the 1 January 2027 review. Each test failed before its fix.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const fsMock = vi.hoisted(() => ({
  appendFileSync: vi.fn(),
  mkdirSync: vi.fn(),
  readFileSync: vi.fn(),
}));
vi.mock("node:fs", async () => ({
  ...(await vi.importActual<typeof import("node:fs")>("node:fs")),
  ...fsMock,
}));

import { SpiffyClient } from "../src/client.js";
import { loadConfig } from "../src/config.js";
import { formatAuditLine } from "../src/audit.js";
import { listCheckouts } from "../src/tools/checkouts.js";
import * as logins from "../src/tools/logins.js";
import * as promos from "../src/tools/promos.js";
import * as reports from "../src/tools/reports.js";
import * as writes from "../src/tools/writes.js";
import { refuseUnknownArguments } from "../src/tools/util.js";
import { registerAnalyticsTools } from "../src/tools/analytics.js";
import { registerPaymentTools } from "../src/tools/payments.js";
import { registerOrderTools } from "../src/tools/orders.js";
import { registerSubscriptionTools } from "../src/tools/subscriptions.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const { addCustomerNote } = writes;
const { deleteReport } = reports;

const config = { apiKey: "k", baseUrl: "https://api.spiffy.co", dryRun: false };
const nosleep = () => Promise.resolve();
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const note = {
  customer_id: 1,
  notes: "hello",
  confirmed_by_user: true as const,
  confirmation_summary: "Add a note",
};

beforeEach(() => {
  for (const f of Object.values(fsMock)) f.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a write that may have gone through is not sent again", () => {
  it.each(["post", "put", "patch", "delete"] as const)("%s stops at the first 5xx", async (method) => {
    const f = vi.fn().mockImplementation(async () => json(502, {}));
    const client = new SpiffyClient(config, f, nosleep);
    await expect(client[method]("/v2/x", {})).rejects.toThrow(/may still have made this change/);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("does not wait out a rate limit, because the user can cancel in the meantime", async () => {
    const limited = vi.fn().mockImplementation(async () => json(429, { error: { code: "rate_limit_exceeded", message: "Too many requests" } }));
    await expect(new SpiffyClient(config, limited, nosleep).post("/v2/x", {})).rejects.toThrow(/Too many requests.*Nothing was changed/);
    expect(limited).toHaveBeenCalledTimes(1);
  });

  it("an empty answer to a read is an error, because it would look like no records", async () => {
    await expect(new SpiffyClient(config, vi.fn().mockImplementation(async () => new Response("", { status: 200 }))).get("/v2/x")).rejects.toThrow();
  });

  it("still repeats a read, but not once the monthly quota is used up", async () => {
    const waits: number[] = [];
    const later = { "X-RateLimit-Reset": String(Math.floor(Date.now() / 1000) + 40) };
    const read = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 500, headers: later })).mockResolvedValueOnce(json(200, {}));
    await new SpiffyClient(config, read, async (ms) => void waits.push(ms)).postRead("/v2/analytics/query", {});
    expect(waits).toEqual([500]); // that header says how long to wait only on a 429
    expect(read.mock.calls[0]![1]).toMatchObject({ redirect: "follow" });
    const used = vi.fn().mockImplementation(async () => json(429, { error: { code: "monthly_limit_exceeded", message: "Monthly API request limit exceeded" } }));
    await expect(new SpiffyClient(config, used, nosleep).get("/v2/x")).rejects.toThrow(/Monthly/);
    expect(used).toHaveBeenCalledTimes(1);
    const refused = (await new SpiffyClient(config, used, nosleep).post("/v2/x", {}).catch((e) => e)) as Error;
    expect(refused.message).not.toMatch(/minute/);
  });

  it("never waits longer than a minute for a rate limit", async () => {
    const waits: number[] = [];
    const headers = { "X-RateLimit-Reset": String(Math.floor(Date.now() / 1000) + 3600) };
    const f = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 429, headers })).mockResolvedValueOnce(json(200, {}));
    await new SpiffyClient(config, f, async (ms) => void waits.push(ms)).get("/v2/x");
    expect(waits).toEqual([500]);
  });
});

describe("a write with no clear answer says that it may have gone through", () => {
  const unclear = {
    "a lost connection": async () => { throw new TypeError("fetch failed"); },
    "an answer that is not JSON": async () => new Response("<html>", { status: 200 }),
    "a server error that is cut off": async () => {
      const response = new Response("{", { status: 500 });
      response.text = async () => { throw new TypeError("terminated"); };
      return response;
    },
  };
  it.each(Object.entries(unclear))("%s", async (_, answer) => {
    const client = new SpiffyClient(config, vi.fn().mockImplementation(answer), nosleep);
    await expect(client.post("/v2/x", {})).rejects.toThrow(/may still have made this change/);
    const read = (await client.get("/v2/x").catch((e) => e)) as Error;
    expect(read.message).not.toMatch(/may still have made/);
  });

  it("does not follow a redirect, which would turn the write into a read", async () => {
    const f = vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { location: "/login" } }));
    await expect(new SpiffyClient(config, f, nosleep).post("/v2/x", {})).rejects.toMatchObject({
      status: 302,
      message: expect.stringMatching(/may still have made this change/),
    });
    expect(f.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });
  });
});

describe("audit log", () => {
  it("does not turn a finished write into an error when the log cannot be written", async () => {
    fsMock.appendFileSync.mockImplementation(() => {
      throw new Error("ENOSPC: no space left on device");
    });
    const f = vi.fn().mockResolvedValue(json(201, { data: { id: 9 } }));
    const result = await addCustomerNote(new SpiffyClient(config, f), note);
    expect(result).toMatchObject({ data: { id: 9 }, audit_warning: expect.stringMatching(/ENOSPC/) });
  });

  it("does not turn a finished delete into an error either", async () => {
    fsMock.mkdirSync.mockImplementation(() => {
      throw new Error("EACCES");
    });
    const f = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const result = await deleteReport(new SpiffyClient(config, f), { ...note, report_id: 5 });
    expect(result).toMatchObject({ deleted: true, report_id: 5, audit_warning: expect.any(String) });
  });

  it("records nothing for a dry run, because nothing was written", async () => {
    await addCustomerNote(new SpiffyClient({ ...config, dryRun: true }, vi.fn()), note);
    expect(fsMock.appendFileSync).not.toHaveBeenCalled();
  });

  it("keeps one entry on one line whatever the fields hold", () => {
    const line = formatAuditLine({
      timestamp: new Date(0), operator: "o", operation: "x", summary: "a\rb", responseId: "a@b.co\nforged",
    });
    expect(line.slice(0, -1)).not.toMatch(/[\r\n]/);
  });
});

describe("every write", () => {
  const yes = { confirmed_by_user: true as const, confirmation_summary: "Approved" };
  type Write = (client: SpiffyClient) => Promise<unknown>;
  const all: Record<string, Write> = {
    addCustomerNote: (c) => writes.addCustomerNote(c, { ...yes, customer_id: 1, notes: "n" }),
    createPromo: (c) => writes.createPromo(c, { ...yes, code: "A" }),
    updatePromo: (c) => writes.updatePromo(c, { ...yes, id: 1, name: "n" }),
    issuePromoCode: (c) => promos.issuePromoCode(c, { ...yes, promo_id: 1, customer_id: 2 }),
    revokePromoCode: (c) => promos.revokePromoCode(c, { ...yes, promo_id: 1, code_id: 2 }),
    reissuePromoCode: (c) => promos.reissuePromoCode(c, { ...yes, promo_id: 1, code_id: 2 }),
    createReport: (c) => reports.createReport(c, { ...yes, type: "product_sales" }),
    updateReport: (c) => reports.updateReport(c, { ...yes, report_id: 1, name: "n" }),
    deleteReport: (c) => reports.deleteReport(c, { ...yes, report_id: 1 }),
    customerLink: (c) => logins.createCustomerMagicLink(c, { ...yes, customer_id: 1 }),
    customerLinkByEmail: (c) => logins.createCustomerMagicLinkByEmail(c, { ...yes, email: "a@b.co" }),
    affiliateLink: (c) => logins.createAffiliateMagicLink(c, { ...yes, affiliate_id: 1 }),
  };

  it.each(Object.entries(all))("%s sends and logs nothing in a dry run", async (_, write) => {
    const f = vi.fn();
    expect(await write(new SpiffyClient({ ...config, dryRun: true }, f))).toMatchObject({ dry_run: true });
    expect(f).not.toHaveBeenCalled();
    expect(fsMock.appendFileSync).not.toHaveBeenCalled();
  });

  it.each(Object.entries(all))("%s is logged once, and an empty answer or a full disk does not make it fail", async (_, write) => {
    const answers = [new Response(null, { status: 204 }), json(200, null), new Response("", { status: 201 }), json(200, { data: { id: 9 } })];
    const client = new SpiffyClient(config, vi.fn().mockImplementation(async () => answers.shift()));
    await write(client);
    await write(client);
    expect(fsMock.appendFileSync).toHaveBeenCalledTimes(2);
    expect(fsMock.appendFileSync.mock.calls[0]![2]).toMatchObject({ mode: 0o600 });
    fsMock.appendFileSync.mockImplementation(() => { throw new Error("ENOSPC"); });
    expect(await write(client)).toMatchObject({ audit_warning: expect.stringMatching(/ENOSPC/) });
  });
});

describe("tools", () => {
  const connect = async (register: (server: McpServer) => void) => {
    const server = new McpServer({ name: "t", version: "0" });
    refuseUnknownArguments(server);
    register(server);
    const client = new Client({ name: "c", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  };

  it("refuse an argument they do not know, so no promo is made without its discount", async () => {
    const f = vi.fn().mockImplementation(async () => json(201, { data: { id: 1 } }));
    const client = await connect((s) => writes.registerWriteTools(s, new SpiffyClient(config, f)));
    const yes = { confirmed_by_user: true, confirmation_summary: "Approved", code: "A1" };
    const wrong = await client.callTool({ name: "promo_create", arguments: { ...yes, percent: 20 } });
    expect(wrong.isError).toBe(true);
    expect(JSON.stringify(wrong.content)).toMatch(/percent/);
    expect(f).not.toHaveBeenCalled();
    const right = await client.callTool({ name: "promo_create", arguments: { ...yes, onetime_discount_type: "percent", onetime_discount_offset: 20 } });
    expect(right.isError).toBeFalsy();
  });

  it("promo_list searches and pages itself, 25 at a time", async () => {
    const data = Array.from({ length: 31 }, (_, i) => ({ id: i, code: i ? `SALE${i}` : "OTHER", name: null }));
    const f = vi.fn().mockImplementation(async () => json(200, { data }));
    const client = await connect((s) => promos.registerPromoTools(s, new SpiffyClient(config, f)));
    const answer = await client.callTool({ name: "promo_list", arguments: { search: "sale", page: 2 } });
    const { total, data: page } = JSON.parse((answer.content as Array<{ text: string }>)[0].text);
    expect([total, page.length, page[0].id]).toEqual([30, 5, 26]);
  });

  it("refuse an unknown field inside a value too", async () => {
    const f = vi.fn().mockImplementation(async () => json(200, {}));
    const api = new SpiffyClient(config, f);
    const client = await connect((s) => { reports.registerReportTools(s, api); registerAnalyticsTools(s, api); writes.registerWriteTools(s, api); });
    const yes = { confirmed_by_user: true, confirmation_summary: "Approved" };
    const day = { start: "2026-12-01", end: "2026-12-31" };
    for (const [name, args, wrong] of [
      ["report_create", { ...yes, type: "product_sales", filters: [{ name: "a", comparison: "in", ids: [1] }] }, "ids"],
      ["report_create", { ...yes, type: "product_sales", users: [{ user_email: "a@b.co" }] }, "user_email"],
      ["promo_create", { ...yes, code: "A1", scope_targets: [{ type: "product", id: 1, qty: 2 }] }, "qty"],
      ["analytics_query", { object: "account", metrics: ["revenue"], groupBy: "interval", period: { ...day, from: "x" } }, "from"],
      ["analytics_query", { object: "account", metrics: ["revenue"], groupBy: "interval", period: day, compare: { ...day, from: "x" } }, "from"],
    ] as const) {
      const refused = await client.callTool({ name, arguments: args });
      expect([refused.isError, JSON.stringify(refused.content)], name).toEqual([true, expect.stringContaining(wrong)]);
    }
    expect(f).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === "win32")("spiffy-doctor never prints a key, whatever is wrong with the file", async () => {
    const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = await vi.importActual<typeof import("node:fs")>("node:fs");
    const { execFileSync } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    const guide = readFileSync(new URL("../../plugin/commands/spiffy-doctor.md", import.meta.url), "utf8");
    const command = guide.match(/^ *(sed .*config\.toml)$/m)![1]!;
    const home = mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/doctor-`);
    mkdirSync(`${home}/.config/spiffy-plugin`, { recursive: true });
    const key = "0123456789abcdef".repeat(4);
    for (const text of [`api_key = "${key}"`, `api_key="${key}"`, `SPIFFY_API_KEY=${key}`, key, `api_key: "${key}"`, `{"api_key": "${key}"}`, `api_key "${key}"`, `api_key =\n"${key}"`, `# old ${key}`, `a = 1 # ${key}`]) {
      writeFileSync(`${home}/.config/spiffy-plugin/config.toml`, `${text}\n`);
      const shown = execFileSync("/bin/sh", ["-c", command], { env: { HOME: home, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
      expect(shown, text).not.toContain(key.slice(0, 9));
      expect(shown.trim(), text).not.toBe("");
    }
    rmSync(home, { recursive: true });
  });

  it("take every filter that a skill tells Claude to send", async () => {
    const { readFileSync, readdirSync } = await vi.importActual<typeof import("node:fs")>("node:fs");
    const api = new SpiffyClient(config, vi.fn());
    const client = await connect((s) => { registerPaymentTools(s, api); registerOrderTools(s, api); registerSubscriptionTools(s, api); });
    const known = new Map((await client.listTools()).tools.map((x) => [x.name, Object.keys(x.inputSchema.properties ?? {})]));
    const skills = new URL("../../plugin/skills/", import.meta.url);
    let checked = 0;
    for (const skill of readdirSync(skills)) {
      for (const line of readFileSync(new URL(`${skill}/SKILL.md`, skills), "utf8").split("\n")) {
        const tool = [...known.keys()].find((name) => line.includes(`\`${name}\``));
        if (!tool) continue;
        for (const [, field, both] of line.matchAll(/(filter\.[a-z_.]*[a-z])(\/lte)?/g)) {
          const names = both ? [field!, field!.replace(/gte$/, "lte")] : [field!];
          for (const name of names) expect(known.get(tool), `${skill}: ${tool}`).toContain(name);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(5);
  });
});

describe("config", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it.each([["1", true], ["true", true], ["yes", true], ["0", false], ["false", false], ["No", false], ["OFF", false], ["", false], ["${SPIFFY_DRY_RUN}", false]])(
    "SPIFFY_DRY_RUN=%s gives dryRun %s",
    async (value, expected) => {
      process.env.SPIFFY_API_KEY = "k";
      process.env.SPIFFY_DRY_RUN = value;
      expect((await loadConfig()).dryRun).toBe(expected);
    },
  );

  it("refuses a key that fetch would quote in an error, without quoting it", async () => {
    process.env.SPIFFY_API_KEY = "abc123SECRET\nsecond";
    const err = (await loadConfig().catch((e) => e)) as Error;
    expect(err.message).toMatch(/line break/);
    expect(err.message).not.toMatch(/SECRET/);
  });

  it.each([["http://api.spiffy.co", false], ["http://localhost.evil.com", false], ["api.spiffy.co", false], ["http://localhost:8787/", true], ["https://x.test/", true]])(
    "SPIFFY_BASE_URL=%s accepted: %s",
    async (url, accepted) => {
      process.env.SPIFFY_API_KEY = "k";
      process.env.SPIFFY_BASE_URL = url;
      if (accepted) expect((await loadConfig()).baseUrl).toBe(url.slice(0, -1));
      else await expect(loadConfig()).rejects.toThrow(/https/);
    },
  );

  it("does not print the key when config.toml cannot be parsed", async () => {
    delete process.env.SPIFFY_API_KEY;
    fsMock.readFileSync.mockReturnValue("api_key = abcdef0123456789SECRET\n");
    const err = (await loadConfig().catch((e) => e)) as Error;
    expect(err.message).toMatch(/not valid TOML/);
    expect(err.message).toMatch(/row 1/);
    expect(err.message).not.toMatch(/SECRET/);
  });
});

it("reports the HTTP status when an error body claims to be JSON and is not", async () => {
  const f = vi.fn().mockResolvedValue(
    new Response("<html>Bad request</html>", { status: 400, headers: { "content-type": "application/json" } }),
  );
  await expect(new SpiffyClient(config, f).get("/v2/x")).rejects.toMatchObject({ status: 400 });
});

it("shows the reason that a v1 endpoint gives", async () => {
  const f = vi.fn().mockResolvedValue(json(404, { error: "not_found", error_description: "Customer not found" }));
  await expect(new SpiffyClient(config, f).post("/v1/customers/1/login", {})).rejects.toMatchObject({ code: "not_found", message: "HTTP 404: Customer not found" });
});

it("says that count covers every status when checkout_list is filtered", async () => {
  const f = vi.fn().mockResolvedValue(json(200, { count: 90, page: 1, checkouts: [
    { id: 1, status: "active", name: "A", url_slug: "a" },
    { id: 2, status: "deleted", name: "B", url_slug: "b" },
  ] }));
  const result = await listCheckouts(new SpiffyClient(config, f), { status: "active" });
  expect(result).toMatchObject({ count: 90, note: expect.stringMatching(/every status.*2 checkouts before the filter/) });
});
