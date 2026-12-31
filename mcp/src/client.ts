import type { SpiffyConfig } from "./config.js";
import { parseErrorResponse } from "./errors.js";

type FetchFn = typeof fetch;
type SleepFn = (ms: number) => Promise<void>;
type QueryValue = string | number | boolean;

const defaultSleep: SleepFn = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

const UNCERTAIN = " Spiffy may still have made this change. Check before you try again.";

export class SpiffyClient {
  constructor(
    private readonly config: SpiffyConfig,
    private readonly fetchImpl: FetchFn = fetch,
    private readonly sleepImpl: SleepFn = defaultSleep,
  ) {}

  async get<T>(path: string, params?: Record<string, QueryValue>): Promise<T> {
    const url = this.buildUrl(path, params);
    return this.request<T>(url, { method: "GET" }, true);
  }

  async post<T>(path: string, body: unknown): Promise<T> {
    if (this.config.dryRun) return this.dryRunResponse<T>("POST", path, body);
    return this.request<T>(this.buildUrl(path), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  /**
   * POST that is semantically a READ and therefore ignores dry-run mode.
   * Spiffy's /v2/analytics/query takes its query as a POST body but never
   * mutates account state; blocking it under SPIFFY_DRY_RUN would disable
   * analytics entirely. Use ONLY for endpoints that are pure reads.
   */
  async postRead<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(this.buildUrl(path), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }, true);
  }

  async put<T>(path: string, body: unknown): Promise<T> {
    if (this.config.dryRun) return this.dryRunResponse<T>("PUT", path, body);
    return this.request<T>(this.buildUrl(path), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async patch<T>(path: string, body: unknown): Promise<T> {
    if (this.config.dryRun) return this.dryRunResponse<T>("PATCH", path, body);
    return this.request<T>(this.buildUrl(path), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async delete<T>(path: string): Promise<T> {
    if (this.config.dryRun)
      return this.dryRunResponse<T>("DELETE", path, undefined);
    return this.request<T>(this.buildUrl(path), { method: "DELETE" });
  }

  private dryRunResponse<T>(method: string, path: string, body: unknown): T {
    const payload = {
      dry_run: true,
      method,
      path,
      body,
      note: "Request was NOT sent to Spiffy because SPIFFY_DRY_RUN=1.",
    };
    console.error(
      `[spiffy-mcp dry-run] ${method} ${path}: ${JSON.stringify(body)}`,
    );
    return payload as unknown as T;
  }

  private buildUrl(path: string, params?: Record<string, QueryValue>): string {
    const base = `${this.config.baseUrl}${path}`;
    if (!params || Object.keys(params).length === 0) return base;
    const qs = Object.entries(params)
      .map(
        ([k, v]) =>
          `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`,
      )
      .join("&");
    return `${base}?${qs}`;
  }

  private async request<T>(
    url: string,
    init: RequestInit,
    isRead = false,
    attempt = 0,
  ): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.apiKey}`,
      Accept: "application/json",
      ...((init.headers as Record<string, string>) ?? {}),
    };
    let response: Response;
    try {
      // Following a redirect would turn a write into a read, and report success for it.
      const redirect = isRead ? "follow" : "manual";
      response = await this.fetchImpl(url, { ...init, headers, redirect });
    } catch (err) {
      if (isRead) throw err;
      throw new Error(`Spiffy gave no answer: ${(err as Error).message}.${UNCERTAIN}`);
    }

    if (!response.ok) {
      const { status } = response;
      const text = await response.text().catch(() => ""); // the connection can drop here too
      // Only a read is repeated. "A retried POST is a second write" (Spiffy's API docs), and a
      // write that waits for a rate limit could go out after the user has cancelled it. A
      // refusal for the monthly quota counts against that quota, so it is not repeated either.
      const quotaIsUsedUp = text.includes("monthly_limit_exceeded");
      if (isRead && ((status === 429 && !quotaIsUsedUp) || status >= 500) && attempt < 3) {
        await this.sleepImpl(this.retryDelayMs(response, attempt));
        return this.request<T>(url, init, isRead, attempt + 1);
      }
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        // Not JSON, whatever the header says. The text is the best detail there is.
      }
      const error = parseErrorResponse(status, body);
      // A form often answers a finished write with a redirect.
      if (!isRead && (status >= 500 || status < 400)) error.message += UNCERTAIN;
      if (!isRead && status === 429 && !quotaIsUsedUp) error.message += " Nothing was changed. Try again in a minute.";
      throw error;
    }

    // The caller reads an id from a write's answer, so an empty one must not look like a failure.
    const empty = (init.method === "DELETE" ? undefined : {}) as T;
    if (response.status === 204) return empty;
    try {
      const text = await response.text();
      return text.trim() || isRead ? ((JSON.parse(text) as T) ?? empty) : empty;
    } catch (err) {
      if (isRead) throw err;
      throw new Error(`Spiffy's answer could not be read: ${(err as Error).message}.${UNCERTAIN}`);
    }
  }

  private retryDelayMs(response: Response, attempt: number): number {
    // Exponential backoff: 500ms, 1000ms, 2000ms for attempts 0, 1, 2
    const baseMs = 500 * Math.pow(2, attempt);
    // Respect X-RateLimit-Reset (Unix seconds) if present and within a reasonable range.
    // Every answer carries it, so it only means "wait" on a 429.
    const reset = response.headers.get("X-RateLimit-Reset");
    if (reset && response.status === 429) {
      const resetMs = Number(reset) * 1000 - Date.now();
      if (resetMs > 0 && resetMs < 60_000) return resetMs;
    }
    return baseMs;
  }
}
