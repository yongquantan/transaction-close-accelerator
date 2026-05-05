import type { RouteDecision, StageName, WorkflowError } from "../../shared/types";
import type { Sqlite } from "../db";
import { nowIso } from "../db";
import { hashValue } from "./hash";
import { newId } from "./id";

export function traceOk(db: Sqlite, runId: string, stage: StageName, input: unknown, output: unknown, durationMs = 1): void {
  db.prepare(
    `INSERT INTO run_trace_events (
      id, classification_run_id, stage, status, reason_code, duration_ms,
      input_hash, output_hash, error_message, created_at
    ) VALUES (?, ?, ?, 'ok', NULL, ?, ?, ?, NULL, ?)`
  ).run(newId("trace"), runId, stage, durationMs, hashValue(input), hashValue(output), nowIso());
}

export function traceRoute(db: Sqlite, runId: string, decision: RouteDecision, durationMs = 1): void {
  db.prepare(
    `INSERT INTO run_trace_events (
      id, classification_run_id, stage, status, reason_code, duration_ms,
      input_hash, output_hash, error_message, created_at
    ) VALUES (?, ?, 'CONTROL_GATE', 'routed', ?, ?, NULL, ?, NULL, ?)`
  ).run(newId("trace"), runId, decision.terminalReasonCode, durationMs, hashValue(decision), nowIso());
}

export function traceError(db: Sqlite, runId: string, error: WorkflowError, input: unknown = null, durationMs = 1): void {
  db.prepare(
    `INSERT INTO run_trace_events (
      id, classification_run_id, stage, status, reason_code, duration_ms,
      input_hash, output_hash, error_message, created_at
    ) VALUES (?, ?, ?, 'error', ?, ?, ?, NULL, ?, ?)`
  ).run(newId("trace"), runId, error.stage, error.reasonCode, durationMs, hashValue(input), error.message, nowIso());
}

export function createAlert(
  db: Sqlite,
  args: {
    runId?: string | null;
    transactionId?: string | null;
    trigger: string;
    severity: "info" | "warn" | "page";
    owner: string;
    action: string;
  }
): void {
  db.prepare(
    `INSERT INTO alerts (
      id, classification_run_id, transaction_id, trigger, severity, owner, action, created_at, resolved_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`
  ).run(newId("alert"), args.runId ?? null, args.transactionId ?? null, args.trigger, args.severity, args.owner, args.action, nowIso());
}
