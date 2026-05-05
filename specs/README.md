# Transaction Close Accelerator Specifications

Design documentation for the MVP implementation.

## Core Systems

| Spec | Code | Purpose |
| :--- | :--- | :--- |
| [workflow.md](./workflow.md) | `src/server/workflow/` | Classification run stages, typed errors, control routing |
| [api.md](./api.md) | `src/server/api.ts` | Fastify endpoints and response shapes |
| [ui.md](./ui.md) | `src/client/` | Finance-ops dashboard and diagnostics UI |
| [testing-strategy.md](./testing-strategy.md) | `tests/` | Verification strategy for safety guarantees |

## How To Use These Specs

1. Read `PRD.md` for product intent.
2. Read the relevant spec before changing a subsystem.
3. Update specs when behavior changes.
