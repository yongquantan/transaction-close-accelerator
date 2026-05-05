import type { ClassificationResult } from "./orchestrator";
import { classifyTransaction, getRunDetail } from "./orchestrator";
import {
  getLatestRunForTransaction,
  getSuggestionForRun,
  getTransaction,
  nowIso,
  type Sqlite
} from "../db";
import { newId } from "./id";
import { insertAudit } from "./router";

export function claimReviewTask(db: Sqlite, taskId: string, reviewerId: string) {
  const task = db.prepare("SELECT * FROM review_tasks WHERE id = ?").get(taskId) as Record<string, unknown> | undefined;
  if (!task) return { status: "not_found" as const };
  if (task.status !== "open") {
    const next = db
      .prepare("SELECT * FROM review_tasks WHERE status = 'open' ORDER BY priority_score DESC, created_at ASC LIMIT 1")
      .get();
    return { status: "conflict" as const, task, next };
  }
  db.prepare("UPDATE review_tasks SET status = 'claimed', assigned_to = ?, claimed_at = ? WHERE id = ?").run(
    reviewerId,
    nowIso(),
    taskId
  );
  return { status: "claimed" as const, taskId };
}

export function resolveReviewTask(
  db: Sqlite,
  taskId: string,
  args: {
    action: "approve" | "correct" | "request_info" | "escalate" | "void";
    actorId: string;
    correctedCategoryId?: string;
    correctionReason?: string;
  }
) {
  const task = db.prepare("SELECT * FROM review_tasks WHERE id = ?").get(taskId) as Record<string, unknown> | undefined;
  if (!task) throw new Error(`Task ${taskId} not found`);
  const transaction = getTransaction(db, String(task.transaction_id));
  if (!transaction) throw new Error("Transaction not found");
  if (String(task.queue) === "escalation" && ["approve", "correct"].includes(args.action)) {
    throw new Error("Escalations cannot be approved into close-ready. Void, request info, or keep escalated for controller resolution.");
  }
  const suggestion = getSuggestionForRun(db, String(task.classification_run_id));
  const finalCategoryId = args.action === "correct" ? args.correctedCategoryId : suggestion?.categoryId;
  const action = db.transaction(() => {
    if (args.action === "correct") {
      if (!args.correctedCategoryId || !args.correctionReason) {
        throw new Error("correctedCategoryId and correctionReason are required");
      }
      db.prepare(
        `INSERT INTO human_corrections (
          id, tag_suggestion_id, transaction_id, corrected_category_id, correction_reason, corrected_by, corrected_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(newId("correction"), suggestion?.id ?? null, transaction.id, args.correctedCategoryId, args.correctionReason, args.actorId, nowIso());
    }

    const status =
      args.action === "void"
        ? "blocked"
        : args.action === "escalate"
          ? "escalated"
          : args.action === "request_info"
            ? "needs_info"
            : "close_ready";
    const reason =
      args.action === "void"
        ? "VOIDED_BY_REVIEWER"
        : args.action === "escalate"
          ? "REVIEWER_ESCALATED"
          : args.action === "request_info"
            ? "BUSINESS_PURPOSE_REQUIRED"
            : "HUMAN_APPROVED";

    db.prepare(
      `UPDATE transactions
       SET status = ?, category_id = COALESCE(?, category_id), close_blocker_reason_code = ?,
           version = version + 1, updated_at = ?
       WHERE id = ?`
    ).run(status, finalCategoryId ?? null, status === "close_ready" ? null : reason, nowIso(), transaction.id);
    db.prepare("UPDATE review_tasks SET status = 'resolved', resolved_at = ? WHERE id = ?").run(nowIso(), taskId);
    if (suggestion) {
      db.prepare("UPDATE tag_suggestions SET status = ? WHERE id = ?").run(args.action === "correct" ? "corrected" : "human_approved", suggestion.id);
    }
    insertAudit(db, {
      transactionId: transaction.id,
      runId: String(task.classification_run_id),
      suggestionId: suggestion?.id ?? null,
      reviewTaskId: taskId,
      actorType: "user",
      actorId: args.actorId,
      action: `REVIEW_${args.action.toUpperCase()}`,
      reasonCode: reason,
      before: transaction,
      after: getTransaction(db, transaction.id)
    });
  });
  action();
  return { ok: true };
}

export async function resolveInfoRequest(
  db: Sqlite,
  requestId: string,
  args: {
    businessPurpose?: string;
    receiptStatus?: "processed" | "exception_approved";
  }
): Promise<ClassificationResult> {
  const request = db.prepare("SELECT * FROM info_requests WHERE id = ?").get(requestId) as Record<string, unknown> | undefined;
  if (!request) throw new Error(`Info request ${requestId} not found`);
  const transactionId = String(request.transaction_id);
  const reason = args.receiptStatus ? "new_receipt" : "employee_info_received";
  const idempotencyKey = `info_request_resolved_${requestId}`;
  if (String(request.status) !== "open") {
    return resumeRerun(db, transactionId, idempotencyKey, reason);
  }
  const tx = db.transaction(() => {
    db.prepare("UPDATE info_requests SET status = 'resolved', resolved_at = ? WHERE id = ?").run(nowIso(), requestId);
    db.prepare(
      `UPDATE transactions
       SET business_purpose = COALESCE(?, business_purpose),
           receipt_status = COALESCE(?, receipt_status),
           updated_at = ?,
           version = version + 1
       WHERE id = ?`
    ).run(args.businessPurpose ?? null, args.receiptStatus ?? null, nowIso(), transactionId);
    insertAudit(db, {
      transactionId,
      runId: String(request.classification_run_id),
      suggestionId: null,
      reviewTaskId: null,
      actorType: "employee",
      actorId: String(request.requested_from_employee_id),
      action: "RESOLVE_INFO_REQUEST",
      reasonCode: reason,
      before: request,
      after: args
    });
  });
  tx();
  return classifyTransaction(db, transactionId, {
    idempotencyKey,
    reclassificationReason: reason
  });
}

export async function receiveOcrEvent(db: Sqlite, transactionId: string): Promise<ClassificationResult> {
  const wait = db
    .prepare("SELECT * FROM ocr_waits WHERE transaction_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(transactionId) as Record<string, unknown> | undefined;
  if (!wait) throw new Error(`No OCR wait for ${transactionId}`);
  const idempotencyKey = `ocr_completed_${String(wait.id)}`;
  if (String(wait.status) !== "open") {
    return resumeRerun(db, transactionId, idempotencyKey, "ocr_completed");
  }
  const tx = db.transaction(() => {
    db.prepare("UPDATE ocr_waits SET status = 'resolved', resolved_at = ? WHERE id = ?").run(nowIso(), wait.id);
    db.prepare(
      `UPDATE transactions
       SET receipt_status = 'processed', updated_at = ?, version = version + 1
       WHERE id = ?`
    ).run(nowIso(), transactionId);
    insertAudit(db, {
      transactionId,
      runId: String(wait.classification_run_id),
      suggestionId: null,
      reviewTaskId: null,
      actorType: "system",
      actorId: "ocr_worker",
      action: "OCR_COMPLETED",
      reasonCode: "ocr_completed",
      before: wait,
      after: { receiptStatus: "processed" }
    });
  });
  tx();
  return classifyTransaction(db, transactionId, {
    idempotencyKey,
    reclassificationReason: "ocr_completed"
  });
}

function resumeRerun(
  db: Sqlite,
  transactionId: string,
  idempotencyKey: string,
  reclassificationReason: string
): Promise<ClassificationResult> | ClassificationResult {
  const latest = getLatestRunForTransaction(db, transactionId);
  if (latest?.idempotencyKey === idempotencyKey) return getRunDetail(db, latest.id);
  return classifyTransaction(db, transactionId, { idempotencyKey, reclassificationReason });
}
