import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// The other tests register a few tools each. This one starts the file that
// people run, with every tool in it, against a stand-in for Spiffy.
describe("the built server", () => {
  const home = mkdtempSync(join(tmpdir(), "spiffy-"));
  const client = new Client({ name: "c", version: "0" });
  let spiffy: Server;

  beforeAll(async () => {
    spiffy = createServer((_, response) => {
      response.setHeader("content-type", "application/json");
      response.end('{"account_id":1,"account_name":"Stand-in"}');
    });
    await new Promise<void>((ready) => spiffy.listen(0, "localhost", ready));
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("../../plugin/mcp/dist/index.js", import.meta.url))],
      env: { HOME: home, USERPROFILE: home, SPIFFY_API_KEY: "f".repeat(64), SPIFFY_BASE_URL: `http://localhost:${(spiffy.address() as AddressInfo).port}` },
      stderr: "ignore",
    }));
  });

  afterAll(async () => {
    await client.close();
    spiffy.close();
    rmSync(home, { recursive: true, force: true });
  });

  it("starts, answers a tool with no arguments, and refuses an unknown argument in every tool", async () => {
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(40);
    const bare = tools.filter((tool) => Object.keys(tool.inputSchema.properties ?? {}).length === 0);
    expect(bare.length).toBeGreaterThan(0);
    for (const { name } of bare) expect((await client.callTool({ name, arguments: {} })).isError, name).toBeFalsy();
    for (const { name } of tools.filter((tool) => !bare.includes(tool))) {
      const refused = await client.callTool({ name, arguments: { not_an_argument: 1 } });
      expect([refused.isError, JSON.stringify(refused.content)], name).toEqual([true, expect.stringContaining("not_an_argument")]);
    }
  });
  it("asks the user before every write, and before nothing else", async () => {
    const plugin = (path: string) => JSON.parse(readFileSync(new URL(`../../plugin/${path}`, import.meta.url), "utf8"));
    const [{ matcher, hooks }] = plugin("hooks/hooks.json").hooks.PreToolUse;
    const prefix = `mcp__plugin_${plugin(".claude-plugin/plugin.json").name}_${Object.keys(plugin(".mcp.json").mcpServers)[0]}__`;
    const { tools } = await client.listTools();
    for (const { name, inputSchema } of tools) {
      expect(new RegExp(matcher).test(prefix + name), name).toBe("confirmed_by_user" in (inputSchema.properties ?? {}));
    }
    const [, json] = hooks[0].command.match(/^echo '([^'\\]+)'$/);
    expect(JSON.parse(json).hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "ask" });
  });

  it("refuses a promo date with no time, which Spiffy would have to guess", async () => {
    const promo = { code: "MAY", onetime_discount_type: "percent", onetime_discount_offset: 10, confirmed_by_user: true, confirmation_summary: "s" };
    for (const field of ["expire_at", "starts_at"]) {
      const refused = await client.callTool({ name: "promo_create", arguments: { ...promo, [field]: "2026-05-15" } });
      expect([refused.isError, JSON.stringify(refused.content)], field).toEqual([true, expect.stringContaining("2026-05-16T12:00:00Z")]);
      expect((await client.callTool({ name: "promo_create", arguments: { ...promo, [field]: "2026-05-16T12:00:00Z" } })).isError, field).toBeFalsy();
    }
  });
});
