# Reap Submission Guide

## Chosen Workflow

Transaction auto-tagging and close acceleration.

The MVP demonstrates an agent-assisted finance workflow where a classifier proposes accounting tags, deterministic controls decide whether the transaction can become close-ready, and every run is traceable by stage, reason code, owner, and next action.

## Deliverable Map

| Reap Deliverable | Where To Review |
| :--- | :--- |
| Detailed documentation | `PRD.md`, `specs/`, this file |
| Architectural choices | `PRD.md` sections 2, 8, 20, 22, 27 |
| Product thinking | `PRD.md` sections 1, 3, 5, 6, 9, 16, 24, 25 |
| Zero-tolerance production handling | `PRD.md` sections 11, 13, 14, 17, 25 |
| Working MVP | `src/server/`, `src/client/`, `tests/` |
| Run instructions | `README.md` quick start and commands |
| Labeled assumptions | `PRD.md` section 7 and section 18 boundaries |

## Architecture

```mermaid
flowchart TD
    UI["Vite React finance workbench"] --> API["Fastify workflow API"]
    API --> Orchestrator["Classification orchestrator"]
    Orchestrator --> Store["SQLite audit store"]
    Orchestrator --> Required["Required context loaders"]
    Orchestrator --> Optional["Optional context loaders"]
    Orchestrator --> Classifier["Classifier contract"]
    Classifier --> Fake["Deterministic fake classifier"]
    Classifier --> OpenAI["Optional OpenAI classifier"]
    Orchestrator --> Parser["Schema and echo validator"]
    Parser --> Evidence["Deterministic evidence scorer"]
    Evidence --> Gate["Ordered control gate"]
    Gate --> Router["Action router"]
    Router --> Commit["Atomic close-ready commit"]
    Commit --> SyncIntent["Accounting sync intent\nmocked in MVP"]
    Router --> Queue["Review / info / OCR / escalation queue"]
    Commit --> Trace["Run trace + audit events"]
    SyncIntent --> Trace
    Queue --> Trace
```

## Product Thinking Summary

The product does not ask an agent to close the books. It separates facts, interpretation, and commit:

- facts come from transaction, merchant, employee, receipt/OCR, policy, accounting-period, category, and historical-tag data;
- the classifier writes only a suggestion under a constrained schema;
- deterministic evidence scoring and control gates decide whether the suggestion can be auto-applied, reviewed, blocked, escalated, or parked for OCR/info;
- the UI is organized around operational status, owner, next action, run trace, and reason code so finance operators can reduce close blockers rather than inspect model output in isolation.

## Prompt-Specific Design Choices

The fuller workflow prompt asks for more than tagging, so the design addresses these areas explicitly:

- **Accounting-platform sync:** the MVP commits locally and records audit evidence; production would replace the mocked commit/sync intent with an ERP/accounting adapter plus outbox/reconciliation. Tags are not considered close-ready unless the audit/sync intent is complete.
- **Per-tenant chart of accounts:** the classifier is only given active category IDs from the tenant context packet. It returns category IDs, not free-form names, so tenant-specific labels such as "Subscriptions" vs "SaaS Tools" stay tenant-owned.
- **Confidence thresholds and human review:** auto-apply requires confidence, evidence, open period, receipt/policy satisfaction, amount threshold, no duplicate, no watchlist, and complete audit. Anything uncertain routes to review/info/OCR/escalation.
- **Cold start:** new vendors or thin history lose evidence points and route to human review instead of being silently coded.
- **Learning loop:** human corrections are captured as structured `HUMAN_CORRECTION` records. Production would use those as per-vendor rules first, tenant retrieval signals second, and only later fine-tuning if evals justify it.
- **Long-tail evals:** the rollout plan uses shadow mode, precision thresholds, malformed-output tracking, and correction-rate monitoring before expanding auto-apply.
- **When the agent does not know:** low confidence, weak evidence, malformed output, missing context, and unavailable history all fail closed into review/escalation instead of guessing.

## Zero-Tolerance Handling

The MVP demonstrates production-safety patterns expected in a close workflow:

- typed `Result<T, WorkflowError>` stage boundaries for expected failures;
- a discarded-stage-result guard so error-value returns cannot be silently ignored;
- one active classification run per transaction through a SQLite partial unique index and optimistic transaction versioning;
- hard controls before confidence, with model confidence never sufficient by itself;
- fail-closed handling for required context, model, parser, queue, commit, and audit failures;
- atomic tag/audit writes for auto-apply and human correction;
- idempotent duplicate classify, OCR completion, and employee-info rerun flows;
- stage traces, alerts, reason codes, owners, and remediation for diagnosis.

## Assumptions

Production assumptions are labeled in `PRD.md` section 7. The MVP assumes mocked local data, local SQLite persistence, deterministic fake classifier behavior by default, and optional OpenAI mode behind the same classifier contract. Real card, OCR, ERP, messaging, auth, and production prompt integrations are intentionally excluded from the prototype boundary.

## How To Run

```bash
npm install
npm run dev
```

Then open the Vite URL printed by the terminal, usually `http://127.0.0.1:5173`. The API runs on `http://127.0.0.1:8787`.

Useful checks:

```bash
npm test
npm run check:stage-results
npm run build
```

Optional OpenAI classifier mode:

```bash
CLASSIFIER_MODE=openai OPENAI_API_KEY=... npm run dev:api
```

The fake classifier remains the default so the core loop is deterministic for reviewers.
