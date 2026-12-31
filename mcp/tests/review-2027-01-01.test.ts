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
import { deleteReport } from "../src/tools/reports.js";
import { addCustomerNote } from "../src/tools/writes.js";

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

  it("still repeats a write that was rate limited, and a read that failed", async () => {
    const limited = vi.fn().mockResolvedValueOnce(json(429, {})).mockResolvedValueOnce(json(201, { id: 1 }));
    await new SpiffyClient(config, limited, nosleep).post("/v2/x", {});
    expect(limited).toHaveBeenCalledTimes(2);
    const read = vi.fn().mockResolvedValueOnce(json(503, {})).mockResolvedValueOnce(json(200, {}));
    await new SpiffyClient(config, read, nosleep).postRead("/v2/analytics/query", {});
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("a write with no clear answer says that it may have gone through", () => {
  const unclear = {
    "a lost connection": async () => { throw new TypeError("fetch failed"); },
    "an answer that is not JSON": async () => new Response("<html>", { status: 200 }),
  };
  it.each(Object.entries(unclear))("%s", async (_, answer) => {
    const client = new SpiffyClient(config, vi.fn().mockImplementation(answer), nosleep);
    await expect(client.post("/v2/x", {})).rejects.toThrow(/may still have made this change/);
    const read = (await client.get("/v2/x").catch((e) => e)) as Error;
    expect(read.message).not.toMatch(/may still have made/);
  });

  it("does not follow a redirect, which would turn the write into a read", async () => {
    const f = vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { location: "/login" } }));
    await expect(new SpiffyClient(config, f, nosleep).post("/v2/x", {})).rejects.toMatchObject({ status: 302 });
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

describe("config", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it.each([["1", true], ["true", true], ["yes", true], ["0", false], ["false", false], ["", false], ["${SPIFFY_DRY_RUN}", false]])(
    "SPIFFY_DRY_RUN=%s gives dryRun %s",
    async (value, expected) => {
      process.env.SPIFFY_API_KEY = "k";
      process.env.SPIFFY_DRY_RUN = value;
      expect((await loadConfig()).dryRun).toBe(expected);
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

it("says that count covers every status when checkout_list is filtered", async () => {
  const f = vi.fn().mockResolvedValue(json(200, { count: 90, page: 1, checkouts: [
    { id: 1, status: "active", name: "A", url_slug: "a" },
    { id: 2, status: "deleted", name: "B", url_slug: "b" },
  ] }));
  const result = await listCheckouts(new SpiffyClient(config, f), { status: "active" });
  expect(result).toMatchObject({ count: 90, note: expect.stringMatching(/every status.*2 checkouts before the filter/) });
});
