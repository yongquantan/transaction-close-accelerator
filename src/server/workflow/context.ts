import type { StageResult } from "../../shared/types";
import { getTransaction, type Sqlite } from "../db";
import { err, ok, workflowError } from "./result";
import type {
  AccountingPeriod,
  Category,
  Employee,
  HistoricalTransaction,
  Merchant,
  OptionalContext,
  PolicyRule,
  RequiredContext
} from "./types";

type Row = Record<string, unknown>;

export async function loadRequiredContext(db: Sqlite, transactionId: string): StageResult<RequiredContext> {
  const transaction = getTransaction(db, transactionId);
  if (!transaction) {
    return err(
      workflowError({
        stage: "CONTEXT_REQUIRED",
        reasonCode: "EVENT_INVALID",
        severity: "warn",
        owner: "system_operator",
        retryable: false,
        remediation: "Verify the source event and transaction ID.",
        message: `Transaction ${transactionId} does not exist.`
      })
    );
  }

  const merchantRow = db.prepare("SELECT * FROM merchants WHERE id = ?").get(transaction.merchantId) as Row | undefined;
  const employeeRow = db.prepare("SELECT * FROM employees WHERE id = ?").get(transaction.employeeId) as Row | undefined;
  const periodRow = db.prepare("SELECT * FROM accounting_periods WHERE id = ?").get(transaction.accountingPeriodId) as
    | Row
    | undefined;
  const categories = db.prepare("SELECT * FROM categories").all().map(mapCategory);
  const policies = db.prepare("SELECT * FROM policy_rules").all().map(mapPolicy);

  if (!merchantRow || !employeeRow || !periodRow || categories.length === 0) {
    return err(
      workflowError({
        stage: "CONTEXT_REQUIRED",
        reasonCode: "COA_UNAVAILABLE",
        severity: "page",
        owner: "system_operator",
        retryable: true,
        remediation: "Restore required master data before classifying.",
        message: "Required merchant, employee, period, or category context is missing."
      })
    );
  }

  if (policies.length === 0) {
    return err(
      workflowError({
        stage: "CONTEXT_REQUIRED",
        reasonCode: "POLICY_UNAVAILABLE",
        severity: "page",
        owner: "system_operator",
        retryable: true,
        remediation: "Restore spend policy rules before allowing finance review or automation.",
        message: "Policy table is empty."
      })
    );
  }

  return ok({
    transaction,
    merchant: mapMerchant(merchantRow),
    employee: mapEmployee(employeeRow),
    period: mapPeriod(periodRow),
    categories,
    policies
  });
}

export async function loadOptionalContext(db: Sqlite, required: RequiredContext): StageResult<OptionalContext> {
  const history = db
    .prepare(
      `SELECT * FROM historical_transactions
       WHERE merchant_id = ?
       AND employee_department = ?
       AND currency = ?
       ORDER BY transaction_date DESC`
    )
    .all(required.transaction.merchantId, required.employee.department, required.transaction.currency)
    .map(mapHistory);
  const duplicateTransactionIds = (
    db
      .prepare(
        `SELECT id FROM transactions
         WHERE id != ?
         AND merchant_id = ?
         AND amount = ?
         AND currency = ?
         AND transaction_date = ?`
      )
      .all(
        required.transaction.id,
        required.transaction.merchantId,
        required.transaction.amount,
        required.transaction.currency,
        required.transaction.transactionDate
      ) as Array<{ id: string }>
  ).map((row) => row.id);

  const degradedReasonCodes: string[] = [];
  if (history.length === 0) degradedReasonCodes.push("HISTORY_UNAVAILABLE");
  if (required.transaction.receiptStatus === "uploaded_pending_ocr") degradedReasonCodes.push("OCR_NOT_READY");

  return ok({ history, duplicateTransactionIds, degradedReasonCodes });
}

function mapMerchant(row: Row): Merchant {
  return {
    id: String(row.id),
    displayName: String(row.display_name),
    normalizedName: String(row.normalized_name),
    merchantRuleCategoryId: row.merchant_rule_category_id ? String(row.merchant_rule_category_id) : null,
    riskStatus: row.risk_status as Merchant["riskStatus"]
  };
}

function mapEmployee(row: Row): Employee {
  return {
    id: String(row.id),
    displayName: String(row.display_name),
    department: String(row.department),
    role: String(row.role)
  };
}

function mapPeriod(row: Row): AccountingPeriod {
  return {
    id: String(row.id),
    periodStart: String(row.period_start),
    periodEnd: String(row.period_end),
    closeDate: String(row.close_date),
    status: row.status as AccountingPeriod["status"]
  };
}

function mapCategory(row: unknown): Category {
  const item = row as Row;
  return {
    id: String(item.id),
    displayName: String(item.display_name),
    status: item.status as Category["status"],
    allowedDepartments: JSON.parse(String(item.allowed_departments_json)) as string[]
  };
}

function mapPolicy(row: unknown): PolicyRule {
  const item = row as Row;
  return {
    id: String(item.id),
    ruleKey: String(item.rule_key),
    severity: item.severity as PolicyRule["severity"],
    appliesTo: JSON.parse(String(item.applies_to_json)) as Record<string, unknown>,
    remediation: String(item.remediation)
  };
}

function mapHistory(row: unknown): HistoricalTransaction {
  const item = row as Row;
  return {
    id: String(item.id),
    merchantId: String(item.merchant_id),
    employeeDepartment: String(item.employee_department),
    currency: String(item.currency),
    transactionDate: String(item.transaction_date),
    categoryId: String(item.category_id),
    corrected: Boolean(item.corrected)
  };
}
