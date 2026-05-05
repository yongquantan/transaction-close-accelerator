# Transaction Auto-Tagging and Close Acceleration PRD

## 1. Summary

This product is an agent-assisted workflow that classifies card and banking transactions, proposes accounting tags, identifies close-blocking gaps, and routes uncertain or risky cases to human review.

The core promise is not "let an agent close the books." The core promise is:

- routine transactions become close-ready faster;
- ambiguous transactions become visible earlier;
- every automated decision is explainable, reversible while the period is open, and traceable;
- hard financial controls remain deterministic and cannot be overridden by the model.

The MVP demonstrates the loop with mocked transaction, receipt, merchant, chart-of-accounts, policy, and historical-tag data. Real integrations are represented by interfaces and fixtures.

## 2. Mental Model

The system has three layers:

1. **Facts:** immutable source data such as transaction payloads, merchant metadata, receipt/OCR status, employee department, accounting period, and chart-of-accounts state.
2. **Interpretation:** an agent-generated classification suggestion with evidence, confidence, missing information, and risk flags.
3. **Commit:** deterministic controls decide whether the suggestion can be applied, reviewed, blocked, or escalated.

The agent only writes to the interpretation layer. The control gate owns the commit decision.

```mermaid
flowchart TD
    Facts["Facts\ntransaction, receipt, merchant, employee, policies, COA"] --> Context["Context Packet"]
    Context --> Agent["Tagging Agent\nsuggests category + rationale"]
    Agent --> Suggestion["Interpretation\nTagSuggestion"]
    Suggestion --> Gate["Deterministic Control Gate"]
    Gate -->|safe| Commit["Commit\napply tag + audit atomically"]
    Gate -->|unclear| Review["Human Review"]
    Gate -->|missing info| Info["Request Info"]
    Gate -->|hard stop| Escalate["Escalate / Block"]
    Commit --> Trace["Run Trace + Audit"]
    Review --> Trace
    Info --> Trace
    Escalate --> Trace
```

The debuggability unit is a **Classification Run**. Every time the system attempts to classify a transaction, it creates or resumes a run. A run has:

- a stable `classification_run_id`;
- an idempotency key;
- ordered stage events;
- input and output hashes for each stage;
- machine-readable reason codes;
- final route and next action.

If the system pings an operator, the ping must name the run, stage, reason code, owner, and remediation.

## 3. Goals

- Reduce manual tagging volume for finance teams.
- Shorten time from transaction event to close-ready classification.
- Keep reviewers focused on exceptions, not routine matching.
- Give controllers deterministic policy enforcement and auditability.
- Make every failure diagnosable from a run trace.
- Demonstrate a production-safe agentic workflow where the model recommends and deterministic controls decide.

## 4. Non-Goals

- Directly posting journal entries to a production ledger.
- Sending payments or touching payment rails.
- Replacing accountants or finance approvers.
- Building a full accounting system.
- Building real bank, card, ERP, or employee messaging integrations in the MVP.
- Allowing an LLM to override hard-coded controls.

## 5. Target Users

### Finance Operator

Owns transaction review, tagging accuracy, and month-end close readiness. Needs speed, clear next actions, and fast diagnosis when a transaction is stuck.

### Finance Controller

Owns close quality, policy adherence, and audit/compliance posture. Needs deterministic controls, signable rollout thresholds, and evidence for every automated action.

### Employee / Cardholder

May be asked for missing receipts, business purpose, or clarification. Needs clear requests with minimal finance jargon.

### System Operator

Owns workflow reliability. Needs alerts, run traces, stage-level failures, and service health signals.

## 6. Key User Stories

- As a finance operator, I want routine transactions to be tagged automatically so I can focus on exceptions.
- As a finance operator, I want to know exactly why a transaction is not close-ready.
- As a controller, I want hard controls to short-circuit auto-apply before model confidence is considered.
- As a controller, I want every automated tag to include source evidence, rule checks, model version, prompt version, actor identity, and audit event.
- As a system operator, I want every failed run to have a stage, reason code, severity, owner, and remediation.
- As an employee, I want missing-info requests to state exactly what is needed and by when.

## 7. Assumptions

### Production Assumptions

- Transaction events are available from a card or banking data stream.
- Receipt/OCR outputs are optional enrichments. Absence of OCR output does not prove absence of a physical receipt.
- The company has a chart of accounts or category taxonomy.
- Historical transaction tags exist but may contain errors.
- User, department, merchant, accounting-period, and spend-policy metadata are available.
- Secure secret storage and audit-grade persistence are available.

### MVP Assumptions

- Data is mocked and intentionally simplified.
- Integrations are local fixtures or SQLite tables.
- The classifier can be fake/deterministic by default.
- Optional LLM mode must use the same classifier contract and fail-closed paths.

## 8. End-to-End Flow

```mermaid
flowchart TD
    A["Transaction Event"] --> B["Ingest / Normalize"]
    B --> C["Create or Resume Classification Run"]
    C --> D["Load Required Context"]
    D --> E["Load Optional Context"]
    E --> F["Build Context Packet"]
    F --> G["Generate Suggestion"]
    G --> H["Parse + Schema Validate"]
    H --> I["Compute Evidence Score"]
    I --> J["Run Ordered Control Gate"]
    J --> R["Route Decision"]
    R -->|AUTO_APPLY| K["Atomic Commit\nTag + Audit"]
    R -->|REVIEW| L["Create Review Task"]
    R -->|REQUEST_INFO| M["Create Info Request"]
    R -->|ESCALATE| N["Create Escalation"]
    R -->|BLOCK| O["Mark Blocked"]
    R -->|WAIT_FOR_OCR| S["Wait For OCR Event"]
    K --> P["Close Metrics"]
    L --> P
    M --> P
    N --> P
    O --> P
    S --> P
    P --> Q["Run Trace / Diagnostics"]
```

### Stage Contract

Every stage writes a `RUN_TRACE_EVENT`.

| Stage | Success Output | Common Failure Codes |
| --- | --- | --- |
| `INGEST` | normalized transaction | `EVENT_INVALID`, `DUPLICATE_EVENT` |
| `RUN_LOCK` | active run or existing result | `RUN_ALREADY_ACTIVE`, `IDEMPOTENCY_CONFLICT` |
| `CONTEXT_REQUIRED` | required facts loaded | `COA_UNAVAILABLE`, `POLICY_UNAVAILABLE`, `PERIOD_NOT_FOUND` |
| `CONTEXT_OPTIONAL` | optional facts loaded or marked unavailable | `HISTORY_UNAVAILABLE`, `OCR_NOT_READY` |
| `MODEL_CALL` | raw classifier response | `MODEL_TIMEOUT`, `MODEL_PROVIDER_ERROR` |
| `MODEL_PARSE` | validated suggestion | `MODEL_PARSE_FAILED`, `MODEL_SCHEMA_INVALID`, `CATEGORY_ID_INVALID` |
| `EVIDENCE_SCORE` | deterministic evidence score and component breakdown | `HISTORY_UNAVAILABLE`, `WEAK_EVIDENCE`, `HIGH_HISTORY_CORRECTION_RATE` |
| `CONTROL_GATE` | route decision and full control-result list | `PERIOD_LOCKED`, `RECEIPT_NOT_UPLOADED`, `OCR_NOT_READY`, `MERCHANT_WATCHLIST`, `DUPLICATE_SUSPECTED`, `LOW_CONFIDENCE`, `WEAK_EVIDENCE` |
| `COMMIT` | tag and audit committed | `COMMIT_TX_FAILED`, `AUDIT_WRITE_FAILED` |
| `QUEUE` | task or escalation created | `REVIEW_QUEUE_WRITE_FAILED` |

### Typed Error Values

The MVP should use an errors-as-values convention in TypeScript for all expected stage and integration failures. Each workflow stage returns a discriminated `Result`, never a raw `T | Error` union. The orchestrator must handle the error branch before it can access the success payload.

This maps directly to the debuggability goal:

- every expected failure is visible in the function signature;
- every stage failure carries a `stage`, `reason_code`, `severity`, `owner`, `retryable`, and `remediation`;
- library exceptions are caught at the boundary and converted into typed workflow errors;
- discarded error-returning calls are forbidden by lint;
- deterministic business outcomes, such as `RECEIPT_NOT_UPLOADED` or `PERIOD_LOCKED`, are route decisions rather than system errors.

Example shape:

```ts
type StageName =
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

type Result<T, E extends WorkflowError = WorkflowError> =
  | { ok: true; value: T }
  | { ok: false; error: E };

type StageResult<T, E extends WorkflowError = WorkflowError> =
  Promise<Result<T, E>>;

class WorkflowError extends Error {
  constructor(
    readonly stage: StageName,
    readonly reasonCode: string,
    readonly severity: "info" | "warn" | "page",
    readonly owner: "finance_operator" | "controller" | "system_operator",
    readonly retryable: boolean,
    readonly remediation: string,
  ) {
    super(`${stage}: ${reasonCode}`);
  }
}

class ModelParseFailedError extends WorkflowError {}
class AuditWriteFailedError extends WorkflowError {}

type Route =
  | "AUTO_APPLY"
  | "REVIEW"
  | "REQUEST_INFO"
  | "WAIT_FOR_OCR"
  | "ESCALATE"
  | "BLOCK";

type RouteDecision = {
  route: Route;
  terminalReasonCode: string;
  owner: "finance_operator" | "controller" | "system_operator" | "employee" | "ocr_worker";
  controls: ControlResult[];
};
```

Rules:

- expected integration and system failures return typed errors;
- expected control outcomes return `RouteDecision` values;
- stage functions do not throw for known workflow outcomes;
- unknown exceptions are caught at the API boundary and converted to `UNEXPECTED_SYSTEM_ERROR`;
- the run trace writer records every returned `WorkflowError`;
- TypeScript lint must reject unhandled error-value returns.

The enforcement mechanism is part of the MVP, not a nice-to-have. The repo should include a small `no-discarded-stage-result` ESLint rule, or a vetted Result library with equivalent must-handle ergonomics, plus a failing lint fixture that proves these calls cannot be ignored:

```ts
await parseModelResponse(raw); // must fail lint
```

Allowed handling patterns are explicit `if (!result.ok)`, `matchResult(result, handlers)`, or `unwrapOrTrace(result, traceWriter)`.

Implementation note: plain `T | Error` plus `instanceof` narrowing is acceptable for small leaf helpers if paired with a type-aware `no-unhandled-error` lint rule. Stage boundaries use the `Result` envelope because the orchestrator needs one consistent place to attach trace metadata and because route decisions are not errors.

## 9. Product Surface

### 9.1 Transaction Inbox

Displays transactions grouped by operational status:

- Auto-tagged
- Needs review
- Needs info
- Waiting for OCR
- Escalated
- Blocked
- Close-ready
- Failed run

Each row shows:

- Merchant
- Amount
- Date
- Employee / source account
- Suggested category
- Final route
- Current blocker reason code
- SLA deadline
- Days until period close
- Last run status

### 9.2 Review Detail

The reviewer sees:

- Original transaction snapshot
- Receipt status and OCR summary
- Suggested category ID and display name
- Evidence used
- Similar historical transactions and whether they were later corrected
- Control gate results in precedence order
- Run trace timeline
- Actions: Approve, Correct Tag, Request Info, Escalate, Void/Exclude

`Dismiss` is intentionally not an MVP action because it is ambiguous. The explicit alternatives are:

- `Void/Exclude`: transaction should not enter close readiness.
- `Escalate`: controller or policy owner must resolve.
- `Request Info`: employee input is required.

### 9.3 Close Dashboard

Tracks close acceleration:

- Percent close-ready by period.
- Transactions blocked by reason code.
- Transactions waiting on employee context.
- Transactions waiting on OCR completion.
- Transactions breaching SLA.
- Escalations by owner.
- Failed runs by stage.
- Auto-tag correction rate.
- Estimated manual review hours saved.

Manual review hours saved formula:

```text
gross_hours_saved =
  auto_tagged_count * baseline_manual_review_minutes / 60

correction_hours_spent =
  human_corrected_auto_tag_count * baseline_correction_minutes / 60

net_hours_saved =
  gross_hours_saved - correction_hours_spent
```

For the MVP, `baseline_manual_review_minutes = 2.5` and `baseline_correction_minutes = 5.0` are clearly labeled assumptions. Shadow mode should replace these defaults with observed medians before any production rollout claim.

### 9.4 Diagnostics Console

The diagnostics console is the operator-facing debugger for the workflow.

It supports:

- search by `transaction_id`, `classification_run_id`, or `reason_code`;
- timeline view of all run stages;
- linked rerun chains, including `WAIT_FOR_OCR -> ocr_completed -> new classification run`;
- raw input/output snapshots with sensitive fields redacted;
- retry action for safe stages;
- alert history;
- links from close dashboard blockers to exact failing run stage.

## 10. Domain Model

```mermaid
erDiagram
    TRANSACTION ||--o{ CLASSIFICATION_RUN : has
    CLASSIFICATION_RUN ||--o{ RUN_TRACE_EVENT : records
    CLASSIFICATION_RUN ||--o{ TAG_SUGGESTION : produces
    CLASSIFICATION_RUN ||--o{ CONTROL_RESULT : evaluates
    CLASSIFICATION_RUN ||--o{ AUDIT_EVENT : audits
    TRANSACTION ||--o{ REVIEW_TASK : may_create
    TRANSACTION ||--o{ INFO_REQUEST : may_create
    TRANSACTION }o--|| MERCHANT : references
    TRANSACTION }o--|| EMPLOYEE : references
    TRANSACTION }o--|| ACCOUNTING_PERIOD : belongs_to
    TAG_SUGGESTION }o--|| CATEGORY : proposes
    REVIEW_TASK }o--|| USER : assigned_to
    POLICY_RULE ||--o{ CONTROL_RESULT : produces
    TAG_SUGGESTION ||--o{ HUMAN_CORRECTION : may_receive

    TRANSACTION {
      string id
      string source_event_id
      string merchant_id
      decimal amount
      string currency
      date transaction_date
      string employee_id
      string accounting_period_id
      string receipt_status
      string status
      string active_classification_run_id
      float close_risk_score
      int version
    }

    CLASSIFICATION_RUN {
      string id
      string transaction_id
      string idempotency_key
      string status
      string final_route
      string reason_code
      string reclassification_reason
      datetime started_at
      datetime completed_at
    }

    TAG_SUGGESTION {
      string id
      string classification_run_id
      string transaction_id
      string category_id
      float model_confidence
      int evidence_score
      string rationale
      string contract_version
      string model_version
      string prompt_version
      string status
    }

    CONTROL_RESULT {
      string id
      string classification_run_id
      string transaction_id
      string rule_key
      int precedence
      string outcome
      string reason_code
      string reason
    }

    REVIEW_TASK {
      string id
      string transaction_id
      string classification_run_id
      string queue
      string priority
      int priority_score
      string status
      string assigned_to
      datetime created_at
      datetime claimed_at
      datetime resolved_at
      datetime sla_deadline
    }

    AUDIT_EVENT {
      string id
      string transaction_id
      string classification_run_id
      string tag_suggestion_id
      string review_task_id
      string actor_type
      string actor_id
      string action
      string reason_code
      string before_json
      string after_json
      datetime created_at
    }

    RUN_TRACE_EVENT {
      string id
      string classification_run_id
      string stage
      string status
      string reason_code
      int duration_ms
      string input_hash
      string output_hash
      string error_message
      datetime created_at
    }

    MERCHANT {
      string id
      string display_name
      string normalized_name
      string merchant_rule_category_id
      string risk_status
    }

    EMPLOYEE {
      string id
      string display_name
      string department
      string role
      string manager_id
    }

    ACCOUNTING_PERIOD {
      string id
      date period_start
      date period_end
      date close_date
      string status
    }

    CATEGORY {
      string id
      string display_name
      string status
      string allowed_departments_json
    }

    POLICY_RULE {
      string id
      string rule_key
      string severity
      string applies_to_json
      string remediation
    }

    INFO_REQUEST {
      string id
      string transaction_id
      string classification_run_id
      string requested_from_employee_id
      string reason_code
      string status
      datetime created_at
      datetime due_at
      datetime resolved_at
    }

    HUMAN_CORRECTION {
      string id
      string tag_suggestion_id
      string transaction_id
      string corrected_category_id
      string correction_reason
      string corrected_by
      datetime corrected_at
    }

    USER {
      string id
      string display_name
      string role
    }
```

### Receipt Status

Receipt status is not binary.

| Status | Meaning |
| --- | --- |
| `not_required` | policy does not require receipt |
| `not_uploaded` | receipt may exist but is not uploaded |
| `uploaded_pending_ocr` | uploaded, OCR not ready |
| `processed` | OCR text and file metadata available |
| `exception_approved` | controller approved missing receipt exception |

## 11. Execution Invariants

These are non-negotiable implementation rules.

1. **One active run per transaction.** A transaction can have many historical runs, but only one active run. The database enforces this with a partial unique index on active runs plus an optimistic update on `TRANSACTION.version`; every lock acquisition must assert `rowsAffected = 1`.
2. **Idempotent classification.** Repeating the same `classification_run_id` or idempotency key returns the existing result.
3. **Explicit reclassification.** A new run after a completed run requires a reason: `new_receipt`, `ocr_completed`, `employee_info_received`, `policy_changed`, `manual_recheck`, or `correction_feedback`.
4. **Atomic commit.** Auto-tag writes, human corrections, run status updates, active-run pointer clears, and audit events commit in one transaction in the MVP.
5. **Append-only audit.** Audit events are inserted, never updated or deleted.
6. **Hard controls before confidence.** Model confidence is evaluated only after hard blocks and escalations pass.
7. **Independent validation.** The orchestrator invokes the control gate after receiving the agent output. The agent never calls or bypasses the validator.
8. **No silent failure.** Every failed stage writes a trace event with a reason code.
9. **No ambiguous terminal states.** Every non-close-ready state has an owner and next action.
10. **Expected failures are values.** Stage functions return typed error values for expected failures, and callers must exhaustively handle them.
11. **Thrown errors are boundary events.** Unexpected exceptions are caught at the API/orchestrator boundary, converted to `UNEXPECTED_SYSTEM_ERROR`, traced, and routed fail-closed.
12. **Route decisions are not failures.** A transaction routed to `REQUEST_INFO`, `WAIT_FOR_OCR`, `ESCALATE`, or `REVIEW` can be healthy; failed-run metrics only count system or integration failures.
13. **Classifier echoes are validated.** The parser rejects any classifier response whose `classification_run_id` or `transaction_id` does not match the current run.
14. **Optional context is visible.** Optional context may degrade the route rather than fail the run, but it must always be traced and must be reflected in evidence components.

### 11.1 Locking Protocol

For MVP SQLite:

```sql
CREATE UNIQUE INDEX unique_active_run_per_transaction
ON classification_runs(transaction_id)
WHERE status IN ('active', 'waiting_for_info', 'waiting_for_ocr', 'committing');
```

Run creation occurs inside a transaction:

1. read `TRANSACTION.version` and `active_classification_run_id`;
2. return the existing run if the idempotency key matches;
3. insert a new `CLASSIFICATION_RUN(status='active')`;
4. update `TRANSACTION.active_classification_run_id` and increment `version` with `WHERE id = ? AND version = ?`;
5. assert exactly one row updated, otherwise roll back and return `RUN_ALREADY_ACTIVE`.

Run completion, fail-closed routing, and active-run clearing must also be written in one transaction. Startup reconciliation clears stale `active_classification_run_id` values only when the pointed run is terminal and the audit trail is complete.

## 12. Agent Responsibilities

The tagging agent may:

- summarize transaction and receipt context;
- propose a category, project, department, or tax treatment from the allowed list;
- explain evidence behind a suggestion;
- identify missing information;
- draft a cardholder clarification message.

The tagging agent may not:

- apply a tag;
- choose a category outside the allowed category IDs;
- override a locked accounting period;
- create or modify chart-of-accounts categories;
- change policy thresholds;
- mark an item close-ready;
- suppress or delete evidence.

## 13. Control Gate

The control gate is the production-safety layer. It treats the agent suggestion as input, not authority.

The gate is deterministic given an immutable `ContextPacket`, `ValidatedSuggestion`, and `EvidenceScore`. It does not fetch mutable data directly. Context loading and evidence scoring are separate stages so the gate can be unit-tested with a frozen snapshot.

### 13.1 Ordered Precedence

The gate runs in this order. The first terminal outcome wins.

| Precedence | Check | Terminal Route | Reason Codes |
| --- | --- | --- | --- |
| 1 | Event and category validity | `BLOCK` | `EVENT_INVALID`, `CATEGORY_ID_INVALID`, `CATEGORY_INACTIVE` |
| 2 | Accounting period | `ESCALATE` | `PERIOD_LOCKED` |
| 3 | Merchant hard controls | `ESCALATE` | `MERCHANT_BLOCKED`, `MERCHANT_WATCHLIST` |
| 4 | Duplicate detection | `ESCALATE` | `DUPLICATE_SUSPECTED` |
| 5 | Policy hard blocks | `BLOCK` or `ESCALATE` | `POLICY_HARD_BLOCK`, `TAX_REVIEW_REQUIRED` |
| 6 | Required receipt not uploaded or business purpose missing | `REQUEST_INFO` | `RECEIPT_NOT_UPLOADED`, `BUSINESS_PURPOSE_REQUIRED` |
| 7 | Uploaded receipt awaiting OCR required for evidence | `WAIT_FOR_OCR` | `OCR_NOT_READY` |
| 8 | Employee/department/category permission | `REVIEW` | `CATEGORY_NOT_ALLOWED_FOR_DEPARTMENT` |
| 9 | Historical consistency soft check | `REVIEW` | `HISTORY_CONFLICT`, `INSUFFICIENT_HISTORY`, `HISTORY_UNAVAILABLE` |
| 10 | Evidence and confidence threshold | `REVIEW` or `AUTO_APPLY` | `LOW_CONFIDENCE`, `WEAK_EVIDENCE`, `AUTO_APPLY_ALLOWED` |

The first terminal outcome sets `CLASSIFICATION_RUN.final_route` and `reason_code`. All evaluated controls are still persisted to `CONTROL_RESULT`, including lower-precedence secondary signals, so diagnostics can explain what will happen after the first blocker is fixed.

### 13.2 Auto-Apply Requirements

Auto-apply is allowed only if all of these are true:

- no higher-precedence route fired;
- category ID exists, is active, and was present in the allowed category list given to the classifier;
- accounting period is open;
- receipt requirements are satisfied or not required;
- OCR is processed when receipt OCR is required for policy or evidence;
- history context was checked or the transaction is covered by a deterministic merchant rule that does not rely on history;
- `model_confidence >= 0.92`;
- `evidence_score >= 4`;
- amount is at or below the auto-apply amount threshold;
- no duplicate, watchlist, tax-review, or policy-hard-block flag is present;
- audit and tag commit transaction succeeds.

Model confidence alone is never sufficient.

### 13.3 Evidence Score

Evidence score is deterministic and computed outside the model in the `EVIDENCE_SCORE` stage. The stage emits both a numeric score and a component breakdown, for example:

```json
{
  "score": 5,
  "components": [
    {"key": "merchant_rule", "points": 2, "evidence_id": "merchant_linear"},
    {"key": "history", "points": 2, "evidence_id": "history:merchant_linear:eng"},
    {"key": "policy", "points": 1, "evidence_id": "policy_software_subscriptions"}
  ],
  "degraded": false,
  "degraded_reason_codes": []
}
```

| Evidence | Points |
| --- | --- |
| Exact merchant rule maps to category | 2 |
| At least 5 similar historical transactions, >= 80% match category, and <= 10% historical correction rate | 2 |
| Receipt/OCR contains category-supporting keywords | 1 |
| Employee department commonly uses category | 1 |
| Policy explicitly allows category for transaction type | 1 |

For the MVP, "similar historical transactions" means same `merchant_id`, same employee department, same currency, and transaction date within the last 12 months. If fewer than 5 historical examples exist, history does not block the transaction by itself; it withholds evidence points. If history is unavailable entirely, the gate routes would-be auto-apply transactions to `REVIEW` with `HISTORY_UNAVAILABLE` because the conflict check did not run.

Evidence weights are MVP defaults. Shadow mode should report which evidence components drove accepted, rejected, and corrected suggestions so the controller can approve any threshold or weighting changes before automation expands.

## 14. Zero-Tolerance Production Design

### 14.1 Fail Closed

If required context, model inference, parsing, validation, routing, commit, or audit fails, the transaction is not auto-tagged. Required context failures route to controller or system escalation, not ordinary finance review, because reviewers cannot safely approve transactions without policy or chart-of-accounts context.

### 14.2 Atomic State Changes

For MVP:

- SQLite transaction wraps `TAG_SUGGESTION` status update, transaction tag update, `CLASSIFICATION_RUN` status update, `TRANSACTION.active_classification_run_id` clear, and `AUDIT_EVENT` insert.
- Human review resolution uses the same atomic pattern for `HUMAN_CORRECTION`, `TAG_SUGGESTION`, `TRANSACTION`, `REVIEW_TASK`, and `AUDIT_EVENT` updates.
- If audit write fails, tag write rolls back.
- If commit fails before any tag mutation, the run becomes `commit_failed`, active-run ownership is cleared, and the diagnostics console gets a page-severity event.

For production:

- use a database transaction where possible;
- otherwise use an outbox pattern and reconcile unapplied intents before exposing the state as close-ready.

Startup reconciliation checks for:

- tagged transactions with no final audit event;
- terminal runs still referenced by `TRANSACTION.active_classification_run_id`;
- queue-routed runs with no corresponding review, info, OCR-wait, or escalation record;
- commit intents that were written but not applied.

### 14.3 Immutable Audit Trail

Every state transition records:

- transaction ID;
- classification run ID;
- suggestion ID, if applicable;
- review task ID, if applicable;
- source input snapshot hash;
- evidence IDs;
- prompt version;
- model version;
- classifier contract version;
- control results;
- actor type and actor ID;
- before/after JSON;
- timestamp.

### 14.4 Reversibility

Auto-applied tags are reversible while the period is open. Once the period is locked, edits require an adjustment workflow and controller audit event.

### 14.5 Human Review For Ambiguity

Ambiguity is a routing condition, not a system failure. The system should ask a human rather than fabricate certainty.

## 15. State Machine

```mermaid
stateDiagram-v2
    [*] --> New
    New --> RunActive: classify requested
    RunActive --> Suggested: model output valid
    RunActive --> FailedClosed: required stage failed
    Suggested --> AutoTagged: auto_apply_allowed
    Suggested --> NeedsReview: review_required
    Suggested --> NeedsInfo: info_required
    Suggested --> WaitingForOCR: ocr_not_ready
    Suggested --> Blocked: block_required
    Suggested --> Escalated: escalation_required
    NeedsInfo --> RunActive: info_received / employee_info_received
    WaitingForOCR --> RunActive: ocr_completed / ocr_completed
    WaitingForOCR --> Escalated: ocr_sla_breached
    NeedsInfo --> Escalated: sla_breached
    NeedsReview --> HumanApproved
    NeedsReview --> HumanCorrected
    NeedsReview --> Escalated: reviewer_escalates
    Blocked --> Escalated: controller_review_required
    Escalated --> Resolved: controller_resolves
    Escalated --> AdjustmentRequired: locked_period_adjustment
    Escalated --> Voided: legitimate_exclusion
    HumanApproved --> CloseReady
    HumanCorrected --> CloseReady
    AutoTagged --> CloseReady
    Resolved --> CloseReady
    FailedClosed --> NeedsReview: operator_retry_or_review
    FailedClosed --> Escalated: system_owner_required
    CloseReady --> PeriodLocked
```

Close readiness requires:

- valid category/tag;
- required receipt or approved exception;
- no unresolved hard-control violations;
- no unresolved duplicate warning;
- open-period change applied or locked-period adjustment recorded;
- complete audit record for the final decision.

## 16. Close Acceleration Logic

Close acceleration is not just tagging. It is reducing time-to-close-ready before the period deadline.

Each transaction has:

- `accounting_period_id`;
- `period_close_date`;
- `days_until_close`;
- `close_blocker_reason_code`;
- `sla_deadline`;
- `close_risk_score`.

Review task priority is computed from:

```text
priority_score =
  blocker_weight
  + sla_breach_weight
  + days_until_close_weight
  + amount_weight
  + escalation_weight
```

MVP defaults:

| Component | Default |
| --- | --- |
| `blocker_weight` | `ESCALATE=500`, `REQUEST_INFO=400`, `REVIEW=300`, `WAIT_FOR_OCR=250`, `BLOCK=200` |
| `sla_breach_weight` | `300` if breached, else `0` |
| `days_until_close_weight` | `max(0, 30 - days_until_close) * 10` |
| `amount_weight` | `min(100, floor(amount_usd / 100))` |
| `escalation_weight` | `200` for controller-owned items, else `0` |

Tie-breakers are earliest close date, oldest task creation time, then largest amount. This lets the queue prioritize a transaction one day from period close over a similar transaction three weeks away.

## 17. Debuggability And Alerts

### 17.1 Run Trace Example

```json
{
  "classification_run_id": "run_001",
  "transaction_id": "txn_123",
  "final_route": "REQUEST_INFO",
  "reason_code": "RECEIPT_NOT_UPLOADED",
  "stages": [
    {"stage": "INGEST", "status": "ok", "duration_ms": 11},
    {"stage": "RUN_LOCK", "status": "ok", "duration_ms": 5},
    {"stage": "CONTEXT_REQUIRED", "status": "ok", "duration_ms": 28},
    {"stage": "CONTEXT_OPTIONAL", "status": "ok", "duration_ms": 37},
    {"stage": "MODEL_CALL", "status": "ok", "duration_ms": 840},
    {"stage": "MODEL_PARSE", "status": "ok", "duration_ms": 3},
    {"stage": "EVIDENCE_SCORE", "status": "ok", "duration_ms": 7, "output_hash": "hash_evidence_001"},
    {"stage": "CONTROL_GATE", "status": "routed", "reason_code": "RECEIPT_NOT_UPLOADED"},
    {"stage": "QUEUE", "status": "ok", "duration_ms": 14}
  ]
}
```

### 17.2 Alerting Matrix

| Trigger | Severity | Owner | Action |
| --- | --- | --- | --- |
| `AUDIT_WRITE_FAILED` during commit | Page | System operator | investigate persistence; transaction remains unapplied |
| `COMMIT_TX_FAILED` | Page | System operator | inspect DB health and retry safety |
| Hard-control bypass attempted | Page | Controller + system operator | freeze auto-apply, review run |
| `REVIEW_QUEUE_WRITE_FAILED` | Page | System operator | reconcile missing task and restore owner |
| Model malformed output rate > 5% over 15 minutes | Warn | System operator | disable LLM mode, use fake/rules path |
| Review SLA breached | Warn | Finance operator | reprioritize queue |
| NeedsInfo SLA breached | Warn | Finance operator | escalate to controller |
| Optional context unavailable | Info | System operator | continue with lower evidence score |
| Required context unavailable | Page | System operator + controller | fail closed, route to escalation |

Hard-control bypass attempted fires when any of these are observed:

- `COMMIT` is called without a successful `CONTROL_GATE` trace event for the current run;
- `CONTROL_GATE` did not evaluate all higher-precedence controls before `AUTO_APPLY`;
- a committed category ID was not present in the allowed category list supplied to the classifier;
- an API or job attempts to mark close-ready without a final audit event;
- a lower-precedence `AUTO_APPLY_ALLOWED` result appears alongside an unresolved hard-control result.

### 17.3 Diagnosis Questions

For any stuck transaction, the system should answer:

1. Which classification run is authoritative?
2. Which stage failed or routed the transaction?
3. What reason code was emitted?
4. Is the blocker data, model, policy, control, commit, audit, or human SLA?
5. Who owns the next action?
6. Can this stage be retried safely?
7. What changed since the previous run?

### 17.4 Failure And Route Taxonomy

Typed workflow errors are the bridge between code-level failures and product-level diagnosis. Healthy business routing is recorded separately as a `RouteDecision` so failed-run metrics do not mix operational failures with valid accounting outcomes.

| Error Class | Stage | Reason Code | Route | Owner |
| --- | --- | --- | --- | --- |
| `EventInvalidError` | `INGEST` | `EVENT_INVALID` | `BLOCK` | system operator |
| `IdempotencyConflictError` | `RUN_LOCK` | `IDEMPOTENCY_CONFLICT` | return existing only when key + payload hash match; otherwise fail closed | system operator |
| `PolicyUnavailableError` | `CONTEXT_REQUIRED` | `POLICY_UNAVAILABLE` | `ESCALATE` | system operator + controller |
| `ChartOfAccountsUnavailableError` | `CONTEXT_REQUIRED` | `COA_UNAVAILABLE` | `ESCALATE` | system operator + controller |
| `ModelTimeoutError` | `MODEL_CALL` | `MODEL_TIMEOUT` | `REVIEW` | system operator |
| `ModelParseFailedError` | `MODEL_PARSE` | `MODEL_PARSE_FAILED` | `REVIEW` | system operator |
| `EvidenceComputationError` | `EVIDENCE_SCORE` | `WEAK_EVIDENCE` | `REVIEW` | system operator |
| `AuditWriteFailedError` | `COMMIT` | `AUDIT_WRITE_FAILED` | rollback + page | system operator |
| `ReviewQueueWriteFailedError` | `QUEUE` | `REVIEW_QUEUE_WRITE_FAILED` | fail closed + page | system operator |
| `UnexpectedSystemError` | any | `UNEXPECTED_SYSTEM_ERROR` | fail closed + page | system operator |

| Route Decision | Stage | Reason Code | Route | Owner |
| --- | --- | --- | --- | --- |
| `PeriodLockedRoute` | `CONTROL_GATE` | `PERIOD_LOCKED` | `ESCALATE` | controller |
| `ReceiptMissingRoute` | `CONTROL_GATE` | `RECEIPT_NOT_UPLOADED` | `REQUEST_INFO` | employee |
| `OcrNotReadyRoute` | `CONTROL_GATE` | `OCR_NOT_READY` | `WAIT_FOR_OCR` | OCR worker |
| `BusinessPurposeRequiredRoute` | `CONTROL_GATE` | `BUSINESS_PURPOSE_REQUIRED` | `REQUEST_INFO` | employee |
| `DuplicateSuspectedRoute` | `CONTROL_GATE` | `DUPLICATE_SUSPECTED` | `ESCALATE` | finance operator |
| `HistoryUnavailableRoute` | `CONTROL_GATE` | `HISTORY_UNAVAILABLE` | `REVIEW` | finance operator |
| `LowConfidenceRoute` | `CONTROL_GATE` | `LOW_CONFIDENCE` | `REVIEW` | finance operator |

The API should expose the reason code and route, not raw stack traces. Stack traces stay in operator logs.

## 18. MVP Scope

### 18.1 Included

- Mock transaction event loader.
- Mock chart of accounts.
- Mock policy rules.
- Mock receipt/OCR states.
- Mock historical transaction examples.
- Fake classifier by default.
- Optional LLM classifier behind the same contract.
- Deterministic evidence scoring.
- Ordered control gate.
- SQLite-backed run trace and audit log.
- Review queue with assignment and SLA fields.
- Close readiness dashboard.
- Diagnostics console.
- README with run instructions.

### 18.2 Excluded

- Real bank/card APIs.
- Real ERP or accounting ledger writes.
- Real employee messaging.
- Multi-tenant auth.
- Production data warehouse ingestion.
- Payment workflows.
- Training or fine-tuning a model.

## 19. MVP Dataset

The demo includes at least 12 transactions:

1. Clearly taggable software subscription.
2. Clearly taggable travel transaction.
3. Ambiguous merchant with prior history.
4. Missing receipt over threshold.
5. Locked-period transaction.
6. Duplicate-looking transaction.
7. Merchant on watchlist.
8. New vendor with no history.
9. Employee meal within policy.
10. Employee meal over policy.
11. Hardware purchase requiring approval.
12. International transaction requiring tax review.

Each fixture includes expected route and reason code so the prototype can run deterministic checks.

## 20. Service Architecture

```mermaid
flowchart LR
    UI["Web UI"] --> API["Workflow API"]
    API --> Orchestrator["Workflow Orchestrator"]
    Orchestrator --> Store["SQLite Store"]
    Orchestrator --> RequiredContext["load_required_context()"]
    Orchestrator --> OptionalContext["load_optional_context()"]
    RequiredContext --> Store
    OptionalContext --> Store
    Orchestrator --> Classifier["Classifier Interface"]
    Classifier --> Fake["Fake Classifier"]
    Classifier --> OptionalLLM["Optional LLM Classifier"]
    Orchestrator --> Parser["Schema Validator"]
    Orchestrator --> Evidence["Evidence Scorer"]
    Orchestrator --> Gate["Control Gate"]
    Evidence --> Gate
    Gate --> Router["Action Router"]
    Router --> Commit["Atomic Commit"]
    Router --> Queue["Review / Info / Escalation Queues"]
    Commit --> Audit["Audit Events"]
    Queue --> Audit
    Orchestrator --> Trace["Run Trace Writer"]
```

Boundary notes:

- `Workflow Orchestrator` owns stage order, idempotency, locks, and retries.
- `Classifier Interface` returns suggestions only.
- `Schema Validator` rejects malformed model output before controls run.
- `Evidence Scorer` computes deterministic score components from a frozen context snapshot.
- `Control Gate` is deterministic given context, suggestion, and evidence; it does not read mutable storage directly.
- `Action Router` chooses which state mutation to perform.
- `Atomic Commit` writes tag and audit together.
- `Run Trace Writer` records every stage, including failures.
- All stage boundaries return typed `Result` values so the orchestrator cannot ignore expected failures.

## 21. API Sketch

### `POST /api/transactions/ingest`

Loads or simulates transaction events.

Required headers/body:

- `idempotency_key`
- source event payload

Returns:

- transaction ID;
- `created`, `duplicate`, or `invalid`;
- reason code if invalid.

### `POST /api/transactions/:id/classification-runs`

Creates or resumes a classification run.

For the MVP this may execute inline and return the completed run. Production should run it asynchronously.

Required fields:

- `idempotency_key`
- optional `reclassification_reason`

Returns:

- `classification_run_id`;
- run status;
- final route, if complete;
- reason code, if routed or failed.

### `GET /api/classification-runs/:id`

Returns the run, stage trace, suggestion, control results, route, and audit event IDs.

### `GET /api/review-queue`

Returns transactions requiring human action, sorted by priority score.

### `POST /api/review-queue/:taskId/claim`

Claims a task for a reviewer. If already claimed, returns `409` with the current assignee, claim timestamp, and a refreshed next-task suggestion.

### `POST /api/review-queue/:taskId/resolve`

Approves, corrects, requests info, escalates, or voids/excludes a transaction.

Resolution is atomic: correction insert, suggestion status, transaction status/tag, task closure, run transition, and audit event commit together.

### `POST /api/info-requests/:id/resolve`

Records employee-provided business purpose, receipt upload, or missing-receipt explanation.

On success:

- closes the `INFO_REQUEST`;
- writes an audit event;
- creates a new classification run with `reclassification_reason = employee_info_received` or `new_receipt`;
- links the new run to the previous run for diagnostics.

### `POST /api/ocr-events`

Receives mocked OCR completion events.

On success:

- updates receipt status to `processed`;
- creates a new classification run with `reclassification_reason = ocr_completed`;
- resolves any `WAIT_FOR_OCR` blocker linked to the transaction.

### `GET /api/close-readiness`

Returns period-level readiness metrics and blocker counts by reason code.

### `GET /api/diagnostics/runs`

Searches run traces by transaction, stage, status, reason code, or alert severity.

## 22. Classifier Contract

The classifier must return category IDs, not free-form category names.

```json
{
  "contract_version": "1.0",
  "transaction_id": "txn_123",
  "classification_run_id": "run_001",
  "suggested_category_id": "cat_software_subscriptions",
  "suggested_category_label": "Software Subscriptions",
  "model_confidence": 0.94,
  "rationale": "Merchant is a known SaaS vendor and prior transactions from this department were tagged as Software Subscriptions.",
  "evidence": [
    {"type": "merchant_profile", "id": "merchant_linear"},
    {"type": "historical_transaction", "id": "txn_045"},
    {"type": "policy_rule", "id": "policy_software_subscriptions"}
  ],
  "missing_information": [],
  "risk_flags": []
}
```

Malformed output handling:

- invalid JSON -> `MODEL_PARSE_FAILED`;
- missing required field -> `MODEL_SCHEMA_INVALID`;
- `classification_run_id` or `transaction_id` does not match the active run -> `MODEL_SCHEMA_INVALID`;
- category ID not in allowed list -> `CATEGORY_ID_INVALID`;
- confidence outside `[0, 1]` -> `MODEL_SCHEMA_INVALID`;
- evidence references not resolvable -> `WEAK_EVIDENCE`.

All malformed outputs route fail-closed and write trace events.

## 23. Prompting Strategy

The model receives a constrained context packet:

- normalized transaction fields;
- merchant profile;
- employee department and role;
- open accounting period metadata;
- allowed category IDs and labels only;
- relevant policies only;
- similar historical transactions and correction status;
- receipt/OCR summary if available.

Free-form prose is permitted only inside `rationale`.

The prompt tells the model:

- choose exactly one category ID from the allowed list;
- do not invent categories;
- return structured JSON only;
- say what information is missing when confidence is low.

## 24. Evaluation Metrics

### Product Metrics

- Auto-tag rate.
- Human correction rate.
- Average time from transaction event to close-ready.
- Number of unresolved close blockers.
- Review queue aging.
- NeedsInfo SLA breach rate.

### Quality Metrics

- Precision of auto-applied tags.
- Recall of policy violations.
- False auto-apply count.
- Duplicate detection precision.
- Percent of decisions with complete audit records.
- Percent of runs with complete traces.

### Safety Metrics

- Hard-control bypass attempts: target `0`.
- Audit completeness for committed actions: target `100%`.
- Failed-closed run count by reason code.
- Locked-period mutation attempts prevented.
- Suggestions rejected by deterministic validator.
- Malformed model output rate.

## 25. Production Rollout Plan

These thresholds are starting defaults for evaluation. In production, a controller owns final sign-off.

### Phase 1: Shadow Mode

Run classifier and validator without applying tags. Compare candidate suggestions to human decisions.

Measurement rules:

- reviewers do not see model suggestions for the precision sample;
- precision is `(auto_apply_candidates_matching_human_decision) / (all_auto_apply_candidates)`;
- candidate set includes only transactions that would have passed all auto-apply controls in shadow;
- sample must include at least 200 auto-apply candidates or a controller-approved equivalent sample size;
- disagreements are reviewed as calibration cases and tagged with correction reason codes.

Exit criteria:

- Audit logs for `100%` of runs.
- Run traces for `100%` of runs.
- Hard-control bypasses: `0`.
- Candidate auto-apply precision: `>= 95%`.
- Malformed output rate: `< 2%`.

### Phase 2: Assisted Review

Show suggestions in review UI, but require human approval.

Exit criteria:

- Reviewer acceptance rate: `>= 80%` for low-risk categories.
- Median review time reduced by `>= 30%`.
- Correction reason captured for `100%` of corrections.
- No unresolved audit gaps.

### Phase 3: Limited Auto-Apply

Auto-apply only low-risk categories under strict thresholds.

Initial policy:

- amount threshold: `<= 500 USD equivalent`;
- allowed categories: software subscriptions, local transit, meals within policy;
- excluded: travel lodging, hardware, tax-sensitive, international, watchlisted merchants, locked periods.

Exit criteria:

- Auto-apply correction rate: `< 2%`.
- Severe misclassifications: `0`.
- Hard-control bypasses: `0`.
- Controller signs control report.

### Phase 4: Expanded Automation

Expand categories, departments, and amount thresholds only after controller approval.

## 26. Open Questions Before Production

- What is the canonical category taxonomy?
- Which accounting systems eventually receive committed tags?
- Which policies are hard controls versus soft guidance?
- What final amount thresholds are acceptable for auto-apply?
- Who can approve missing receipt exceptions?
- Which jurisdictions require tax review?
- What audit export format is required?
- Who can override an escalation?
- How should corrected historical tags be backfilled?

These are not blockers for the MVP because the MVP uses fixtures and explicit default thresholds.

## 27. Prototype Build Plan

### Chosen MVP Stack

- Frontend: Vite React.
- Backend: Fastify on Node.js with TypeScript.
- Storage: SQLite via a local Node driver.
- Classifier: fake deterministic classifier by default; optional LLM mode behind the same interface.
- Error handling: discriminated `Result<T, WorkflowError>` values with exhaustive handling and no discarded stage results.
- Diagrams/docs: Mermaid in Markdown.

### Day-One MVP Steps

1. Create SQLite schema for transactions, runs, trace events, suggestions, controls, review tasks, info requests, OCR waits, and audit events.
2. Add the active-run unique partial index and optimistic `TRANSACTION.version` lock protocol.
3. Define `Result<T, E>`, typed workflow error classes, route decisions, and reason-code mappings.
4. Add the `no-discarded-stage-result` lint rule or equivalent Result-library guard so error-value returns cannot be discarded silently.
5. Seed mocked transactions, policies, categories, receipts, employees, merchants, periods, and history.
6. Implement `load_required_context()` as `StageResult<RequiredContext>`.
7. Implement `load_optional_context()` as `StageResult<OptionalContext>` where degraded context is explicit.
8. Implement fake classifier fixtures as `StageResult<TagSuggestion>`.
9. Implement classifier schema validation as `StageResult<ValidatedSuggestion>`.
10. Implement deterministic evidence scoring as `StageResult<EvidenceScore>`.
11. Implement ordered control gate as `StageResult<RouteDecision>`.
12. Checkpoint: CLI or API route runs ingest -> context -> fake classifier -> evidence -> gate for all fixtures and prints route/reason codes.
13. Implement action router and atomic auto-apply/review-resolution commits.
14. Implement review, info, OCR wait, and escalation queues.
15. Implement close dashboard.
16. Implement diagnostics run detail.
17. Add tests for the 12 fixture transactions and their expected routes/reason codes.

### Required Test Cases

- duplicate classify call returns existing run;
- high-confidence watchlisted transaction escalates, not auto-applies;
- locked-period transaction escalates;
- missing receipt routes to info request;
- malformed model output fails closed;
- audit write failure rolls back tag write;
- human correction write is atomic with audit event;
- classifier response with mismatched `classification_run_id` is rejected;
- typed stage errors write trace events and route fail-closed;
- unexpected thrown exception converts to `UNEXPECTED_SYSTEM_ERROR`;
- lint/test catches an intentionally discarded error-value return;
- OCR pending routes to `WAIT_FOR_OCR` and OCR completion triggers reclassification;
- employee info response triggers reclassification with a stored reason;
- NeedsInfo SLA breach escalates;
- Escalated transaction can resolve to CloseReady through controller action;
- concurrent classification requests preserve one active classification run per transaction;
- queue write failure pages and appears in diagnostics reconciliation;
- close dashboard links blocker count to exact reason-coded runs.

## 28. Evaluation Artifact Boundaries

The prototype is intentionally not a production drop-in. Real integrations, proprietary data mappings, final production prompts, final thresholds, and accounting-system write paths remain abstracted behind interfaces.

The submission should demonstrate:

- clear control boundaries;
- a debuggable run trace;
- deterministic safety gates;
- human-in-the-loop exception handling;
- a buildable MVP that proves the core loop.
