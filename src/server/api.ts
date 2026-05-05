import cors from "@fastify/cors";
import type { FastifyInstance } from "fastify";
import Fastify from "fastify";
import type { RuntimeConfig, WorkflowError } from "../shared/types";
import {
  createStore,
  getCloseReadiness,
  getLatestRunForTransaction,
  getRun,
  getTransaction,
  listAlerts,
  listInfoRequests,
  listOcrWaits,
  listReviewQueue,
  listTransactions,
  resetStore,
  type AppStore
} from "./db";
import { claimReviewTask, receiveOcrEvent, resolveInfoRequest, resolveReviewTask } from "./workflow/actions";
import {
  classifyTransaction,
  expectedFixtureResults,
  getRunDetail,
  reconcileDiagnostics,
  runAllFixtures
} from "./workflow/orchestrator";

export interface BuildAppOptions {
  store?: AppStore;
  databasePath?: string;
  seed?: boolean;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const store = options.store ?? createStore(options.databasePath, options.seed ?? true);
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

  app.decorate("store", store);

  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/runtime-config", async () => runtimeConfig());

  app.post("/api/demo/reset", async () => {
    resetStore(store.db);
    return dashboardPayload(store);
  });

  app.post("/api/demo/run-all", async () => {
    const results = await runAllFixtures(store.db);
    return { results, dashboard: dashboardPayload(store) };
  });

  app.get("/api/fixtures/expected", async () => expectedFixtureResults(store.db));

  app.get("/api/transactions", async () => {
    const transactions = listTransactions(store.db).map((transaction) => ({
      ...transaction,
      latestRun: getLatestRunForTransaction(store.db, transaction.id)
    }));
    return transactions;
  });

  app.post<{
    Params: { id: string };
    Body: { idempotency_key?: string; reclassification_reason?: string };
  }>("/api/transactions/:id/classification-runs", async (request, reply) => {
    try {
      const transaction = getTransaction(store.db, request.params.id);
      if (!transaction) return reply.code(404).send({ error: "transaction_not_found" });
      const result = await classifyTransaction(store.db, request.params.id, {
        idempotencyKey: request.body?.idempotency_key,
        reclassificationReason: request.body?.reclassification_reason
      });
      if (result.workflowError) {
        return reply.code(workflowErrorStatus(result.workflowError)).send({
          error: result.workflowError.reasonCode,
          workflowError: result.workflowError,
          result
        });
      }
      return result;
    } catch (error) {
      return reply.code(500).send({
        error: "UNEXPECTED_API_ERROR",
        message: error instanceof Error ? error.message : String(error)
      });
    }
  });

  app.get<{ Params: { id: string } }>("/api/classification-runs/:id", async (request, reply) => {
    const run = getRun(store.db, request.params.id);
    if (!run) return reply.code(404).send({ error: "run_not_found" });
    return getRunDetail(store.db, request.params.id);
  });

  app.get("/api/review-queue", async () => ({
    reviewTasks: listReviewQueue(store.db),
    infoRequests: listInfoRequests(store.db),
    ocrWaits: listOcrWaits(store.db)
  }));

  app.post<{ Params: { taskId: string }; Body: { reviewer_id?: string } }>(
    "/api/review-queue/:taskId/claim",
    async (request, reply) => {
      const result = claimReviewTask(store.db, request.params.taskId, request.body?.reviewer_id ?? "reviewer_demo");
      if (result.status === "not_found") return reply.code(404).send({ error: "task_not_found" });
      if (result.status === "conflict") return reply.code(409).send(result);
      return result;
    }
  );

  app.post<{
    Params: { taskId: string };
    Body: {
      action: "approve" | "correct" | "request_info" | "escalate" | "void";
      actor_id?: string;
      corrected_category_id?: string;
      correction_reason?: string;
    };
  }>("/api/review-queue/:taskId/resolve", async (request, reply) => {
    try {
      const result = resolveReviewTask(store.db, request.params.taskId, {
        action: request.body.action,
        actorId: request.body.actor_id ?? "reviewer_demo",
        correctedCategoryId: request.body.corrected_category_id,
        correctionReason: request.body.correction_reason
      });
      return result;
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{
    Params: { id: string };
    Body: { business_purpose?: string; receipt_status?: "processed" | "exception_approved" };
  }>("/api/info-requests/:id/resolve", async (request, reply) => {
    try {
      return await resolveInfoRequest(store.db, request.params.id, {
        businessPurpose: request.body.business_purpose,
        receiptStatus: request.body.receipt_status
      });
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Body: { transaction_id: string } }>("/api/ocr-events", async (request, reply) => {
    try {
      return await receiveOcrEvent(store.db, request.body.transaction_id);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get("/api/close-readiness", async () => getCloseReadiness(store.db));

  app.get<{
    Querystring: { transaction_id?: string; classification_run_id?: string; reason_code?: string };
  }>("/api/diagnostics/runs", async (request) => {
    reconcileDiagnostics(store.db);
    const txs = listTransactions(store.db);
    const runs = txs
      .map((transaction) => getLatestRunForTransaction(store.db, transaction.id))
      .filter(Boolean)
      .filter((run) => {
        if (!run) return false;
        if (request.query.classification_run_id && run.id !== request.query.classification_run_id) return false;
        if (request.query.transaction_id && run.transactionId !== request.query.transaction_id) return false;
        if (request.query.reason_code && run.reasonCode !== request.query.reason_code) return false;
        return true;
      })
      .map((run) => getRunDetail(store.db, run!.id));
    return { runs, alerts: listAlerts(store.db) };
  });

  app.addHook("onClose", async () => store.close());
  return app;
}

function dashboardPayload(store: AppStore) {
  return {
    transactions: listTransactions(store.db),
    closeReadiness: getCloseReadiness(store.db),
    reviewQueue: listReviewQueue(store.db),
    infoRequests: listInfoRequests(store.db),
    ocrWaits: listOcrWaits(store.db),
    alerts: listAlerts(store.db)
  };
}

function workflowErrorStatus(error: WorkflowError): number {
  if (error.reasonCode === "UNEXPECTED_SYSTEM_ERROR") return 500;
  if (error.severity === "page") return 503;
  return 422;
}

function runtimeConfig(): RuntimeConfig {
  const classifierMode = process.env.CLASSIFIER_MODE === "openai" ? "openai" : "fake";
  return {
    classifierMode,
    classifierModel: classifierMode === "openai" ? process.env.OPENAI_CLASSIFIER_MODEL ?? "gpt-4o-mini" : "fake-classifier-v1",
    openAiKeyConfigured: Boolean(process.env.OPENAI_API_KEY)
  };
}

declare module "fastify" {
  interface FastifyInstance {
    store: AppStore;
  }
}
