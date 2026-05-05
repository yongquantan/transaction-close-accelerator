# API

## Overview

The API exposes demo-safe endpoints for running the workflow, inspecting traces, and resolving human actions.

## Endpoints

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/runtime-config` | Show the active classifier mode without exposing secrets |
| `POST` | `/api/demo/reset` | Reset and seed the demo database |
| `POST` | `/api/demo/run-all` | Classify all seeded transactions |
| `GET` | `/api/transactions` | List transactions and latest run summaries |
| `POST` | `/api/transactions/:id/classification-runs` | Create or resume a run |
| `GET` | `/api/classification-runs/:id` | Fetch run detail, trace, controls, audit |
| `GET` | `/api/review-queue` | List open human/OCR/escalation tasks |
| `POST` | `/api/review-queue/:taskId/claim` | Claim a task |
| `POST` | `/api/review-queue/:taskId/resolve` | Resolve review tasks; escalation tasks cannot use the generic approve/correct path into close-ready |
| `POST` | `/api/info-requests/:id/resolve` | Resolve missing-info request and rerun |
| `POST` | `/api/ocr-events` | Mock OCR completion and rerun |
| `GET` | `/api/close-readiness` | Dashboard metrics |
| `GET` | `/api/diagnostics/runs` | Search run traces and alerts |
