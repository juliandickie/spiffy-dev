import { appendFileSync, mkdirSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";

export interface AuditEntry {
  timestamp: Date;
  operator: string;
  operation: string;
  summary: string;
  responseId: string;
}

function escapeField(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/\t/g, "\\t")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/"/g, '\\"');
}

export function formatAuditLine(entry: AuditEntry): string {
  const ts = entry.timestamp.toISOString();
  const summary = escapeField(entry.summary);
  return `${ts}\t${entry.operator}\t${entry.operation}\tresponse_id=${escapeField(entry.responseId)}\tsummary="${summary}"\n`;
}

function auditLogPath(): string {
  return join(homedir(), ".local", "share", "spiffy-plugin", "audit.log");
}

/**
 * Record a finished write. `response` is what the tool will return. A dry run
 * wrote nothing, so it is not recorded. The write is already done here, so a
 * log failure is added to the response as audit_warning: throwing would report
 * the write as failed and invite a second one.
 */
export function writeAuditEntry(entry: AuditEntry, response?: unknown): void {
  const result = (response && typeof response === "object" ? response : {}) as { dry_run?: boolean; audit_warning?: string };
  if (result.dry_run === true) return;
  try {
    const path = auditLogPath();
    // It holds customer emails, so only this user may read it.
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    appendFileSync(path, formatAuditLine(entry), { encoding: "utf8", mode: 0o600 });
  } catch (err) {
    result.audit_warning = `The change was made, but the audit log was not written: ${(err as Error).message}`;
    console.error(`[spiffy-mcp] ${result.audit_warning}`);
  }
}

export function currentOperator(): string {
  try {
    return userInfo().username;
  } catch {
    return process.env.USER ?? "unknown";
  }
}
