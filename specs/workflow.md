# Workflow

## Overview

The workflow centers on a `ClassificationRun`. Each run ingests transaction facts, builds context, gets a classifier suggestion, computes deterministic evidence, routes through the control gate, and writes audit/trace artifacts.

## Stages

```text
INGEST -> RUN_LOCK -> CONTEXT_REQUIRED -> CONTEXT_OPTIONAL
-> MODEL_CALL -> MODEL_PARSE -> EVIDENCE_SCORE -> CONTROL_GATE
-> COMMIT or QUEUE
```

## Core Rules

- Stage functions return `StageResult<T>`.
- Route decisions are values, not errors.
- One active run per transaction is enforced by SQLite partial unique index plus optimistic version update.
- Auto-apply, human correction, run completion, and audit writes are atomic.
- OCR and employee info completion create a linked rerun with explicit `reclassification_reason`.

## Failure Handling

Required context and commit/audit failures fail closed. Optional context degradation is traced and can force review when it would otherwise auto-apply.
