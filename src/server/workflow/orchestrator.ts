import type { ClassificationRun, RunTraceEvent, TagSuggestion, WorkflowError } from "../../shared/types";
import {
  getLatestRunForTransaction,
  getRun,
  getSuggestionForRun,
  getTransaction,
  listAudit,
  listControls,
  listTrace,
  nowIso,
  type Sqlite
} from "../db";
import { callClassifier, parseClassifierResponse } from "./classifier";
import { loadOptionalContext, loadRequiredContext } from "./context";
import { runControlGate } from "./controlGate";
import { scoreEvidence } from "./evidence";
import { newId } from "./id";
import { err, ok, unexpectedError, workflowError } from "./result";
import { routeDecision } from "./router";
import { createAlert, traceError, traceOk, traceRoute } from "./trace";
import type { ContextPacket, RawClassifierResponse, ValidatedSuggestion, WorkflowOptions } from "./types";

export interface ClassificationResult {
  run: ClassificationRun;
  suggestion: TagSuggestion | null;
  trace: RunTraceEvent[];
  controls: unknown[];
  audit: unknown[];
  workflowError: WorkflowError | null;
}

export async function classifyTransaction(
  db: Sqlite,
  transactionId: string,
  args: {
    idempotencyKey?: string;
    reclassificationReason?: string;
    options?: WorkflowOptions;
  } = {}
): Promise<ClassificationResult> {
  let runId: string | null = null;
  try {
    const lock = createOrResumeRun(db, transactionId, args.idempotencyKey ?? `idem_${transactionId}`, args.reclassificationReason);
    runId = lock.run.id;
    if (lock.resumed) {
      return getRunDetail(db, lock.run.id);
    }
    traceOk(db, runId, "RUN_LOCK", { transactionId }, lock.run);

    const required = await loadRequiredContext(db, transactionId);
    if (!required.ok) return failClosed(db, runId, transactionId, required.error);
    traceOk(db, runId, "CONTEXT_REQUIRED", { transactionId }, required.value);

    const optional = await loadOptionalContext(db, required.value);
    if (!optional.ok) return failClosed(db, runId, transactionId, optional.error);
    traceOk(db, runId, "CONTEXT_OPTIONAL", { transactionId }, optional.value);

    if (args.options?.simulateUnexpectedStage) {
      throw new Error("Simulated unexpected classifier crash");
    }

    const context: ContextPacket = { required: required.value, optional: optional.value };
    if (args.options?.simulateClassifierDelayMs) {
      await delay(args.options.simulateClassifierDelayMs);
    }
    const raw = await callClassifier(context, runId, args.options?.classifierOverride as RawClassifierResponse | undefined);
    if (!raw.ok) return failClosed(db, runId, transactionId, raw.error);
    traceOk(db, runId, "MODEL_CALL", context, raw.value);

    const parsed = await parseClassifierResponse(raw.value, context, runId);
    if (!parsed.ok) return failClosed(db, runId, transactionId, parsed.error);
    traceOk(db, runId, "MODEL_PARSE", raw.value, parsed.value);

    const evidence = await scoreEvidence(context, parsed.value);
    if (!evidence.ok) return failClosed(db, runId, transactionId, evidence.error);
    traceOk(db, runId, "EVIDENCE_SCORE", parsed.value, evidence.value);

    const suggestion = persistSuggestion(db, runId, parsed.value, evidence.value.score);
    const decision = await runControlGate(context, parsed.value, evidence.value, runId);
    if (!decision.ok) return failClosed(db, runId, transactionId, decision.error);
    traceRoute(db, runId, decision.value);

    const routed = await routeDecision(db, runId, context, suggestion, decision.value, args.options);
    if (!routed.ok) return withWorkflowError(getRunDetail(db, runId), routed.error);

    return getRunDetail(db, runId);
  } catch (error) {
    if (runId) {
      const workflowErr = unexpectedError("MODEL_CALL", error);
      return failClosed(db, runId, transactionId, workflowErr);
    }
    throw error;
  }
}

export function getRunDetail(db: Sqlite, runId: string): ClassificationResult {
  const run = getRun(db, runId);
  if (!run) throw new Error(`Run ${runId} not found`);
  return {
    run,
    suggestion: getSuggestionForRun(db, runId),
    trace: listTrace(db, runId),
    controls: listControls(db, runId),
    audit: listAudit(db, runId),
    workflowError: null
  };
}

export async function runAllFixtures(db: Sqlite): Promise<ClassificationResult[]> {
  const rows = db.prepare("SELECT id FROM transactions ORDER BY id").all() as Array<{ id: string }>;
  const results: ClassificationResult[] = [];
  for (const row of rows) {
    results.push(await classifyTransaction(db, row.id, { idempotencyKey: `run_all_${row.id}` }));
  }
  return results;
}

function createOrResumeRun(
  db: Sqlite,
  transactionId: string,
  idempotencyKey: string,
  reclassificationReason?: string
): { run: ClassificationRun; resumed: boolean } {
  const transaction = getTransaction(db, transactionId);
  if (!transaction) throw new Error(`Transaction ${transactionId} not found`);

  const existingSameKey = db
    .prepare("SELECT * FROM classification_runs WHERE transaction_id = ? AND idempotency_key = ? ORDER BY started_at DESC LIMIT 1")
    .get(transactionId, idempotencyKey) as Record<string, unknown> | undefined;
  if (existingSameKey) {
    const run = getRun(db, String(existingSameKey.id));
    if (!run) throw new Error("Existing run disappeared");
    return { run, resumed: true };
  }

  const active = getActiveRun(db, transactionId);
  const latest = getLatestRunForTransaction(db, transactionId);
  if (!active && latest?.status === "completed" && !reclassificationReason) {
    return { run: latest, resumed: true };
  }
  const canSupersede =
    active &&
    reclassificationReason &&
    ["new_receipt", "ocr_completed", "employee_info_received", "policy_changed", "manual_recheck", "correction_feedback"].includes(
      reclassificationReason
    );

  const runId = newId("run");
  const tx = db.transaction(() => {
    if (active && canSupersede) {
      db.prepare("UPDATE classification_runs SET status = 'superseded', completed_at = ? WHERE id = ?").run(nowIso(), active.id);
      db.prepare("UPDATE transactions SET active_classification_run_id = NULL, version = version + 1 WHERE id = ?").run(transactionId);
    } else if (active) {
      throw new ActiveRunError(active.id);
    }
    db.prepare(
      `INSERT INTO classification_runs (
        id, transaction_id, idempotency_key, status, final_route, reason_code,
        reclassification_reason, previous_run_id, started_at, completed_at
      ) VALUES (?, ?, ?, 'active', NULL, NULL, ?, ?, ?, NULL)`
    ).run(runId, transactionId, idempotencyKey, reclassificationReason ?? null, active?.id ?? null, nowIso());
    const result = db
      .prepare(
        `UPDATE transactions
         SET active_classification_run_id = ?, status = 'run_active', version = version + 1, updated_at = ?
         WHERE id = ? AND version = ?`
      )
      .run(runId, nowIso(), transactionId, canSupersede ? transaction.version + 1 : transaction.version);
    if (result.changes !== 1) throw new ActiveRunError(active?.id ?? transaction.activeClassificationRunId ?? "unknown");
  });

  try {
    tx();
  } catch (error) {
    if (error instanceof ActiveRunError) {
      const run = getRun(db, error.runId) ?? getActiveRun(db, transactionId);
      if (!run) throw error;
      return { run, resumed: true };
    }
    throw error;
  }

  const run = getRun(db, runId);
  if (!run) throw new Error(`Run ${runId} failed to insert`);
  return { run, resumed: false };
}

function getActiveRun(db: Sqlite, transactionId: string): ClassificationRun | null {
  const row = db
    .prepare(
      `SELECT id FROM classification_runs
       WHERE transaction_id = ?
       AND status IN ('active', 'waiting_for_info', 'waiting_for_ocr', 'committing')
       ORDER BY started_at DESC
       LIMIT 1`
    )
    .get(transactionId) as { id: string } | undefined;
  return row ? getRun(db, row.id) : null;
}

function persistSuggestion(db: Sqlite, runId: string, parsed: ValidatedSuggestion, evidenceScore: number): TagSuggestion {
  const id = newId("suggestion");
  db.prepare(
    `INSERT INTO tag_suggestions (
      id, classification_run_id, transaction_id, category_id, category_label, model_confidence,
      evidence_score, rationale, contract_version, model_version, prompt_version, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'prompt-v1', 'proposed')`
  ).run(
    id,
    runId,
    parsed.transaction_id,
    parsed.suggested_category_id,
    parsed.suggested_category_label,
    parsed.model_confidence,
    evidenceScore,
    parsed.rationale,
    parsed.contract_version,
    classifierModelVersion()
  );
  const suggestion = getSuggestionForRun(db, runId);
  if (!suggestion) throw new Error("Suggestion insert failed");
  return suggestion;
}

function classifierModelVersion(): string {
  return process.env.CLASSIFIER_MODE === "openai" ? process.env.OPENAI_CLASSIFIER_MODEL ?? "gpt-4o-mini" : "fake-classifier-v1";
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function failClosed(db: Sqlite, runId: string, transactionId: string, error: WorkflowError): Promise<ClassificationResult> {
  const tx = db.transaction(() => {
    traceError(db, runId, error);
    db.prepare(
      `UPDATE classification_runs
       SET status = 'failed_closed', final_route = ?, reason_code = ?, completed_at = ?
       WHERE id = ?`
    ).run(error.severity === "page" ? "ESCALATE" : "REVIEW", error.reasonCode, nowIso(), runId);
    db.prepare(
      `UPDATE transactions
       SET status = ?, close_blocker_reason_code = ?, active_classification_run_id = NULL,
           version = version + 1, updated_at = ?
       WHERE id = ?`
    ).run(error.severity === "page" ? "escalated" : "needs_review", error.reasonCode, nowIso(), transactionId);
    createAlert(db, {
      runId,
      transactionId,
      trigger: error.reasonCode,
      severity: error.severity,
      owner: error.owner,
      action: error.remediation
    });
  });
  tx();
  return withWorkflowError(getRunDetail(db, runId), error);
}

function withWorkflowError(result: ClassificationResult, error: WorkflowError): ClassificationResult {
  return { ...result, workflowError: error };
}

export function expectedFixtureResults(db: Sqlite): Array<{ id: string; expectedRoute: string; expectedReasonCode: string }> {
  return db
    .prepare("SELECT id, expected_route as expectedRoute, expected_reason_code as expectedReasonCode FROM transactions ORDER BY id")
    .all() as Array<{ id: string; expectedRoute: string; expectedReasonCode: string }>;
}

export function reconcileDiagnostics(db: Sqlite): void {
  const missingReviewRows = db
    .prepare(
      `SELECT r.id as run_id, r.transaction_id, r.final_route, r.reason_code
       FROM classification_runs r
       LEFT JOIN review_tasks rt ON rt.classification_run_id = r.id
       LEFT JOIN info_requests ir ON ir.classification_run_id = r.id
       LEFT JOIN ocr_waits ow ON ow.classification_run_id = r.id
       WHERE r.final_route IN ('REVIEW', 'ESCALATE', 'REQUEST_INFO', 'WAIT_FOR_OCR')
       AND rt.id IS NULL AND ir.id IS NULL AND ow.id IS NULL`
    )
    .all() as Array<{ run_id: string; transaction_id: string; reason_code: string }>;

  for (const row of missingReviewRows) {
    createAlert(db, {
      runId: row.run_id,
      transactionId: row.transaction_id,
      trigger: "REVIEW_QUEUE_WRITE_FAILED",
      severity: "page",
      owner: "system_operator",
      action: `Reconcile missing owner for ${row.reason_code}.`
    });
  }
}

class ActiveRunError extends Error {
  constructor(readonly runId: string) {
    super(`Active run already exists: ${runId}`);
  }
}
