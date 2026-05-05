# Transaction Close Accelerator

Runnable MVP for transaction auto-tagging and close acceleration.

The prototype demonstrates the core loop:

1. ingest mocked transaction facts;
2. create a classification run;
3. load required and optional context;
4. generate a classifier suggestion with the deterministic fake classifier, or optional OpenAI mode;
5. parse and validate the classifier contract;
6. compute deterministic evidence;
7. route through an ordered control gate;
8. commit, queue, request info, wait for OCR, block, or escalate;
9. expose stage traces, reason codes, audit events, alerts, and close-readiness metrics.

## Quick Start

```bash
npm install
npm run dev
```

Open:

- Web app: http://127.0.0.1:5173 by default. If that port is occupied, use the Vite URL printed in the terminal.
- API: http://127.0.0.1:8787

For reviewer context, start with [SUBMISSION.md](./SUBMISSION.md), then read [PRD.md](./PRD.md) and the focused specs in [specs/](./specs/).

## Useful Commands

```bash
npm run check
npm test
npm run build
npm run check:stage-results
```

## Optional OpenAI Classifier

The fake classifier is the default so tests and demos stay deterministic. To try a real model suggestion path, run the API with:

Create a local `.env` file from `.env.example`, set `CLASSIFIER_MODE=openai`, add `OPENAI_API_KEY`, then restart `npm run dev`. Changing `.env` while the API is already running is not enough; restart so the server process reloads the environment.

Optional:

```bash
OPENAI_CLASSIFIER_MODEL=gpt-4o-mini
```

OpenAI mode uses the same classifier contract as the fake classifier. The parser still validates the echoed `classification_run_id`, `transaction_id`, and active `category_id`, and the deterministic evidence scorer/control gate still decides the route.

The UI shows the active classifier mode in the top bar. **Run all fixtures** always means "run every seeded demo transaction"; those transactions use the active classifier mode shown there.

## Demo Flow

For an operator:

- Click **Run all fixtures** to process the demo batch.
- Watch the top metrics split the batch into close-ready, review/escalation, waiting, and alerts.
- Open the highest-priority item in **Action queue**.
- Read the detail panel: **What to do**, **Who owns it**, and **Why**.
- Use **Resolve info** for employee blockers and **Complete OCR** for receipt-scan blockers.
- Use **Approve** only for standard review tasks. Escalation tasks require controller-safe actions.
- Use **Reset** to restore fixtures before replaying the demo.

## Architecture

```text
Vite React UI
  -> Fastify API
    -> Workflow Orchestrator
      -> SQLite store
      -> Required/optional context loaders
      -> Fake classifier or optional OpenAI classifier
      -> Schema parser
      -> Evidence scorer
      -> Deterministic control gate
      -> Router, audit writer, trace writer
```

## Production-Safety Demonstrated

- Typed `Result<T, WorkflowError>` stage boundaries.
- Guard script for discarded stage-result calls.
- One-active-run lock with SQLite partial unique index.
- Atomic auto-apply and human correction writes.
- Fail-closed model parse, context, commit, and queue errors.
- Idempotent OCR and employee-info rerun chains.
- Deterministic fixture tests for route and reason-code behavior.

## Boundaries

This is intentionally not a production drop-in. It uses mocked data, a fake classifier, local SQLite, and local-only demo actions. Real card, OCR, ERP, messaging, auth, and production prompt integrations remain behind interfaces.
