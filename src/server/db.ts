import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import type {
  Alert,
  ClassificationRun,
  CloseReadiness,
  InfoRequest,
  OcrWait,
  ReviewTask,
  RunTraceEvent,
  TagSuggestion,
  Transaction
} from "../shared/types";
import { seedDatabase } from "./fixtures";

export type Sqlite = Database.Database;

export interface AppStore {
  db: Sqlite;
  close: () => void;
}

export function createStore(databasePath = ":memory:", seed = true): AppStore {
  if (databasePath !== ":memory:") {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  }
  const db = new Database(databasePath);
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  migrate(db);
  if (seed && isEmpty(db)) {
    seedDatabase(db);
  }
  return {
    db,
    close: () => db.close()
  };
}

export function resetStore(db: Sqlite): void {
  const tables = [
    "alerts",
    "audit_events",
    "human_corrections",
    "ocr_waits",
    "info_requests",
    "review_tasks",
    "control_results",
    "tag_suggestions",
    "run_trace_events",
    "classification_runs",
    "historical_transactions",
    "transactions",
    "policy_rules",
    "categories",
    "accounting_periods",
    "employees",
    "merchants"
  ];
  const tx = db.transaction(() => {
    db.pragma("foreign_keys = OFF");
    for (const table of tables) db.prepare(`DELETE FROM ${table}`).run();
    db.pragma("foreign_keys = ON");
  });
  tx();
  seedDatabase(db);
}

function isEmpty(db: Sqlite): boolean {
  const row = db.prepare("SELECT COUNT(*) as count FROM transactions").get() as { count: number };
  return row.count === 0;
}

function migrate(db: Sqlite): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS merchants (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      normalized_name TEXT NOT NULL,
      merchant_rule_category_id TEXT,
      risk_status TEXT NOT NULL DEFAULT 'normal'
    );

    CREATE TABLE IF NOT EXISTS employees (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      department TEXT NOT NULL,
      role TEXT NOT NULL,
      manager_id TEXT
    );

    CREATE TABLE IF NOT EXISTS accounting_periods (
      id TEXT PRIMARY KEY,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      close_date TEXT NOT NULL,
      status TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      status TEXT NOT NULL,
      allowed_departments_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS policy_rules (
      id TEXT PRIMARY KEY,
      rule_key TEXT NOT NULL,
      severity TEXT NOT NULL,
      applies_to_json TEXT NOT NULL,
      remediation TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      source_event_id TEXT NOT NULL UNIQUE,
      merchant_id TEXT NOT NULL REFERENCES merchants(id),
      amount REAL NOT NULL,
      currency TEXT NOT NULL,
      transaction_date TEXT NOT NULL,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      accounting_period_id TEXT NOT NULL REFERENCES accounting_periods(id),
      receipt_status TEXT NOT NULL,
      status TEXT NOT NULL,
      active_classification_run_id TEXT,
      close_risk_score REAL NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 0,
      category_id TEXT REFERENCES categories(id),
      close_blocker_reason_code TEXT,
      sla_deadline TEXT,
      business_purpose TEXT,
      expected_route TEXT NOT NULL,
      expected_reason_code TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS historical_transactions (
      id TEXT PRIMARY KEY,
      merchant_id TEXT NOT NULL REFERENCES merchants(id),
      employee_department TEXT NOT NULL,
      currency TEXT NOT NULL,
      transaction_date TEXT NOT NULL,
      category_id TEXT NOT NULL REFERENCES categories(id),
      corrected INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS classification_runs (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL REFERENCES transactions(id),
      idempotency_key TEXT NOT NULL,
      status TEXT NOT NULL,
      final_route TEXT,
      reason_code TEXT,
      reclassification_reason TEXT,
      previous_run_id TEXT,
      started_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS unique_active_run_per_transaction
    ON classification_runs(transaction_id)
    WHERE status IN ('active', 'waiting_for_info', 'waiting_for_ocr', 'committing');

    CREATE TABLE IF NOT EXISTS run_trace_events (
      id TEXT PRIMARY KEY,
      classification_run_id TEXT NOT NULL REFERENCES classification_runs(id),
      stage TEXT NOT NULL,
      status TEXT NOT NULL,
      reason_code TEXT,
      duration_ms INTEGER NOT NULL,
      input_hash TEXT,
      output_hash TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tag_suggestions (
      id TEXT PRIMARY KEY,
      classification_run_id TEXT NOT NULL REFERENCES classification_runs(id),
      transaction_id TEXT NOT NULL REFERENCES transactions(id),
      category_id TEXT NOT NULL REFERENCES categories(id),
      category_label TEXT NOT NULL,
      model_confidence REAL NOT NULL,
      evidence_score INTEGER NOT NULL,
      rationale TEXT NOT NULL,
      contract_version TEXT NOT NULL,
      model_version TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      status TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS control_results (
      id TEXT PRIMARY KEY,
      classification_run_id TEXT NOT NULL REFERENCES classification_runs(id),
      transaction_id TEXT NOT NULL REFERENCES transactions(id),
      rule_key TEXT NOT NULL,
      precedence INTEGER NOT NULL,
      outcome TEXT NOT NULL,
      reason_code TEXT NOT NULL,
      reason TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS review_tasks (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL REFERENCES transactions(id),
      classification_run_id TEXT NOT NULL REFERENCES classification_runs(id),
      queue TEXT NOT NULL,
      priority TEXT NOT NULL,
      priority_score INTEGER NOT NULL,
      status TEXT NOT NULL,
      assigned_to TEXT,
      created_at TEXT NOT NULL,
      claimed_at TEXT,
      resolved_at TEXT,
      sla_deadline TEXT NOT NULL,
      reason_code TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS info_requests (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL REFERENCES transactions(id),
      classification_run_id TEXT NOT NULL REFERENCES classification_runs(id),
      requested_from_employee_id TEXT NOT NULL REFERENCES employees(id),
      reason_code TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      due_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS ocr_waits (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL REFERENCES transactions(id),
      classification_run_id TEXT NOT NULL REFERENCES classification_runs(id),
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      due_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS human_corrections (
      id TEXT PRIMARY KEY,
      tag_suggestion_id TEXT,
      transaction_id TEXT NOT NULL REFERENCES transactions(id),
      corrected_category_id TEXT NOT NULL REFERENCES categories(id),
      correction_reason TEXT NOT NULL,
      corrected_by TEXT NOT NULL,
      corrected_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY,
      transaction_id TEXT,
      classification_run_id TEXT,
      tag_suggestion_id TEXT,
      review_task_id TEXT,
      actor_type TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      reason_code TEXT NOT NULL,
      before_json TEXT,
      after_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY,
      classification_run_id TEXT,
      transaction_id TEXT,
      trigger TEXT NOT NULL,
      severity TEXT NOT NULL,
      owner TEXT NOT NULL,
      action TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );
  `);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function daysFromNow(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString();
}

export function getTransaction(db: Sqlite, id: string): Transaction | null {
  const row = db
    .prepare(
      `SELECT t.*, m.display_name as merchant_name, e.display_name as employee_name, c.display_name as category_label
       FROM transactions t
       JOIN merchants m ON m.id = t.merchant_id
       JOIN employees e ON e.id = t.employee_id
       LEFT JOIN categories c ON c.id = t.category_id
       WHERE t.id = ?`
    )
    .get(id);
  return row ? mapTransaction(row as Row) : null;
}

export function listTransactions(db: Sqlite): Transaction[] {
  return db
    .prepare(
      `SELECT t.*, m.display_name as merchant_name, e.display_name as employee_name, c.display_name as category_label
       FROM transactions t
       JOIN merchants m ON m.id = t.merchant_id
       JOIN employees e ON e.id = t.employee_id
       LEFT JOIN categories c ON c.id = t.category_id
       ORDER BY t.transaction_date DESC, t.id`
    )
    .all()
    .map((row) => mapTransaction(row as Row));
}

export function getRun(db: Sqlite, id: string): ClassificationRun | null {
  const row = db.prepare("SELECT * FROM classification_runs WHERE id = ?").get(id);
  return row ? mapRun(row as Row) : null;
}

export function getLatestRunForTransaction(db: Sqlite, transactionId: string): ClassificationRun | null {
  const row = db
    .prepare("SELECT * FROM classification_runs WHERE transaction_id = ? ORDER BY started_at DESC LIMIT 1")
    .get(transactionId);
  return row ? mapRun(row as Row) : null;
}

export function getSuggestionForRun(db: Sqlite, runId: string): TagSuggestion | null {
  const row = db.prepare("SELECT * FROM tag_suggestions WHERE classification_run_id = ?").get(runId);
  return row ? mapSuggestion(row as Row) : null;
}

export function listTrace(db: Sqlite, runId: string): RunTraceEvent[] {
  return db
    .prepare("SELECT * FROM run_trace_events WHERE classification_run_id = ? ORDER BY created_at, rowid")
    .all(runId)
    .map((row) => mapTrace(row as Row));
}

export function listControls(db: Sqlite, runId: string) {
  return db
    .prepare("SELECT * FROM control_results WHERE classification_run_id = ? ORDER BY precedence")
    .all(runId);
}

export function listAudit(db: Sqlite, runId: string) {
  return db
    .prepare("SELECT * FROM audit_events WHERE classification_run_id = ? ORDER BY created_at")
    .all(runId);
}

export function listAlerts(db: Sqlite): Alert[] {
  return db
    .prepare("SELECT * FROM alerts ORDER BY created_at DESC")
    .all()
    .map((row) => mapAlert(row as Row));
}

export function listReviewQueue(db: Sqlite): ReviewTask[] {
  return db
    .prepare("SELECT * FROM review_tasks WHERE status != 'resolved' ORDER BY priority_score DESC, created_at ASC")
    .all()
    .map((row) => mapReviewTask(row as Row));
}

export function listInfoRequests(db: Sqlite): InfoRequest[] {
  return db
    .prepare("SELECT * FROM info_requests WHERE status != 'resolved' ORDER BY due_at ASC")
    .all()
    .map((row) => mapInfoRequest(row as Row));
}

export function listOcrWaits(db: Sqlite): OcrWait[] {
  return db
    .prepare("SELECT * FROM ocr_waits WHERE status != 'resolved' ORDER BY due_at ASC")
    .all()
    .map((row) => mapOcrWait(row as Row));
}

export function getCloseReadiness(db: Sqlite): CloseReadiness {
  const transactions = listTransactions(db);
  const byStatus: Record<string, number> = {};
  const byReasonCode: Record<string, number> = {};
  for (const transaction of transactions) {
    byStatus[transaction.status] = (byStatus[transaction.status] ?? 0) + 1;
    if (transaction.closeBlockerReasonCode) {
      byReasonCode[transaction.closeBlockerReasonCode] = (byReasonCode[transaction.closeBlockerReasonCode] ?? 0) + 1;
    }
  }
  const closeReady = transactions.filter((item) => item.status === "close_ready" || item.status === "auto_tagged").length;
  const autoTaggedCount = transactions.filter((item) => item.status === "auto_tagged" || item.status === "close_ready").length;
  const correctedCount = db.prepare("SELECT COUNT(*) as count FROM human_corrections").get() as { count: number };
  return {
    total: transactions.length,
    closeReady,
    closeReadyPercent: transactions.length ? Math.round((closeReady / transactions.length) * 100) : 0,
    byStatus,
    byReasonCode,
    queueAging: getQueueAging(db),
    netHoursSaved: Number(((autoTaggedCount * 2.5 - correctedCount.count * 5) / 60).toFixed(2))
  };
}

function getQueueAging(db: Sqlite): Array<{ queue: string; oldestMinutes: number; count: number }> {
  const rows = db
    .prepare(
      `SELECT queue, MIN(created_at) as oldest, COUNT(*) as count
       FROM review_tasks
       WHERE status != 'resolved'
       GROUP BY queue`
    )
    .all() as Array<{ queue: string; oldest: string; count: number }>;
  return rows.map((row) => ({
    queue: row.queue,
    oldestMinutes: Math.max(0, Math.round((Date.now() - new Date(row.oldest).getTime()) / 60000)),
    count: row.count
  }));
}

type Row = Record<string, unknown>;

function mapTransaction(row: Row): Transaction {
  return {
    id: String(row.id),
    sourceEventId: String(row.source_event_id),
    merchantId: String(row.merchant_id),
    merchantName: row.merchant_name ? String(row.merchant_name) : undefined,
    amount: Number(row.amount),
    currency: String(row.currency),
    transactionDate: String(row.transaction_date),
    employeeId: String(row.employee_id),
    employeeName: row.employee_name ? String(row.employee_name) : undefined,
    accountingPeriodId: String(row.accounting_period_id),
    receiptStatus: row.receipt_status as Transaction["receiptStatus"],
    status: row.status as Transaction["status"],
    activeClassificationRunId: row.active_classification_run_id ? String(row.active_classification_run_id) : null,
    closeRiskScore: Number(row.close_risk_score),
    version: Number(row.version),
    categoryId: row.category_id ? String(row.category_id) : null,
    categoryLabel: row.category_label ? String(row.category_label) : null,
    closeBlockerReasonCode: row.close_blocker_reason_code ? String(row.close_blocker_reason_code) : null,
    slaDeadline: row.sla_deadline ? String(row.sla_deadline) : null,
    businessPurpose: row.business_purpose ? String(row.business_purpose) : null
  };
}

function mapRun(row: Row): ClassificationRun {
  return {
    id: String(row.id),
    transactionId: String(row.transaction_id),
    idempotencyKey: String(row.idempotency_key),
    status: String(row.status),
    finalRoute: row.final_route as ClassificationRun["finalRoute"],
    reasonCode: row.reason_code ? String(row.reason_code) : null,
    reclassificationReason: row.reclassification_reason ? String(row.reclassification_reason) : null,
    previousRunId: row.previous_run_id ? String(row.previous_run_id) : null,
    startedAt: String(row.started_at),
    completedAt: row.completed_at ? String(row.completed_at) : null
  };
}

function mapSuggestion(row: Row): TagSuggestion {
  return {
    id: String(row.id),
    classificationRunId: String(row.classification_run_id),
    transactionId: String(row.transaction_id),
    categoryId: String(row.category_id),
    categoryLabel: String(row.category_label),
    modelConfidence: Number(row.model_confidence),
    evidenceScore: Number(row.evidence_score),
    rationale: String(row.rationale),
    contractVersion: String(row.contract_version),
    modelVersion: String(row.model_version),
    promptVersion: String(row.prompt_version),
    status: String(row.status)
  };
}

function mapTrace(row: Row): RunTraceEvent {
  return {
    id: String(row.id),
    classificationRunId: String(row.classification_run_id),
    stage: row.stage as RunTraceEvent["stage"],
    status: row.status as RunTraceEvent["status"],
    reasonCode: row.reason_code ? String(row.reason_code) : null,
    durationMs: Number(row.duration_ms),
    inputHash: row.input_hash ? String(row.input_hash) : null,
    outputHash: row.output_hash ? String(row.output_hash) : null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    createdAt: String(row.created_at)
  };
}

function mapReviewTask(row: Row): ReviewTask {
  return {
    id: String(row.id),
    transactionId: String(row.transaction_id),
    classificationRunId: String(row.classification_run_id),
    queue: row.queue as ReviewTask["queue"],
    priority: String(row.priority),
    priorityScore: Number(row.priority_score),
    status: row.status as ReviewTask["status"],
    assignedTo: row.assigned_to ? String(row.assigned_to) : null,
    createdAt: String(row.created_at),
    claimedAt: row.claimed_at ? String(row.claimed_at) : null,
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
    slaDeadline: String(row.sla_deadline),
    reasonCode: String(row.reason_code)
  };
}

function mapInfoRequest(row: Row): InfoRequest {
  return {
    id: String(row.id),
    transactionId: String(row.transaction_id),
    classificationRunId: String(row.classification_run_id),
    requestedFromEmployeeId: String(row.requested_from_employee_id),
    reasonCode: String(row.reason_code),
    status: row.status as InfoRequest["status"],
    createdAt: String(row.created_at),
    dueAt: String(row.due_at),
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null
  };
}

function mapOcrWait(row: Row): OcrWait {
  return {
    id: String(row.id),
    transactionId: String(row.transaction_id),
    classificationRunId: String(row.classification_run_id),
    status: row.status as OcrWait["status"],
    createdAt: String(row.created_at),
    dueAt: String(row.due_at),
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null
  };
}

function mapAlert(row: Row): Alert {
  return {
    id: String(row.id),
    classificationRunId: row.classification_run_id ? String(row.classification_run_id) : null,
    transactionId: row.transaction_id ? String(row.transaction_id) : null,
    trigger: String(row.trigger),
    severity: row.severity as Alert["severity"],
    owner: row.owner as Alert["owner"],
    action: String(row.action),
    createdAt: String(row.created_at),
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null
  };
}
