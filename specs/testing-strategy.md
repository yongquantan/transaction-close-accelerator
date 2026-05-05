# Testing Strategy

## Unit And Integration Tests

Use Vitest against an in-memory SQLite database. Tests should seed deterministic fixtures and exercise the workflow through public functions or Fastify injection.

## Required Coverage

- One active run per transaction.
- Route correctness for seeded fixtures.
- Hard controls beat confidence.
- Missing receipt, OCR wait, and info response reruns.
- Audit rollback and human correction atomicity.
- Classifier ID mismatch rejection.
- Unexpected exceptions become `UNEXPECTED_SYSTEM_ERROR`.
- Discarded stage-result checker catches a fixture.

## Guardrail Test

`scripts/check-discarded-stage-results.ts` is the MVP equivalent of the PRD's no-discarded-result lint rule.
