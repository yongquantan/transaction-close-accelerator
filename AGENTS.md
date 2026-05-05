# Transaction Close Accelerator Agent Guidelines

## Overview

This project is a runnable MVP for transaction auto-tagging and close acceleration. The backend models an agentic workflow where a classifier suggests tags, deterministic controls route the transaction, and every run is traceable by stage, reason code, and owner.

## Architecture

```text
Vite React UI -> Fastify API -> Workflow Orchestrator -> SQLite
                                  |-> Context loaders
                                  |-> Fake classifier
                                  |-> Evidence scorer
                                  |-> Control gate
                                  |-> Router + audit/trace writers
```

## Key Directories

| Directory | Purpose |
| :--- | :--- |
| `src/client/` | React finance-ops workbench |
| `src/server/` | Fastify API, SQLite store, workflow implementation |
| `src/shared/` | Shared TypeScript types |
| `tests/` | Vitest coverage for workflow guarantees |
| `specs/` | Implementation specs mapped to PRD intent |

## Specifications

Read `PRD.md` first, then the focused specs in `specs/`.

## Commands

- Install dependencies: `npm install`
- Run full dev app: `npm run dev`
- Run API only: `npm run dev:api`
- Run web only: `npm run dev:web`
- Run tests: `npm test`
- Run stage-result guard: `npm run check:stage-results`
- Build: `npm run build`

## Code Style

- Model expected workflow failures as `Result<T, WorkflowError>`.
- Keep route decisions separate from system errors.
- Every classification stage must write a run trace event.
- Prefer deterministic fixtures and fake classifier behavior for MVP tests.
- Keep UI operational and dense; this is a finance workflow, not a landing page.

## Environment Variables

| Variable | Purpose | Required |
| :--- | :--- | :--- |
| `PORT` | API server port, defaults to `8787` | No |
| `DATABASE_PATH` | SQLite path, defaults to `data/dev.sqlite` | No |

## Debugging

- Use `/api/diagnostics/runs` to inspect traces, alerts, and rerun chains.
- Use `/api/demo/reset` to reset fixture data during local demos.
- If a transaction is stuck, start from the latest `classification_run_id` and inspect `RUN_TRACE_EVENT` rows.
