import type { RouteDecision, StageResult, TagSuggestion } from "../../shared/types";
import { daysFromNow, getTransaction, nowIso, type Sqlite } from "../db";
import { err, ok, workflowError } from "./result";
import { createAlert, traceError, traceOk } from "./trace";
import { newId } from "./id";
import type { ContextPacket, WorkflowOptions } from "./types";

export async function routeDecision(
  db: Sqlite,
  runId: string,
  context: ContextPacket,
  suggestion: TagSuggestion,
  decision: RouteDecision,
  options: WorkflowOptions = {}
): StageResult<RouteDecision> {
  try {
    persistControls(db, decision);
    switch (decision.route) {
      case "AUTO_APPLY":
        commitAutoApply(db, runId, context, suggestion, decision, options);
        traceOk(db, runId, "COMMIT", decision, { status: "committed", route: decision.route });
        return ok(decision);
      case "REVIEW":
      case "ESCALATE":
        if (options.simulateQueueFailure) throw new Error("Simulated review queue write failure");
        createReviewTask(db, runId, context, decision);
        traceOk(db, runId, "QUEUE", decision, { queue: decision.route });
        return ok(decision);
      case "REQUEST_INFO":
        if (options.simulateQueueFailure) throw new Error("Simulated info queue write failure");
        createInfoRequest(db, runId, context, decision);
        traceOk(db, runId, "QUEUE", decision, { queue: decision.route });
        return ok(decision);
      case "WAIT_FOR_OCR":
        if (options.simulateQueueFailure) throw new Error("Simulated OCR wait write failure");
        createOcrWait(db, runId, context, decision);
        traceOk(db, runId, "QUEUE", decision, { queue: decision.route });
        return ok(decision);
      case "BLOCK":
        blockTransaction(db, runId, context, decision);
        traceOk(db, runId, "QUEUE", decision, { queue: decision.route });
        return ok(decision);
    }
  } catch (error) {
    const workflowErr = workflowError({
      stage: decision.route === "AUTO_APPLY" ? "COMMIT" : "QUEUE",
      reasonCode: decision.route === "AUTO_APPLY" ? "AUDIT_WRITE_FAILED" : "REVIEW_QUEUE_WRITE_FAILED",
      severity: "page",
      owner: "system_operator",
      retryable: true,
      remediation: "Reconcile missing action, inspect persistence health, and retry safely.",
      message: error instanceof Error ? error.message : String(error)
    });
    markRunFailed(db, runId, context.required.transaction.id, workflowErr.reasonCode);
    createAlert(db, {
      runId,
      transactionId: context.required.transaction.id,
      trigger: workflowErr.reasonCode,
      severity: "page",
      owner: "system_operator",
      action: workflowErr.remediation
    });
    traceError(db, runId, workflowErr, decision);
    return err(workflowErr);
  }
}

function persistControls(db: Sqlite, decision: RouteDecision): void {
  const stmt = db.prepare(
    `INSERT INTO control_results (
      id, classification_run_id, transaction_id, rule_key, precedence, outcome, reason_code, reason
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const control of decision.controls) {
    stmt.run(
      control.id ?? newId("ctrl"),
      control.classificationRunId,
      control.transactionId,
      control.ruleKey,
      control.precedence,
      control.outcome,
      control.reasonCode,
      control.reason
    );
  }
}

function commitAutoApply(
  db: Sqlite,
  runId: string,
  context: ContextPacket,
  suggestion: TagSuggestion,
  decision: RouteDecision,
  options: WorkflowOptions
): void {
  const transaction = db.transaction(() => {
    const before = getTransaction(db, context.required.transaction.id);
    db.prepare("UPDATE classification_runs SET status = 'committing' WHERE id = ?").run(runId);
    db.prepare("UPDATE tag_suggestions SET status = 'auto_applied' WHERE id = ?").run(suggestion.id);
    db.prepare(
      `UPDATE transactions
       SET status = 'auto_tagged',
           category_id = ?,
           close_blocker_reason_code = NULL,
           active_classification_run_id = NULL,
           version = version + 1,
           updated_at = ?
       WHERE id = ?`
    ).run(suggestion.categoryId, nowIso(), context.required.transaction.id);
    if (options.simulateAuditFailure) {
      throw new Error("Simulated audit write failure");
    }
    insertAudit(db, {
      transactionId: context.required.transaction.id,
      runId,
      suggestionId: suggestion.id,
      reviewTaskId: null,
      actorType: "system",
      actorId: "tagging_agent",
      action: "AUTO_APPLY_TAG",
      reasonCode: decision.terminalReasonCode,
      before,
      after: getTransaction(db, context.required.transaction.id)
    });
    db.prepare(
      `UPDATE classification_runs
       SET status = 'completed', final_route = ?, reason_code = ?, completed_at = ?
       WHERE id = ?`
    ).run(decision.route, decision.terminalReasonCode, nowIso(), runId);
  });
  transaction();
}

function createReviewTask(db: Sqlite, runId: string, context: ContextPacket, decision: RouteDecision): void {
  const queue = decision.route === "ESCALATE" ? "escalation" : "review";
  const taskId = newId("task");
  const score = priorityScore(context, decision);
  const transaction = db.transaction(() => {
    db.prepare(
      `INSERT INTO review_tasks (
        id, transaction_id, classification_run_id, queue, priority, priority_score,
        status, assigned_to, created_at, claimed_at, resolved_at, sla_deadline, reason_code
      ) VALUES (?, ?, ?, ?, ?, ?, 'open', NULL, ?, NULL, NULL, ?, ?)`
    ).run(taskId, context.required.transaction.id, runId, queue, score >= 600 ? "urgent" : "normal", score, nowIso(), daysFromNow(2), decision.terminalReasonCode);
    db.prepare(
      `UPDATE transactions
       SET status = ?, close_blocker_reason_code = ?, sla_deadline = ?, active_classification_run_id = NULL,
           close_risk_score = ?, version = version + 1, updated_at = ?
       WHERE id = ?`
    ).run(decision.route === "ESCALATE" ? "escalated" : "needs_review", decision.terminalReasonCode, daysFromNow(2), score, nowIso(), context.required.transaction.id);
    completeRun(db, runId, decision);
    insertAudit(db, {
      transactionId: context.required.transaction.id,
      runId,
      suggestionId: null,
      reviewTaskId: taskId,
      actorType: "system",
      actorId: "control_gate",
      action: decision.route === "ESCALATE" ? "CREATE_ESCALATION" : "CREATE_REVIEW_TASK",
      reasonCode: decision.terminalReasonCode,
      before: context.required.transaction,
      after: { taskId, decision }
    });
  });
  transaction();
}

function createInfoRequest(db: Sqlite, runId: string, context: ContextPacket, decision: RouteDecision): void {
  const requestId = newId("info");
  const transaction = db.transaction(() => {
    db.prepare(
      `INSERT INTO info_requests (
        id, transaction_id, classification_run_id, requested_from_employee_id, reason_code,
        status, created_at, due_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, NULL)`
    ).run(requestId, context.required.transaction.id, runId, context.required.employee.id, decision.terminalReasonCode, nowIso(), daysFromNow(2));
    db.prepare(
      `UPDATE transactions
       SET status = 'needs_info', close_blocker_reason_code = ?, sla_deadline = ?, close_risk_score = ?,
           version = version + 1, updated_at = ?
       WHERE id = ?`
    ).run(decision.terminalReasonCode, daysFromNow(2), priorityScore(context, decision), nowIso(), context.required.transaction.id);
    markRunWaiting(db, runId, "waiting_for_info", decision);
    insertAudit(db, {
      transactionId: context.required.transaction.id,
      runId,
      suggestionId: null,
      reviewTaskId: null,
      actorType: "system",
      actorId: "control_gate",
      action: "CREATE_INFO_REQUEST",
      reasonCode: decision.terminalReasonCode,
      before: context.required.transaction,
      after: { requestId, decision }
    });
  });
  transaction();
}

function createOcrWait(db: Sqlite, runId: string, context: ContextPacket, decision: RouteDecision): void {
  const waitId = newId("ocr");
  const transaction = db.transaction(() => {
    db.prepare(
      `INSERT INTO ocr_waits (
        id, transaction_id, classification_run_id, status, created_at, due_at, resolved_at
      ) VALUES (?, ?, ?, 'open', ?, ?, NULL)`
    ).run(waitId, context.required.transaction.id, runId, nowIso(), daysFromNow(1));
    db.prepare(
      `UPDATE transactions
       SET status = 'waiting_for_ocr', close_blocker_reason_code = ?, sla_deadline = ?, close_risk_score = ?,
           version = version + 1, updated_at = ?
       WHERE id = ?`
    ).run(decision.terminalReasonCode, daysFromNow(1), priorityScore(context, decision), nowIso(), context.required.transaction.id);
    markRunWaiting(db, runId, "waiting_for_ocr", decision);
    insertAudit(db, {
      transactionId: context.required.transaction.id,
      runId,
      suggestionId: null,
      reviewTaskId: null,
      actorType: "system",
      actorId: "control_gate",
      action: "CREATE_OCR_WAIT",
      reasonCode: decision.terminalReasonCode,
      before: context.required.transaction,
      after: { waitId, decision }
    });
  });
  transaction();
}

function blockTransaction(db: Sqlite, runId: string, context: ContextPacket, decision: RouteDecision): void {
  const transaction = db.transaction(() => {
    db.prepare(
      `UPDATE transactions
       SET status = 'blocked', close_blocker_reason_code = ?, active_classification_run_id = NULL,
           version = version + 1, updated_at = ?
       WHERE id = ?`
    ).run(decision.terminalReasonCode, nowIso(), context.required.transaction.id);
    completeRun(db, runId, decision);
    insertAudit(db, {
      transactionId: context.required.transaction.id,
      runId,
      suggestionId: null,
      reviewTaskId: null,
      actorType: "system",
      actorId: "control_gate",
      action: "BLOCK_TRANSACTION",
      reasonCode: decision.terminalReasonCode,
      before: context.required.transaction,
      after: decision
    });
  });
  transaction();
}

function completeRun(db: Sqlite, runId: string, decision: RouteDecision): void {
  db.prepare(
    `UPDATE classification_runs
     SET status = 'completed', final_route = ?, reason_code = ?, completed_at = ?
     WHERE id = ?`
  ).run(decision.route, decision.terminalReasonCode, nowIso(), runId);
}

function markRunWaiting(db: Sqlite, runId: string, status: "waiting_for_info" | "waiting_for_ocr", decision: RouteDecision): void {
  db.prepare(
    `UPDATE classification_runs
     SET status = ?, final_route = ?, reason_code = ?
     WHERE id = ?`
  ).run(status, decision.route, decision.terminalReasonCode, runId);
}

function markRunFailed(db: Sqlite, runId: string, transactionId: string, reasonCode: string): void {
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE classification_runs
       SET status = 'commit_failed', reason_code = ?, completed_at = ?
       WHERE id = ?`
    ).run(reasonCode, nowIso(), runId);
    db.prepare(
      `UPDATE transactions
       SET status = 'failed_run', close_blocker_reason_code = ?, active_classification_run_id = NULL,
           version = version + 1, updated_at = ?
       WHERE id = ?`
    ).run(reasonCode, nowIso(), transactionId);
  });
  tx();
}

function insertAudit(
  db: Sqlite,
  args: {
    transactionId: string | null;
    runId: string | null;
    suggestionId: string | null;
    reviewTaskId: string | null;
    actorType: string;
    actorId: string;
    action: string;
    reasonCode: string;
    before: unknown;
    after: unknown;
  }
): void {
  db.prepare(
    `INSERT INTO audit_events (
      id, transaction_id, classification_run_id, tag_suggestion_id, review_task_id,
      actor_type, actor_id, action, reason_code, before_json, after_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    newId("audit"),
    args.transactionId,
    args.runId,
    args.suggestionId,
    args.reviewTaskId,
    args.actorType,
    args.actorId,
    args.action,
    args.reasonCode,
    JSON.stringify(args.before),
    JSON.stringify(args.after),
    nowIso()
  );
}

export function priorityScore(context: ContextPacket, decision: RouteDecision): number {
  const blockerWeight = {
    ESCALATE: 500,
    REQUEST_INFO: 400,
    REVIEW: 300,
    WAIT_FOR_OCR: 250,
    BLOCK: 200,
    AUTO_APPLY: 0
  }[decision.route];
  const closeDate = new Date(context.required.period.closeDate);
  const daysUntilClose = Math.ceil((closeDate.getTime() - Date.now()) / 86_400_000);
  const daysWeight = Math.max(0, 30 - daysUntilClose) * 10;
  const amountWeight = Math.min(100, Math.floor(context.required.transaction.amount / 100));
  const escalationWeight = decision.owner === "controller" ? 200 : 0;
  return blockerWeight + daysWeight + amountWeight + escalationWeight;
}

export { insertAudit };
