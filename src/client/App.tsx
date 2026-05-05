import {
  AlertTriangle,
  CheckCircle2,
  CircleHelp,
  CircleDot,
  ClipboardCheck,
  FileSearch,
  ListRestart,
  Play,
  ReceiptText,
  RefreshCcw,
  Route,
  ShieldCheck,
  UserCheck
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type {
  Alert,
  ClassificationRun,
  CloseReadiness,
  InfoRequest,
  OcrWait,
  ReviewTask,
  RuntimeConfig,
  RunTraceEvent,
  TagSuggestion,
  Transaction
} from "../shared/types";
import "./styles.css";

interface TransactionWithRun extends Transaction {
  latestRun: ClassificationRun | null;
}

interface RunDetail {
  run: ClassificationRun;
  suggestion: TagSuggestion | null;
  trace: RunTraceEvent[];
  controls: Array<{ rule_key: string; outcome: string; reason_code: string; reason: string; precedence: number }>;
  audit: Array<{ action: string; reason_code: string; created_at: string }>;
}

interface QueuePayload {
  reviewTasks: ReviewTask[];
  infoRequests: InfoRequest[];
  ocrWaits: OcrWait[];
}

function App() {
  const [transactions, setTransactions] = useState<TransactionWithRun[]>([]);
  const [queue, setQueue] = useState<QueuePayload>({ reviewTasks: [], infoRequests: [], ocrWaits: [] });
  const [readiness, setReadiness] = useState<CloseReadiness | null>(null);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [runtime, setRuntime] = useState<RuntimeConfig | null>(null);
  const [selectedId, setSelectedId] = useState("txn_software");
  const [runDetail, setRunDetail] = useState<RunDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const selected = useMemo(
    () => transactions.find((transaction) => transaction.id === selectedId) ?? transactions[0],
    [transactions, selectedId]
  );
  const selectedDecision = selected ? decisionSummary(selected, runDetail) : null;
  const needsReviewCount =
    (readiness?.byStatus.needs_review ?? 0) +
    (readiness?.byStatus.escalated ?? 0) +
    (readiness?.byStatus.blocked ?? 0) +
    (readiness?.byStatus.failed_run ?? 0);
  const waitingCount = (readiness?.byStatus.needs_info ?? 0) + (readiness?.byStatus.waiting_for_ocr ?? 0);

  async function refresh(nextSelectedId = selectedId) {
    const [transactionsResponse, queueResponse, readinessResponse, diagnosticsResponse, runtimeResponse] = await Promise.all([
      fetch("/api/transactions"),
      fetch("/api/review-queue"),
      fetch("/api/close-readiness"),
      fetch("/api/diagnostics/runs"),
      fetch("/api/runtime-config")
    ]);
    const nextTransactions = (await transactionsResponse.json()) as TransactionWithRun[];
    setTransactions(nextTransactions);
    setQueue((await queueResponse.json()) as QueuePayload);
    setReadiness((await readinessResponse.json()) as CloseReadiness);
    const diagnostics = (await diagnosticsResponse.json()) as { alerts: Alert[] };
    setAlerts(diagnostics.alerts);
    setRuntime((await runtimeResponse.json()) as RuntimeConfig);
    const activeId = nextSelectedId || nextTransactions[0]?.id;
    if (activeId) {
      setSelectedId(activeId);
      const target = nextTransactions.find((item) => item.id === activeId);
      if (target?.latestRun) {
        const detail = await fetch(`/api/classification-runs/${target.latestRun.id}`).then((response) => response.json());
        setRunDetail(detail);
      } else {
        setRunDetail(null);
      }
    }
  }

  async function refreshAfterBatchItem(nextSelectedId = selectedId) {
    try {
      await refresh(nextSelectedId);
    } catch (error) {
      setActionMessage(`Classified item, but refresh failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  useEffect(() => {
    refresh().catch(console.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function runAction(action: () => Promise<void>) {
    setBusy(true);
    setActionMessage(null);
    try {
      await action();
      await refresh(selectedId);
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function classify(id: string) {
    const response = await fetch(`/api/transactions/${id}/classification-runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idempotency_key: `ui_${id}_${Date.now()}` })
    });
    if (!response.ok) throw new Error(await responseText(response));
  }

  async function runVisibleBatch() {
    const batchId = Date.now();
    let completed = 0;
    for (const [index, transaction] of transactions.entries()) {
      setActionMessage(`Classifying ${index + 1}/${transactions.length}: ${transaction.merchantName}`);
      const response = await fetch(`/api/transactions/${transaction.id}/classification-runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idempotency_key: `ui_batch_${batchId}_${transaction.id}` })
      });
      if (!response.ok) {
        await refreshAfterBatchItem(transaction.id);
        throw new Error(`Stopped at ${index + 1}/${transactions.length} (${transaction.merchantName}): ${await responseText(response)}`);
      }
      completed += 1;
      await refreshAfterBatchItem(transaction.id);
    }
    setActionMessage(`Finished classifying ${completed}/${transactions.length} transactions.`);
  }

  return (
    <main className="shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">Close operations</p>
          <h1>Transaction Auto-Tagging</h1>
        </div>
        <div className="top-actions">
          <RuntimeBadge runtime={runtime} />
          <button className="secondary" disabled={busy} onClick={() => runAction(async () => refresh())}>
            <RefreshCcw size={16} /> Refresh
          </button>
          <button className="secondary" disabled={busy} onClick={() => runAction(async () => fetch("/api/demo/reset", { method: "POST" }).then())}>
            <ListRestart size={16} /> Reset
          </button>
          <button className="primary" disabled={busy || transactions.length === 0} onClick={() => runAction(runVisibleBatch)}>
            <Play size={16} /> {busy ? "Running batch" : "Run all fixtures"}
          </button>
        </div>
      </header>

      {actionMessage && <div className={`action-message ${busy ? "active" : ""}`}>{actionMessage}</div>}

      <section className="metrics" aria-label="Close readiness metrics">
        <Metric icon={<CheckCircle2 />} tone="good" label="Close-ready" value={`${readiness?.closeReadyPercent ?? 0}%`} sub={`${readiness?.closeReady ?? 0}/${readiness?.total ?? 0} transactions`} tooltip="Transactions with a final category and completed audit evidence." />
        <Metric icon={<ShieldCheck />} tone="review" label="Review/escalation" value={`${needsReviewCount}`} sub="finance or controller-owned" tooltip="Transactions that need a finance operator or controller decision." />
        <Metric icon={<ReceiptText />} tone="wait" label="Waiting" value={`${waitingCount}`} sub="employee or OCR-owned" tooltip="Transactions blocked on missing employee context, receipts, or OCR processing." />
        <Metric icon={<AlertTriangle />} tone="bad" label="Alerts" value={`${alerts.length}`} sub="open diagnostics signals" tooltip="System workflow failures such as model, policy, queue, or commit problems." />
      </section>

      <section className={`operator-guide ${runtime?.classifierMode === "openai" && !runtime.openAiKeyConfigured ? "bad" : ""}`}>
        <div>
          <strong>Operator flow</strong>
          <span>Run the batch, open the highest-priority queue item, then clear the blocker shown in the detail panel.</span>
        </div>
        <div>
          <strong>Expected result</strong>
          <span>Routine spend turns close-ready. Missing receipts wait. Risky or policy-blocked spend goes to review or controller escalation.</span>
        </div>
        <div>
          <strong>Classifier mode</strong>
          <span>{runtimeText(runtime)}</span>
        </div>
      </section>

      <section className="workspace">
        <aside className="inbox">
          <div className="section-head">
            <h2>Inbox <InfoTip text="All seeded transactions. Select one to inspect its run, route, controls, and next owner." /></h2>
            <span>{transactions.length}</span>
          </div>
          <div className="transaction-list">
            {transactions.map((transaction) => (
              <button
                key={transaction.id}
                className={`transaction-row ${transaction.id === selected?.id ? "active" : ""}`}
                onClick={() => {
                  setSelectedId(transaction.id);
                  refresh(transaction.id).catch(console.error);
                }}
              >
                <span className={`status-dot ${statusTone(transaction.status)}`} />
                <span>
                  <strong>{transaction.merchantName}</strong>
                  <small>{transaction.employeeName} · {money(transaction.amount, transaction.currency)}</small>
                </span>
                <em>{transaction.latestRun?.reasonCode ?? "not run"}</em>
              </button>
            ))}
          </div>
        </aside>

        <section className="detail">
          {selected ? (
            <>
              <div className="detail-head">
                <div>
                  <p className="eyebrow">{selected.id}</p>
                  <h2>{selected.merchantName}</h2>
                  <p>{selected.employeeName} · {money(selected.amount, selected.currency)} · {selected.transactionDate}</p>
                </div>
                <button className="primary" disabled={busy} onClick={() => runAction(async () => classify(selected.id))}>
                  <Play size={16} /> Classify selected
                </button>
              </div>

              {selectedDecision && (
                <section className={`decision-strip ${selectedDecision.tone}`}>
                  <div>
                    <small>What to do</small>
                    <strong>{selectedDecision.action}</strong>
                  </div>
                  <div>
                    <small>Who owns it</small>
                    <strong>{selectedDecision.owner}</strong>
                  </div>
                  <div>
                    <small>Why</small>
                    <strong>{selectedDecision.detail}</strong>
                    {selectedDecision.code ? <em>Code: {selectedDecision.code}</em> : null}
                  </div>
                </section>
              )}

              <div className="summary-grid">
                <Fact label="State" value={statusCopy(selected.status)} tone={statusTone(selected.status)} tooltip="Where this transaction sits right now." />
                <Fact label="Tag" value={selected.categoryLabel ?? runDetail?.suggestion?.categoryLabel ?? "None yet"} tooltip="The applied tag, or the classifier's proposed tag before review." />
                <Fact label="Receipt" value={receiptCopy(selected.receiptStatus)} tooltip="Whether receipt evidence is ready for close." />
              </div>

              <div className="detail-columns">
                <section className="panel">
                  <div className="section-head">
                    <h3><Route size={16} /> Run trace <InfoTip text="Ordered stage events for this classification run. Errors here explain system failures." /></h3>
                    <span>{runDetail?.trace.length ?? 0} stages</span>
                  </div>
                  <ol className="timeline">
                    {(runDetail?.trace ?? []).map((event) => (
                      <li key={event.id} className={event.status}>
                        <span>{event.stage}</span>
                        <strong>{event.reasonCode ?? event.status}</strong>
                        <small>{event.durationMs}ms</small>
                      </li>
                    ))}
                  </ol>
                </section>

                <section className="panel">
                  <div className="section-head">
                    <h3><ClipboardCheck size={16} /> Controls <InfoTip text="Deterministic checks run after the classifier. The first route result decides the next state." /></h3>
                    <span>{runDetail?.controls.length ?? 0}</span>
                  </div>
                  <div className="controls">
                    {(runDetail?.controls ?? []).map((control) => (
                      <div key={`${control.precedence}-${control.rule_key}`} className={`control ${control.outcome}`}>
                        <span>{control.precedence}</span>
                        <div>
                          <strong>{control.reason_code}</strong>
                          <small>{control.reason}</small>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            </>
          ) : (
            <div className="empty">No transactions loaded.</div>
          )}
        </section>

        <aside className="ops">
          <QueuePanel
            queue={queue}
            transactions={transactions}
            busy={busy}
            onAction={(action) => runAction(action)}
          />
          <section className="panel alerts">
            <div className="section-head">
              <h3><FileSearch size={16} /> Diagnostics <InfoTip text="System alerts created when a workflow stage fails or reconciliation finds a missing owner." /></h3>
              <span>{alerts.length}</span>
            </div>
            {alerts.slice(0, 6).map((alert) => (
              <div key={alert.id} className="alert-row">
                <strong>{alert.trigger}</strong>
                <small>{alert.action}</small>
              </div>
            ))}
          </section>
        </aside>
      </section>
    </main>
  );
}

function QueuePanel({
  queue,
  transactions,
  busy,
  onAction
}: {
  queue: QueuePayload;
  transactions: TransactionWithRun[];
  busy: boolean;
  onAction: (action: () => Promise<void>) => void;
}) {
  const firstInfo = queue.infoRequests[0];
  const firstOcr = queue.ocrWaits[0];
  const firstTask = queue.reviewTasks[0];
  const transactionLabel = (transactionId: string) => {
    const transaction = transactions.find((item) => item.id === transactionId);
    return transaction ? `${transaction.merchantName} · ${money(transaction.amount, transaction.currency)}` : transactionId;
  };
  return (
    <section className="panel queue">
      <div className="section-head">
        <h3><UserCheck size={16} /> Action queue <InfoTip text="Work that must be cleared before these transactions can be close-ready." /></h3>
        <span>{queue.reviewTasks.length + queue.infoRequests.length + queue.ocrWaits.length}</span>
      </div>

      {firstTask && (
        <div className="queue-item">
          <span className="queue-kind">{firstTask.queue === "escalation" ? "Controller review" : "Finance review"}</span>
          <strong>{reasonCopy(firstTask.reasonCode)}</strong>
          <small>{transactionLabel(firstTask.transactionId)}</small>
          <small>{taskOwnerText(firstTask)} · due {shortDate(firstTask.slaDeadline)}</small>
          <div className="button-row">
            {firstTask.queue === "review" ? (
              <button disabled={busy} onClick={() => onAction(async () => fetch(`/api/review-queue/${firstTask.id}/resolve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "approve", actor_id: "reviewer_demo" }) }).then())}>Approve</button>
            ) : (
              <span className="queue-note">Controller action required</span>
            )}
          </div>
        </div>
      )}

      {firstInfo && (
        <div className="queue-item">
          <span className="queue-kind">Employee needed</span>
          <strong>{reasonCopy(firstInfo.reasonCode)}</strong>
          <small>{transactionLabel(firstInfo.transactionId)}</small>
          <small>Owner: Employee · due {shortDate(firstInfo.dueAt)}</small>
          <button disabled={busy} onClick={() => onAction(async () => fetch(`/api/info-requests/${firstInfo.id}/resolve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ business_purpose: "Customer meeting", receipt_status: "processed" }) }).then())}>
            Resolve info
          </button>
        </div>
      )}

      {firstOcr && (
        <div className="queue-item">
          <span className="queue-kind">Receipt scan</span>
          <strong>{reasonCopy("OCR_NOT_READY")}</strong>
          <small>{transactionLabel(firstOcr.transactionId)}</small>
          <small>Owner: OCR worker · due {shortDate(firstOcr.dueAt)}</small>
          <button disabled={busy} onClick={() => onAction(async () => fetch("/api/ocr-events", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ transaction_id: firstOcr.transactionId }) }).then())}>
            Complete OCR
          </button>
        </div>
      )}

      {!firstTask && !firstInfo && !firstOcr && <p className="empty-small">Queue is clear.</p>}
    </section>
  );
}

function taskOwnerText(task: ReviewTask) {
  if (task.assignedTo) return `Assigned to ${task.assignedTo}`;
  return `Owner: ${task.queue === "escalation" ? "Controller" : "Finance operator"}`;
}

function Metric({
  icon,
  tone,
  label,
  value,
  sub,
  tooltip
}: {
  icon: ReactNode;
  tone: string;
  label: string;
  value: string;
  sub: string;
  tooltip: string;
}) {
  return (
    <div className={`metric ${tone}`} title={tooltip}>
      <span>{icon}</span>
      <div>
        <strong>{value}</strong>
        <p>{label} <InfoTip text={tooltip} /></p>
        <small>{sub}</small>
      </div>
    </div>
  );
}

function Fact({ label, value, tone, tooltip }: { label: string; value: string; tone?: string; tooltip?: string }) {
  return (
    <div className={`fact ${tone ?? ""}`} title={tooltip}>
      <small>{label} {tooltip ? <InfoTip text={tooltip} /> : null}</small>
      <strong>{value}</strong>
    </div>
  );
}

function InfoTip({ text }: { text: string }) {
  return (
    <span className="info-tip" title={text} aria-hidden="true">
      <CircleHelp size={13} />
    </span>
  );
}

function RuntimeBadge({ runtime }: { runtime: RuntimeConfig | null }) {
  const mode = runtime?.classifierMode ?? "fake";
  const label = mode === "openai" ? `OpenAI · ${runtime?.classifierModel ?? "model"}` : "Fake classifier";
  const keyWarning = mode === "openai" && runtime && !runtime.openAiKeyConfigured ? " · key missing" : "";
  return (
    <span
      className={`runtime-badge ${mode}`}
      title="Run all fixtures processes the seeded demo transactions through this active classifier mode."
    >
      <CircleDot size={14} />
      Classifier: {label}{keyWarning}
      <InfoTip text="Fixtures are the seeded transactions. The classifier mode is fake by default unless the API server is restarted with CLASSIFIER_MODE=openai and OPENAI_API_KEY." />
    </span>
  );
}

function runtimeText(runtime: RuntimeConfig | null) {
  if (!runtime) return "Checking server settings.";
  if (runtime.classifierMode === "fake") return "Fake classifier is active. Restart the API after setting CLASSIFIER_MODE=openai in .env.";
  if (!runtime.openAiKeyConfigured) return "OpenAI mode is on, but the API key is missing.";
  return `OpenAI is active with ${runtime.classifierModel}.`;
}

function decisionSummary(transaction: Transaction, runDetail: RunDetail | null) {
  const reason = transaction.closeBlockerReasonCode ?? runDetail?.run.reasonCode ?? null;
  const route = runDetail?.run.finalRoute;
  if (!runDetail) {
    return {
      action: "Classify selected",
      owner: "System",
      detail: "No run has been created for this transaction yet.",
      tone: "neutral",
      code: null
    };
  }
  if (transaction.status === "auto_tagged" || transaction.status === "close_ready") {
    return {
      action: "No open action",
      owner: "Close ops",
      detail: "The transaction has a category and a completed audit trail.",
      tone: "good",
      code: reason
    };
  }
  if (route === "REQUEST_INFO") {
    return {
      action: reason === "RECEIPT_NOT_UPLOADED" ? "Collect receipt" : "Collect business purpose",
      owner: "Employee",
      detail: reasonCopy(reason),
      tone: "wait",
      code: reason
    };
  }
  if (route === "WAIT_FOR_OCR") {
    return {
      action: "Wait for OCR",
      owner: "OCR worker",
      detail: "The receipt exists, but processed OCR evidence is not available yet.",
      tone: "wait",
      code: reason
    };
  }
  if (route === "REVIEW") {
    return {
      action: "Review suggestion",
      owner: "Finance operator",
      detail: reasonCopy(reason),
      tone: "review",
      code: reason
    };
  }
  if (route === "ESCALATE" || route === "BLOCK") {
    return {
      action: route === "BLOCK" ? "Fix policy block" : "Controller review",
      owner: reason === "PERIOD_LOCKED" || reason === "POLICY_HARD_BLOCK" || reason === "TAX_REVIEW_REQUIRED" ? "Controller" : "Finance operator",
      detail: reasonCopy(reason),
      tone: "bad",
      code: reason
    };
  }
  if (transaction.status === "failed_run") {
    return {
      action: "Inspect diagnostics",
      owner: "System operator",
      detail: reasonCopy(reason),
      tone: "bad",
      code: reason
    };
  }
  return {
    action: "Review state",
    owner: "Close ops",
    detail: reasonCopy(reason),
    tone: statusTone(transaction.status),
    code: reason
  };
}

function money(amount: number, currency: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount);
}

function shortDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function labelize(value: string) {
  return value.replaceAll("_", " ");
}

function statusCopy(status: string) {
  const labels: Record<string, string> = {
    new: "Not checked yet",
    run_active: "Checking",
    auto_tagged: "Auto-tagged",
    needs_review: "Needs review",
    needs_info: "Needs info",
    waiting_for_ocr: "Waiting for receipt scan",
    escalated: "Escalated",
    blocked: "Blocked",
    close_ready: "Close-ready",
    failed_run: "System issue"
  };
  return labels[status] ?? labelize(status);
}

function reasonCopy(reason: string | null) {
  if (!reason) return "No blocker yet";
  const labels: Record<string, string> = {
    AUTO_APPLY_ALLOWED: "Everything passed.",
    POLICY_HARD_BLOCK: "Company policy blocks this from closing automatically.",
    TAX_REVIEW_REQUIRED: "Tax review is required before close.",
    PERIOD_LOCKED: "The accounting period is locked.",
    RECEIPT_NOT_UPLOADED: "A required receipt is missing.",
    BUSINESS_PURPOSE_REQUIRED: "The employee needs to add a business purpose.",
    OCR_NOT_READY: "The receipt scan is not ready yet.",
    MERCHANT_WATCHLIST: "This merchant is on a watchlist.",
    DUPLICATE_SUSPECTED: "This may be a duplicate transaction.",
    WEAK_EVIDENCE: "There is not enough evidence to auto-close.",
    LOW_CONFIDENCE: "The classifier was not confident enough.",
    HISTORY_CONFLICT: "Past transactions suggest a different tag.",
    INSUFFICIENT_HISTORY: "There is not enough history for auto-close.",
    HISTORY_UNAVAILABLE: "Historical tag data was unavailable.",
    CATEGORY_NOT_ALLOWED_FOR_DEPARTMENT: "This category is unusual for the employee's department.",
    MODEL_PROVIDER_ERROR: "The classifier provider failed.",
    MODEL_SCHEMA_INVALID: "The classifier returned invalid data.",
    MODEL_PARSE_FAILED: "The classifier response could not be read.",
    POLICY_UNAVAILABLE: "Policy data was unavailable.",
    COA_UNAVAILABLE: "Category data was unavailable.",
    REVIEW_QUEUE_WRITE_FAILED: "The review queue could not be updated.",
    AUDIT_WRITE_FAILED: "The audit log could not be written.",
    UNEXPECTED_SYSTEM_ERROR: "An unexpected system error occurred."
  };
  return labels[reason] ?? labelize(reason);
}

function receiptCopy(status: string) {
  const labels: Record<string, string> = {
    not_required: "Not required",
    not_uploaded: "Missing",
    uploaded_pending_ocr: "Scanning",
    processed: "Ready",
    exception_approved: "Exception approved"
  };
  return labels[status] ?? labelize(status);
}

async function responseText(response: Response) {
  const text = await response.text();
  try {
    const json = JSON.parse(text) as { error?: string; workflowError?: { message?: string; remediation?: string } };
    return json.workflowError?.message ?? json.workflowError?.remediation ?? json.error ?? text;
  } catch {
    return text || `${response.status} ${response.statusText}`;
  }
}

function statusTone(status: string) {
  if (["auto_tagged", "close_ready"].includes(status)) return "good";
  if (["needs_info", "waiting_for_ocr"].includes(status)) return "wait";
  if (["escalated", "blocked", "failed_run"].includes(status)) return "bad";
  if (status === "needs_review") return "review";
  return "neutral";
}

createRoot(document.getElementById("root")!).render(<App />);
