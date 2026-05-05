import type { Result, StageName, WorkflowError } from "../../shared/types";

export function ok<T>(value: T): Result<T, WorkflowError> {
  return { ok: true, value };
}

export function err(error: WorkflowError): Result<never, WorkflowError> {
  return { ok: false, error };
}

export function workflowError(args: Omit<WorkflowError, "kind" | "message"> & { message?: string }): WorkflowError {
  return {
    kind: "workflow_error",
    message: args.message ?? `${args.stage}: ${args.reasonCode}`,
    ...args
  };
}

export function unexpectedError(stage: StageName, error: unknown): WorkflowError {
  return workflowError({
    stage,
    reasonCode: "UNEXPECTED_SYSTEM_ERROR",
    severity: "page",
    owner: "system_operator",
    retryable: true,
    remediation: "Inspect operator logs and retry after the failing dependency is healthy.",
    message: error instanceof Error ? error.message : String(error)
  });
}
