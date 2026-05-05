import { describe, expect, it, afterEach, beforeEach } from "vitest";
import { createStore, getCloseReadiness, getRun, getTransaction, listAlerts, listInfoRequests, listOcrWaits, listReviewQueue } from "../src/server/db";
import { receiveOcrEvent, resolveInfoRequest, resolveReviewTask } from "../src/server/workflow/actions";
import { buildApp } from "../src/server/api";
import {
  classifyTransaction,
  expectedFixtureResults,
  getRunDetail,
  reconcileDiagnostics,
  runAllFixtures
} from "../src/server/workflow/orchestrator";
import { findDiscardedStageResults } from "../scripts/check-discarded-stage-results";
import type { AppStore } from "../src/server/db";

let store: AppStore;

beforeEach(() => {
  store = createStore(":memory:");
});

afterEach(() => {
  store.close();
});

describe("classification workflow", () => {
  it("routes all seeded fixtures to expected routes and reason codes", async () => {
    await runAllFixtures(store.db);
    for (const expected of expectedFixtureResults(store.db)) {
      const run = getRunDetail(store.db, getTransaction(store.db, expected.id)!.activeClassificationRunId ?? latestRunId(expected.id)!);
      expect(run.run.finalRoute).toBe(expected.expectedRoute);
      expect(run.run.reasonCode).toBe(expected.expectedReasonCode);
    }
  });

  it("returns the existing completed run for duplicate classify calls without a reclassification reason", async () => {
    const first = await classifyTransaction(store.db, "txn_software", { idempotencyKey: "same-key" });
    const second = await classifyTransaction(store.db, "txn_software", { idempotencyKey: "different-key" });
    expect(second.run.id).toBe(first.run.id);
  });

  it("keeps hard controls ahead of confidence", async () => {
    const watchlist = await classifyTransaction(store.db, "txn_watchlist");
    const locked = await classifyTransaction(store.db, "txn_locked_period");
    expect(watchlist.run.finalRoute).toBe("ESCALATE");
    expect(watchlist.run.reasonCode).toBe("MERCHANT_WATCHLIST");
    expect(locked.run.reasonCode).toBe("PERIOD_LOCKED");
  });

  it("routes missing receipts to info request", async () => {
    const result = await classifyTransaction(store.db, "txn_missing_receipt");
    expect(result.run.finalRoute).toBe("REQUEST_INFO");
    expect(listInfoRequests(store.db)).toHaveLength(1);
  });

  it("rejects stale classifier responses whose run id does not match", async () => {
    const result = await classifyTransaction(store.db, "txn_software", {
      idempotencyKey: "bad-echo",
      options: {
        classifierOverride: {
          contract_version: "1.0",
          transaction_id: "txn_software",
          classification_run_id: "wrong_run",
          suggested_category_id: "cat_software_subscriptions",
          suggested_category_label: "Software Subscriptions",
          model_confidence: 0.99,
          rationale: "stale response",
          evidence: [],
          missing_information: [],
          risk_flags: []
        }
      }
    });
    expect(result.run.reasonCode).toBe("MODEL_SCHEMA_INVALID");
    expect(result.trace.some((event) => event.reasonCode === "MODEL_SCHEMA_INVALID")).toBe(true);
  });

  it("rolls back tag writes when audit commit fails", async () => {
    const result = await classifyTransaction(store.db, "txn_software", {
      idempotencyKey: "audit-fails",
      options: { simulateAuditFailure: true }
    });
    const transaction = getTransaction(store.db, "txn_software")!;
    expect(result.run.reasonCode).toBe("AUDIT_WRITE_FAILED");
    expect(transaction.categoryId).toBeNull();
    expect(transaction.status).toBe("failed_run");
    expect(listAlerts(store.db).some((alert) => alert.trigger === "AUDIT_WRITE_FAILED")).toBe(true);
  });

  it("writes human corrections atomically with audit", async () => {
    const result = await classifyTransaction(store.db, "txn_new_vendor");
    expect(result.run.finalRoute).toBe("REVIEW");
    const task = listReviewQueue(store.db)[0];
    resolveReviewTask(store.db, task.id, {
      action: "correct",
      actorId: "reviewer_demo",
      correctedCategoryId: "cat_software_subscriptions",
      correctionReason: "Merchant invoice clarifies SaaS subscription"
    });
    const corrected = store.db.prepare("SELECT COUNT(*) as count FROM human_corrections").get() as { count: number };
    const audits = store.db.prepare("SELECT COUNT(*) as count FROM audit_events WHERE review_task_id = ? AND action = 'REVIEW_CORRECT'").get(task.id) as { count: number };
    expect(corrected.count).toBe(1);
    expect(audits.count).toBe(1);
    expect(getTransaction(store.db, "txn_new_vendor")!.status).toBe("close_ready");
  });

  it("does not let escalation tasks use the generic approve path", async () => {
    await classifyTransaction(store.db, "txn_locked_period");
    const task = listReviewQueue(store.db)[0];
    expect(task.queue).toBe("escalation");
    expect(() =>
      resolveReviewTask(store.db, task.id, {
        action: "approve",
        actorId: "controller_demo"
      })
    ).toThrow("Escalations cannot be approved");
    expect(getTransaction(store.db, "txn_locked_period")!.status).toBe("escalated");
  });

  it("converts unexpected exceptions to UNEXPECTED_SYSTEM_ERROR", async () => {
    const result = await classifyTransaction(store.db, "txn_software", {
      idempotencyKey: "explode",
      options: { simulateUnexpectedStage: true }
    });
    expect(result.run.reasonCode).toBe("UNEXPECTED_SYSTEM_ERROR");
    expect(listAlerts(store.db).some((alert) => alert.trigger === "UNEXPECTED_SYSTEM_ERROR")).toBe(true);
  });

  it("models OCR wait and rerun chain", async () => {
    const waiting = await classifyTransaction(store.db, "txn_ocr_pending");
    expect(waiting.run.finalRoute).toBe("WAIT_FOR_OCR");
    expect(listOcrWaits(store.db)).toHaveLength(1);
    const rerun = await receiveOcrEvent(store.db, "txn_ocr_pending");
    expect(rerun.run.previousRunId).toBe(waiting.run.id);
    expect(rerun.run.reasonCode).not.toBe("OCR_NOT_READY");
    const duplicate = await receiveOcrEvent(store.db, "txn_ocr_pending");
    expect(duplicate.run.id).toBe(rerun.run.id);
    const runs = store.db.prepare("SELECT COUNT(*) as count FROM classification_runs WHERE transaction_id = ?").get("txn_ocr_pending") as {
      count: number;
    };
    expect(runs.count).toBe(2);
  });

  it("models employee info response and rerun", async () => {
    const waiting = await classifyTransaction(store.db, "txn_missing_receipt");
    const request = listInfoRequests(store.db)[0];
    const rerun = await resolveInfoRequest(store.db, request.id, {
      receiptStatus: "processed",
      businessPurpose: "Customer implementation workshop"
    });
    expect(rerun.run.previousRunId).toBe(waiting.run.id);
    expect(getTransaction(store.db, "txn_missing_receipt")!.receiptStatus).toBe("processed");
    const duplicate = await resolveInfoRequest(store.db, request.id, {
      receiptStatus: "processed",
      businessPurpose: "Customer implementation workshop"
    });
    expect(duplicate.run.id).toBe(rerun.run.id);
    const audits = store.db
      .prepare("SELECT COUNT(*) as count FROM audit_events WHERE action = 'RESOLVE_INFO_REQUEST' AND classification_run_id = ?")
      .get(waiting.run.id) as { count: number };
    expect(audits.count).toBe(1);
  });

  it("preserves a single completed run for concurrent duplicate requests", async () => {
    const [a, b] = await Promise.all([
      classifyTransaction(store.db, "txn_software", { idempotencyKey: "concurrent_a" }),
      classifyTransaction(store.db, "txn_software", { idempotencyKey: "concurrent_b" })
    ]);
    expect(a.run.id).toBe(b.run.id);
    const runs = store.db.prepare("SELECT COUNT(*) as count FROM classification_runs WHERE transaction_id = ?").get("txn_software") as {
      count: number;
    };
    expect(runs.count).toBe(1);
  });

  it("does not duplicate trace or controls when a slow active run is resumed", async () => {
    const [first, second] = await Promise.all([
      classifyTransaction(store.db, "txn_software", {
        idempotencyKey: "slow_a",
        options: { simulateClassifierDelayMs: 25 }
      }),
      classifyTransaction(store.db, "txn_software", { idempotencyKey: "slow_b" })
    ]);
    expect(second.run.id).toBe(first.run.id);
    const detail = getRunDetail(store.db, first.run.id);
    expect(detail.trace.filter((event) => event.stage === "RUN_LOCK")).toHaveLength(1);
    expect(detail.controls).toHaveLength(10);
  });

  it("pages when queue writes fail", async () => {
    const result = await classifyTransaction(store.db, "txn_new_vendor", {
      idempotencyKey: "queue-fails",
      options: { simulateQueueFailure: true }
    });
    reconcileDiagnostics(store.db);
    expect(result.run.reasonCode).toBe("REVIEW_QUEUE_WRITE_FAILED");
    expect(result.workflowError?.reasonCode).toBe("REVIEW_QUEUE_WRITE_FAILED");
    expect(listAlerts(store.db).some((alert) => alert.trigger === "REVIEW_QUEUE_WRITE_FAILED")).toBe(true);
  });

  it("returns non-2xx API responses for workflow errors", async () => {
    store.db.prepare("DELETE FROM policy_rules").run();
    const app = await buildApp({ store });
    const response = await app.inject({
      method: "POST",
      url: "/api/transactions/txn_software/classification-runs",
      payload: { idempotency_key: "missing-policy" }
    });
    expect(response.statusCode).toBe(503);
    const body = response.json() as { error: string; workflowError: { reasonCode: string } };
    expect(body.error).toBe("POLICY_UNAVAILABLE");
    expect(body.workflowError.reasonCode).toBe("POLICY_UNAVAILABLE");
  });

  it("links close dashboard blockers to reason-coded runs", async () => {
    await classifyTransaction(store.db, "txn_missing_receipt");
    const readiness = getCloseReadiness(store.db);
    expect(readiness.byReasonCode.RECEIPT_NOT_UPLOADED).toBe(1);
  });

  it("catches intentionally discarded stage results", () => {
    const findings = findDiscardedStageResults(["tests/lint-fixtures"]);
    expect(findings.some((finding) => finding.text.includes("parseClassifierResponse"))).toBe(true);
  });
});

function latestRunId(transactionId: string) {
  const run = store.db
    .prepare("SELECT id FROM classification_runs WHERE transaction_id = ? ORDER BY started_at DESC LIMIT 1")
    .get(transactionId) as { id: string } | undefined;
  return run?.id;
}
