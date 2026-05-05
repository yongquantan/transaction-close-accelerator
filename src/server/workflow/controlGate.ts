import type { ControlResult, EvidenceScore, RouteDecision, Route, StageResult } from "../../shared/types";
import { ok } from "./result";
import { newId } from "./id";
import { summarizeHistory } from "./evidence";
import type { ContextPacket, ValidatedSuggestion } from "./types";

export async function runControlGate(
  context: ContextPacket,
  suggestion: ValidatedSuggestion,
  evidence: EvidenceScore,
  runId: string
): StageResult<RouteDecision> {
  const controls: ControlResult[] = [];
  const tx = context.required.transaction;
  const { merchant, period, employee } = context.required;

  const add = (
    precedence: number,
    ruleKey: string,
    outcome: ControlResult["outcome"],
    reasonCode: string,
    reason: string
  ) => {
    controls.push({
      id: newId("ctrl"),
      classificationRunId: runId,
      transactionId: tx.id,
      ruleKey,
      precedence,
      outcome,
      reasonCode,
      reason
    });
  };

  let terminal: { route: Route; reasonCode: string; owner: RouteDecision["owner"] } | null = null;
  const route = (routeName: Route, reasonCode: string, owner: RouteDecision["owner"]) => {
    terminal ??= { route: routeName, reasonCode, owner };
  };

  if (suggestion.category.status !== "active") {
    add(1, "category_active", "route", "CATEGORY_INACTIVE", "Suggested category is inactive.");
    route("BLOCK", "CATEGORY_INACTIVE", "system_operator");
  } else {
    add(1, "category_active", "pass", "CATEGORY_ACTIVE", "Suggested category is active.");
  }

  if (period.status === "locked") {
    add(2, "accounting_period_open", "route", "PERIOD_LOCKED", "Accounting period is locked.");
    route("ESCALATE", "PERIOD_LOCKED", "controller");
  } else {
    add(2, "accounting_period_open", "pass", "PERIOD_OPEN", "Accounting period is open.");
  }

  if (merchant.riskStatus === "blocked") {
    add(3, "merchant_risk", "route", "MERCHANT_BLOCKED", "Merchant is blocked.");
    route("ESCALATE", "MERCHANT_BLOCKED", "controller");
  } else if (merchant.riskStatus === "watchlist") {
    add(3, "merchant_risk", "route", "MERCHANT_WATCHLIST", "Merchant requires review.");
    route("ESCALATE", "MERCHANT_WATCHLIST", "finance_operator");
  } else {
    add(3, "merchant_risk", "pass", "MERCHANT_ALLOWED", "Merchant is not watchlisted.");
  }

  if (context.optional.duplicateTransactionIds.length > 0) {
    add(4, "duplicate_detection", "route", "DUPLICATE_SUSPECTED", "A same-day same-merchant transaction matches amount and currency.");
    route("ESCALATE", "DUPLICATE_SUSPECTED", "finance_operator");
  } else {
    add(4, "duplicate_detection", "pass", "NO_DUPLICATE", "No duplicate candidate found.");
  }

  if (tx.currency !== "USD" || suggestion.suggested_category_id === "cat_tax_review") {
    add(5, "tax_review", "route", "TAX_REVIEW_REQUIRED", "International or tax-sensitive transaction requires controller review.");
    route("ESCALATE", "TAX_REVIEW_REQUIRED", "controller");
  } else if (suggestion.suggested_category_id === "cat_hardware" && tx.amount > 500) {
    add(5, "hardware_approval", "route", "POLICY_HARD_BLOCK", "Hardware purchase exceeds approval threshold.");
    route("ESCALATE", "POLICY_HARD_BLOCK", "controller");
  } else {
    add(5, "policy_hard_blocks", "pass", "NO_POLICY_HARD_BLOCK", "No hard policy block fired.");
  }

  if (requiresReceipt(tx.amount) && tx.receiptStatus === "not_uploaded") {
    add(6, "receipt_required", "route", "RECEIPT_NOT_UPLOADED", "Receipt is required and not uploaded.");
    route("REQUEST_INFO", "RECEIPT_NOT_UPLOADED", "employee");
  } else if (suggestion.suggested_category_id === "cat_meals" && tx.amount > 100 && !tx.businessPurpose) {
    add(6, "business_purpose", "route", "BUSINESS_PURPOSE_REQUIRED", "Business purpose is required for meal over threshold.");
    route("REQUEST_INFO", "BUSINESS_PURPOSE_REQUIRED", "employee");
  } else {
    add(6, "receipt_and_purpose", "pass", "RECEIPT_REQUIREMENTS_SATISFIED", "Receipt and purpose requirements are satisfied or not required.");
  }

  if (requiresReceipt(tx.amount) && tx.receiptStatus === "uploaded_pending_ocr") {
    add(7, "ocr_ready", "route", "OCR_NOT_READY", "Receipt was uploaded but OCR is not ready.");
    route("WAIT_FOR_OCR", "OCR_NOT_READY", "ocr_worker");
  } else {
    add(7, "ocr_ready", "pass", "OCR_READY_OR_NOT_REQUIRED", "OCR is ready or not required.");
  }

  if (!suggestion.category.allowedDepartments.includes(employee.department)) {
    add(8, "department_category_permission", "route", "CATEGORY_NOT_ALLOWED_FOR_DEPARTMENT", "Department is not allowed to use suggested category.");
    route("REVIEW", "CATEGORY_NOT_ALLOWED_FOR_DEPARTMENT", "finance_operator");
  } else {
    add(8, "department_category_permission", "pass", "CATEGORY_ALLOWED_FOR_DEPARTMENT", "Department may use suggested category.");
  }

  const historySummary = summarizeHistory(context.optional.history, suggestion.suggested_category_id);
  if (historySummary.total >= 5 && historySummary.matchRate < 0.8) {
    add(9, "historical_consistency", "route", "HISTORY_CONFLICT", "Historical pattern conflicts with suggested category.");
    route("REVIEW", "HISTORY_CONFLICT", "finance_operator");
  } else if (context.optional.degradedReasonCodes.includes("HISTORY_UNAVAILABLE") && evidence.score >= 4) {
    add(9, "historical_consistency", "route", "HISTORY_UNAVAILABLE", "History unavailable for a would-be auto-apply transaction.");
    route("REVIEW", "HISTORY_UNAVAILABLE", "finance_operator");
  } else {
    add(9, "historical_consistency", "pass", "HISTORY_OK", "Historical context does not conflict.");
  }

  if (suggestion.model_confidence < 0.92) {
    add(10, "model_confidence", "route", "LOW_CONFIDENCE", "Model confidence is below auto-apply threshold.");
    route("REVIEW", "LOW_CONFIDENCE", "finance_operator");
  } else if (evidence.score < 4) {
    add(10, "evidence_threshold", "route", "WEAK_EVIDENCE", "Evidence score is below auto-apply threshold.");
    route("REVIEW", "WEAK_EVIDENCE", "finance_operator");
  } else {
    add(10, "auto_apply_threshold", "pass", "AUTO_APPLY_ALLOWED", "All controls passed with sufficient confidence and evidence.");
  }

  const final = terminal ?? { route: "AUTO_APPLY" as const, reasonCode: "AUTO_APPLY_ALLOWED", owner: "system_operator" as const };
  return ok({
    route: final.route,
    terminalReasonCode: final.reasonCode,
    owner: final.owner,
    controls
  });
}

function requiresReceipt(amount: number): boolean {
  return amount > 75;
}
