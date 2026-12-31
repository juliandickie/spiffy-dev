import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ZodObject, ZodRawShape } from "zod";

export function jsonResult(data: unknown): {
  content: { type: "text"; text: string }[];
} {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  };
}

/**
 * Transform a flat args object with `filter.<field>` keys into Spiffy's
 * bracketed filter syntax (`filter[<field>]`). Drops undefined/null values.
 *
 * Example:
 *   { customer_id: 1, "filter.status": "active", "filter.created_at.gte": "2026-01-01" }
 * becomes:
 *   { customer_id: 1, "filter[status]": "active", "filter[created_at.gte]": "2026-01-01" }
 */
export function normalizeFilterArgs(
  args: Record<string, unknown>,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined || v === null) continue;
    const key = k.startsWith("filter.") ? `filter[${k.slice(7)}]` : k;
    out[key] = v as string | number | boolean;
  }
  return out;
}

/**
 * Make every tool registered from here on refuse an argument it does not know.
 * The SDK drops one without a word, so a promo sent with `percent` in place of
 * `onetime_discount_offset` would be created with no discount.
 */
export function refuseUnknownArguments(server: McpServer): void {
  const tool = server.tool.bind(server) as (...args: unknown[]) => { inputSchema?: unknown };
  server.tool = ((...args: unknown[]) => {
    const registered = tool(...args);
    const schema = registered.inputSchema as Partial<ZodObject<ZodRawShape>> | undefined;
    // The SDK builds the schema of a tool with no arguments another way, without strict().
    if (schema?.strict) registered.inputSchema = schema.strict();
    return registered;
  }) as unknown as McpServer["tool"];
}
