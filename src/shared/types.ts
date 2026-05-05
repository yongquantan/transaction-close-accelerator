export type StageName =
  | "INGEST"
  | "RUN_LOCK"
  | "CONTEXT_REQUIRED"
  | "CONTEXT_OPTIONAL"
  | "MODEL_CALL"
  | "MODEL_PARSE"
  | "EVIDENCE_SCORE"
  | "CONTROL_GATE"
  | "COMMIT"
  | "QUEUE";

export type Severity = "info" | "warn" | "page";

export type Owner =
  | "finance_operator"
  | "controller"
  | "system_operator"
  | "employee"
  | "ocr_worker";

export type Route =
  | "AUTO_APPLY"
  | "REVIEW"
  | "REQUEST_INFO"
  | "WAIT_FOR_OCR"
  | "ESCALATE"
  | "BLOCK";

export type TransactionStatus =
  | "new"
  | "run_active"
  | "auto_tagged"
  | "needs_review"
  | "needs_info"
  | "waiting_for_ocr"
  | "escalated"
  | "blocked"
  | "close_ready"
  | "failed_run";

export type ReceiptStatus =
  | "not_required"
  | "not_uploaded"
  | "uploaded_pending_ocr"
  | "processed"
  | "exception_approved";

export type Result<T, E = WorkflowError> =
  | { ok: true; value: T }
  | { ok: false; error: E };

export type StageResult<T> = Promise<Result<T, WorkflowError>>;

export interface WorkflowError {
  kind: "workflow_error";
  stage: StageName;
  reasonCode: string;
  severity: Severity;
  owner: Exclude<Owner, "employee" | "ocr_worker">;
  retryable: boolean;
  remediation: string;
  message: string;
}

export interface RuntimeConfig {
  classifierMode: "fake" | "openai";
  classifierModel: string;
  openAiKeyConfigured: boolean;
}

export interface Transaction {
  id: string;
  sourceEventId: string;
  merchantId: string;
  merchantName?: string;
  amount: number;
  currency: string;
  transactionDate: string;
  employeeId: string;
  employeeName?: string;
  accountingPeriodId: string;
  receiptStatus: ReceiptStatus;
  status: TransactionStatus;
  activeClassificationRunId: string | null;
  closeRiskScore: number;
  version: number;
  categoryId: string | null;
  categoryLabel?: string | null;
  closeBlockerReasonCode: string | null;
  slaDeadline: string | null;
  businessPurpose: string | null;
}

export interface ClassificationRun {
  id: string;
  transactionId: string;
  idempotencyKey: string;
  status: string;
  finalRoute: Route | null;
  reasonCode: string | null;
  reclassificationReason: string | null;
  previousRunId: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface TagSuggestion {
  id: string;
  classificationRunId: string;
  transactionId: string;
  categoryId: string;
  categoryLabel: string;
  modelConfidence: number;
  evidenceScore: number;
  rationale: string;
  contractVersion: string;
  modelVersion: string;
  promptVersion: string;
  status: string;
}

export interface ControlResult {
  id?: string;
  classificationRunId: string;
  transactionId: string;
  ruleKey: string;
  precedence: number;
  outcome: "pass" | "route" | "warn";
  reasonCode: string;
  reason: string;
}

export interface EvidenceComponent {
  key: string;
  points: number;
  evidenceId: string;
}

export interface EvidenceScore {
  score: number;
  components: EvidenceComponent[];
  degraded: boolean;
  degradedReasonCodes: string[];
}

export interface RouteDecision {
  route: Route;
  terminalReasonCode: string;
  owner: Owner;
  controls: ControlResult[];
}

export interface RunTraceEvent {
  id: string;
  classificationRunId: string;
  stage: StageName;
  status: "ok" | "error" | "routed";
  reasonCode: string | null;
  durationMs: number;
  inputHash: string | null;
  outputHash: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface ReviewTask {
  id: string;
  transactionId: string;
  classificationRunId: string;
  queue: "review" | "escalation";
  priority: string;
  priorityScore: number;
  status: "open" | "claimed" | "resolved";
  assignedTo: string | null;
  createdAt: string;
  claimedAt: string | null;
  resolvedAt: string | null;
  slaDeadline: string;
  reasonCode: string;
}

export interface InfoRequest {
  id: string;
  transactionId: string;
  classificationRunId: string;
  requestedFromEmployeeId: string;
  reasonCode: string;
  status: "open" | "resolved" | "escalated";
  createdAt: string;
  dueAt: string;
  resolvedAt: string | null;
}

export interface OcrWait {
  id: string;
  transactionId: string;
  classificationRunId: string;
  status: "open" | "resolved" | "escalated";
  createdAt: string;
  dueAt: string;
  resolvedAt: string | null;
}

export interface Alert {
  id: string;
  classificationRunId: string | null;
  transactionId: string | null;
  trigger: string;
  severity: Severity;
  owner: Owner;
  action: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface CloseReadiness {
  total: number;
  closeReady: number;
  closeReadyPercent: number;
  byStatus: Record<string, number>;
  byReasonCode: Record<string, number>;
  queueAging: Array<{ queue: string; oldestMinutes: number; count: number }>;
  netHoursSaved: number;
}
