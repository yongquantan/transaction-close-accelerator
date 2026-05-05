import type { Sqlite } from "./db";

const createdAt = "2026-05-02T00:00:00.000Z";

export function seedDatabase(db: Sqlite): void {
  const tx = db.transaction(() => {
    insertMerchants(db);
    insertEmployees(db);
    insertPeriods(db);
    insertCategories(db);
    insertPolicies(db);
    insertTransactions(db);
    insertHistory(db);
  });
  tx();
}

function insertMerchants(db: Sqlite): void {
  const rows = [
    ["merchant_linear", "Linear", "linear", "cat_software_subscriptions", "normal"],
    ["merchant_grab", "Grab", "grab", "cat_local_transit", "normal"],
    ["merchant_air", "Air Star Travel", "air star travel", "cat_travel", "normal"],
    ["merchant_amazon", "Amazon Marketplace", "amazon marketplace", null, "normal"],
    ["merchant_watch", "Night Owl Gifts", "night owl gifts", "cat_meals", "watchlist"],
    ["merchant_new", "NOVA Labs", "nova labs", null, "normal"],
    ["merchant_cafe", "Blue Plate Cafe", "blue plate cafe", "cat_meals", "normal"],
    ["merchant_apple", "Apple Store", "apple store", "cat_hardware", "normal"],
    ["merchant_global", "Global Import Services", "global import services", "cat_tax_review", "normal"],
    ["merchant_ocr", "Receipt Box Travel", "receipt box travel", "cat_travel", "normal"]
  ];
  const stmt = db.prepare(
    `INSERT INTO merchants (id, display_name, normalized_name, merchant_rule_category_id, risk_status)
     VALUES (?, ?, ?, ?, ?)`
  );
  for (const row of rows) stmt.run(...row);
}

function insertEmployees(db: Sqlite): void {
  const rows = [
    ["emp_ava", "Ava Chen", "Engineering", "Engineer", "emp_mgr"],
    ["emp_miles", "Miles Tan", "Sales", "Account Executive", "emp_mgr"],
    ["emp_nora", "Nora Singh", "Finance", "Controller", null],
    ["emp_lee", "Lee Carter", "Operations", "Ops Lead", "emp_mgr"],
    ["emp_mgr", "Mika Rao", "Leadership", "Manager", null]
  ];
  const stmt = db.prepare(
    `INSERT INTO employees (id, display_name, department, role, manager_id)
     VALUES (?, ?, ?, ?, ?)`
  );
  for (const row of rows) stmt.run(...row);
}

function insertPeriods(db: Sqlite): void {
  const rows = [
    ["period_2026_04", "2026-04-01", "2026-04-30", "2026-05-05", "open"],
    ["period_2026_03", "2026-03-01", "2026-03-31", "2026-04-05", "locked"]
  ];
  const stmt = db.prepare(
    `INSERT INTO accounting_periods (id, period_start, period_end, close_date, status)
     VALUES (?, ?, ?, ?, ?)`
  );
  for (const row of rows) stmt.run(...row);
}

function insertCategories(db: Sqlite): void {
  const rows = [
    ["cat_software_subscriptions", "Software Subscriptions", "active", ["Engineering", "Finance", "Operations"]],
    ["cat_local_transit", "Local Transit", "active", ["Sales", "Operations", "Engineering", "Finance"]],
    ["cat_travel", "Travel", "active", ["Sales", "Operations", "Leadership"]],
    ["cat_meals", "Meals", "active", ["Sales", "Operations", "Engineering", "Finance"]],
    ["cat_hardware", "Hardware", "active", ["Engineering", "Operations"]],
    ["cat_office_supplies", "Office Supplies", "active", ["Operations", "Finance", "Engineering"]],
    ["cat_tax_review", "Tax Review", "active", ["Finance"]]
  ];
  const stmt = db.prepare(
    `INSERT INTO categories (id, display_name, status, allowed_departments_json)
     VALUES (?, ?, ?, ?)`
  );
  for (const [id, label, status, departments] of rows) {
    stmt.run(id, label, status, JSON.stringify(departments));
  }
}

function insertPolicies(db: Sqlite): void {
  const rows = [
    ["policy_receipt_threshold", "receipt_required_over_75", "hard", { amountGreaterThan: 75 }, "Collect receipt or approved exception."],
    ["policy_meal_purpose", "business_purpose_required_for_meals_over_100", "hard", { categoryId: "cat_meals", amountGreaterThan: 100 }, "Collect business purpose."],
    ["policy_hardware_approval", "hardware_requires_approval", "hard", { categoryId: "cat_hardware", amountGreaterThan: 500 }, "Controller approval required."],
    ["policy_tax_review", "international_tax_review", "hard", { international: true }, "Controller tax review required."],
    ["policy_software_subscriptions", "software_subscriptions_allowed", "soft", { categoryId: "cat_software_subscriptions" }, "Allowed for recurring SaaS."]
  ];
  const stmt = db.prepare(
    `INSERT INTO policy_rules (id, rule_key, severity, applies_to_json, remediation)
     VALUES (?, ?, ?, ?, ?)`
  );
  for (const [id, key, severity, appliesTo, remediation] of rows) {
    stmt.run(id, key, severity, JSON.stringify(appliesTo), remediation);
  }
}

function insertTransactions(db: Sqlite): void {
  const rows = [
    tx("txn_software", "evt_001", "merchant_linear", 45, "USD", "2026-04-12", "emp_ava", "period_2026_04", "not_required", "AUTO_APPLY", "AUTO_APPLY_ALLOWED"),
    tx("txn_travel", "evt_002", "merchant_grab", 18, "USD", "2026-04-13", "emp_miles", "period_2026_04", "processed", "AUTO_APPLY", "AUTO_APPLY_ALLOWED"),
    tx("txn_ambiguous", "evt_003", "merchant_amazon", 214, "USD", "2026-04-14", "emp_lee", "period_2026_04", "processed", "REVIEW", "HISTORY_CONFLICT"),
    tx("txn_missing_receipt", "evt_004", "merchant_air", 890, "USD", "2026-04-15", "emp_miles", "period_2026_04", "not_uploaded", "REQUEST_INFO", "RECEIPT_NOT_UPLOADED"),
    tx("txn_locked_period", "evt_005", "merchant_linear", 49, "USD", "2026-03-25", "emp_ava", "period_2026_03", "not_required", "ESCALATE", "PERIOD_LOCKED"),
    tx("txn_duplicate_a", "evt_006", "merchant_grab", 32.5, "USD", "2026-04-16", "emp_miles", "period_2026_04", "processed", "ESCALATE", "DUPLICATE_SUSPECTED"),
    tx("txn_duplicate_b", "evt_007", "merchant_grab", 32.5, "USD", "2026-04-16", "emp_miles", "period_2026_04", "processed", "ESCALATE", "DUPLICATE_SUSPECTED"),
    tx("txn_watchlist", "evt_008", "merchant_watch", 68, "USD", "2026-04-17", "emp_lee", "period_2026_04", "processed", "ESCALATE", "MERCHANT_WATCHLIST"),
    tx("txn_new_vendor", "evt_009", "merchant_new", 141, "USD", "2026-04-18", "emp_ava", "period_2026_04", "processed", "REVIEW", "WEAK_EVIDENCE"),
    tx("txn_meal_within", "evt_010", "merchant_cafe", 42, "USD", "2026-04-19", "emp_miles", "period_2026_04", "processed", "AUTO_APPLY", "AUTO_APPLY_ALLOWED"),
    tx("txn_meal_over", "evt_011", "merchant_cafe", 180, "USD", "2026-04-19", "emp_miles", "period_2026_04", "processed", "REQUEST_INFO", "BUSINESS_PURPOSE_REQUIRED"),
    tx("txn_hardware", "evt_012", "merchant_apple", 1299, "USD", "2026-04-20", "emp_ava", "period_2026_04", "processed", "ESCALATE", "POLICY_HARD_BLOCK"),
    tx("txn_international", "evt_013", "merchant_global", 620, "EUR", "2026-04-21", "emp_nora", "period_2026_04", "processed", "ESCALATE", "TAX_REVIEW_REQUIRED"),
    tx("txn_ocr_pending", "evt_014", "merchant_ocr", 210, "USD", "2026-04-22", "emp_miles", "period_2026_04", "uploaded_pending_ocr", "WAIT_FOR_OCR", "OCR_NOT_READY")
  ];
  const stmt = db.prepare(
    `INSERT INTO transactions (
      id, source_event_id, merchant_id, amount, currency, transaction_date, employee_id,
      accounting_period_id, receipt_status, status, active_classification_run_id,
      close_risk_score, version, category_id, close_blocker_reason_code, sla_deadline,
      business_purpose, expected_route, expected_reason_code, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', NULL, 0, 0, NULL, NULL, NULL, NULL, ?, ?, ?, ?)`
  );
  for (const row of rows) stmt.run(...row, createdAt, createdAt);
}

function tx(
  id: string,
  eventId: string,
  merchantId: string,
  amount: number,
  currency: string,
  date: string,
  employeeId: string,
  periodId: string,
  receiptStatus: string,
  expectedRoute: string,
  expectedReason: string
): unknown[] {
  return [id, eventId, merchantId, amount, currency, date, employeeId, periodId, receiptStatus, expectedRoute, expectedReason];
}

function insertHistory(db: Sqlite): void {
  const stmt = db.prepare(
    `INSERT INTO historical_transactions (
      id, merchant_id, employee_department, currency, transaction_date, category_id, corrected
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const rows: Array<[string, string, string, string, string, string, number]> = [];
  for (let i = 1; i <= 6; i += 1) {
    rows.push([`hist_linear_${i}`, "merchant_linear", "Engineering", "USD", `2026-0${i}-03`, "cat_software_subscriptions", 0]);
    rows.push([`hist_cafe_${i}`, "merchant_cafe", "Sales", "USD", `2026-0${i}-04`, "cat_meals", 0]);
    rows.push([`hist_grab_${i}`, "merchant_grab", "Sales", "USD", `2026-0${i}-05`, "cat_local_transit", 0]);
  }
  rows.push(
    ["hist_amazon_1", "merchant_amazon", "Operations", "USD", "2026-01-10", "cat_hardware", 0],
    ["hist_amazon_2", "merchant_amazon", "Operations", "USD", "2026-02-10", "cat_hardware", 0],
    ["hist_amazon_3", "merchant_amazon", "Operations", "USD", "2026-03-10", "cat_hardware", 0],
    ["hist_amazon_4", "merchant_amazon", "Operations", "USD", "2026-03-14", "cat_office_supplies", 0],
    ["hist_amazon_5", "merchant_amazon", "Operations", "USD", "2026-04-10", "cat_office_supplies", 1]
  );
  for (const row of rows) stmt.run(...row);
}
