import type { EvidenceScore, RouteDecision, StageResult, TagSuggestion, Transaction } from "../../shared/types";
import type { Sqlite } from "../db";

export interface Merchant {
  id: string;
  displayName: string;
  normalizedName: string;
  merchantRuleCategoryId: string | null;
  riskStatus: "normal" | "watchlist" | "blocked";
}

export interface Employee {
  id: string;
  displayName: string;
  department: string;
  role: string;
}

export interface AccountingPeriod {
  id: string;
  periodStart: string;
  periodEnd: string;
  closeDate: string;
  status: "open" | "locked";
}

export interface Category {
  id: string;
  displayName: string;
  status: "active" | "inactive";
  allowedDepartments: string[];
}

export interface PolicyRule {
  id: string;
  ruleKey: string;
  severity: "hard" | "soft";
  appliesTo: Record<string, unknown>;
  remediation: string;
}

export interface HistoricalTransaction {
  id: string;
  merchantId: string;
  employeeDepartment: string;
  currency: string;
  transactionDate: string;
  categoryId: string;
  corrected: boolean;
}

export interface RequiredContext {
  transaction: Transaction;
  merchant: Merchant;
  employee: Employee;
  period: AccountingPeriod;
  categories: Category[];
  policies: PolicyRule[];
}

export interface OptionalContext {
  history: HistoricalTransaction[];
  duplicateTransactionIds: string[];
  degradedReasonCodes: string[];
}

export interface ContextPacket {
  required: RequiredContext;
  optional: OptionalContext;
}

export interface RawClassifierResponse {
  contract_version: string;
  transaction_id: string;
  classification_run_id: string;
  suggested_category_id: string;
  suggested_category_label: string;
  model_confidence: number;
  rationale: string;
  evidence: Array<{ type: string; id: string }>;
  missing_information: string[];
  risk_flags: string[];
}

export interface ValidatedSuggestion extends RawClassifierResponse {
  category: Category;
}

export interface WorkflowOptions {
  simulateAuditFailure?: boolean;
  simulateQueueFailure?: boolean;
  simulateUnexpectedStage?: boolean;
  simulateClassifierDelayMs?: number;
  classifierOverride?: RawClassifierResponse;
}

export interface WorkflowDependencies {
  db: Sqlite;
}

export interface WorkflowStages {
  loadRequiredContext: (db: Sqlite, transactionId: string) => StageResult<RequiredContext>;
  loadOptionalContext: (db: Sqlite, required: RequiredContext) => StageResult<OptionalContext>;
  callClassifier: (context: ContextPacket, runId: string, override?: RawClassifierResponse) => StageResult<RawClassifierResponse>;
  parseSuggestion: (
    raw: RawClassifierResponse,
    context: ContextPacket,
    runId: string
  ) => StageResult<ValidatedSuggestion>;
  scoreEvidence: (context: ContextPacket, suggestion: ValidatedSuggestion) => StageResult<EvidenceScore>;
  runControlGate: (
    context: ContextPacket,
    suggestion: ValidatedSuggestion,
    evidence: EvidenceScore,
    runId: string
  ) => StageResult<RouteDecision>;
  routeDecision: (
    db: Sqlite,
    runId: string,
    context: ContextPacket,
    suggestion: TagSuggestion,
    decision: RouteDecision,
    options?: WorkflowOptions
  ) => StageResult<RouteDecision>;
}
