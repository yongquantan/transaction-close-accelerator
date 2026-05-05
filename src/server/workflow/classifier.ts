import { z } from "zod";
import type { StageResult } from "../../shared/types";
import { err, ok, workflowError } from "./result";
import type { Category, ContextPacket, RawClassifierResponse, ValidatedSuggestion } from "./types";

const responseSchema = z.object({
  contract_version: z.literal("1.0"),
  transaction_id: z.string(),
  classification_run_id: z.string(),
  suggested_category_id: z.string(),
  suggested_category_label: z.string(),
  model_confidence: z.number().min(0).max(1),
  rationale: z.string().min(1),
  evidence: z.array(z.object({ type: z.string(), id: z.string() })),
  missing_information: z.array(z.string()),
  risk_flags: z.array(z.string())
});

export async function callClassifier(
  context: ContextPacket,
  runId: string,
  override?: RawClassifierResponse
): StageResult<RawClassifierResponse> {
  if (override) return ok(override);
  if (process.env.CLASSIFIER_MODE === "openai") {
    return callOpenAiClassifier(context, runId);
  }
  const { transaction, merchant } = context.required;
  const category = chooseCategory(context);
  const confidence = chooseConfidence(transaction.id);
  return ok({
    contract_version: "1.0",
    transaction_id: transaction.id,
    classification_run_id: runId,
    suggested_category_id: category.id,
    suggested_category_label: category.displayName,
    model_confidence: confidence,
    rationale: rationaleFor(merchant.displayName, category.displayName, confidence),
    evidence: [
      { type: "merchant_profile", id: merchant.id },
      ...context.optional.history.slice(0, 2).map((item) => ({ type: "historical_transaction", id: item.id }))
    ],
    missing_information: transaction.receiptStatus === "not_uploaded" ? ["receipt"] : [],
    risk_flags: merchant.riskStatus !== "normal" ? [merchant.riskStatus] : []
  });
}

async function callOpenAiClassifier(context: ContextPacket, runId: string): StageResult<RawClassifierResponse> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return err(
      workflowError({
        stage: "MODEL_CALL",
        reasonCode: "MODEL_PROVIDER_ERROR",
        severity: "warn",
        owner: "system_operator",
        retryable: true,
        remediation: "Set OPENAI_API_KEY or switch CLASSIFIER_MODE back to fake.",
        message: "CLASSIFIER_MODE=openai requires OPENAI_API_KEY."
      })
    );
  }

  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: process.env.OPENAI_CLASSIFIER_MODEL ?? "gpt-4o-mini",
        input: [
          {
            role: "developer",
            content: [
              {
                type: "input_text",
                text:
                  "You classify finance transactions for an accounting close workflow. Return only the schema fields. " +
                  "The model suggests a tag; deterministic controls decide whether anything can be applied. " +
                  "Echo the provided transaction_id and classification_run_id exactly. Choose one active category_id from the provided list."
              }
            ]
          },
          {
            role: "user",
            content: [{ type: "input_text", text: buildClassifierPrompt(context, runId) }]
          }
        ],
        text: {
          format: {
            type: "json_schema",
            name: "transaction_tag_suggestion",
            strict: true,
            schema: classifierJsonSchema
          }
        },
        max_output_tokens: 800
      })
    });

    if (!response.ok) {
      return openAiError(await response.text());
    }

    const data = (await response.json()) as unknown;
    const outputText = extractOutputText(data);
    if (!outputText) return openAiError("OpenAI response did not include output text.");
    return ok(JSON.parse(outputText) as RawClassifierResponse);
  } catch (error) {
    return openAiError(error instanceof Error ? error.message : String(error));
  }
}

function openAiError(message: string): StageResult<RawClassifierResponse> {
  return Promise.resolve(
    err(
      workflowError({
        stage: "MODEL_CALL",
        reasonCode: "MODEL_PROVIDER_ERROR",
        severity: "warn",
        owner: "system_operator",
        retryable: true,
        remediation: "Inspect the OpenAI classifier request, model, key, and returned payload.",
        message
      })
    )
  );
}

function buildClassifierPrompt(context: ContextPacket, runId: string): string {
  const { transaction, merchant, employee, period, categories } = context.required;
  return JSON.stringify(
    {
      contract_version: "1.0",
      classification_run_id: runId,
      transaction: {
        id: transaction.id,
        merchant: merchant.displayName,
        normalized_merchant: merchant.normalizedName,
        merchant_rule_category_id: merchant.merchantRuleCategoryId,
        merchant_risk_status: merchant.riskStatus,
        amount: transaction.amount,
        currency: transaction.currency,
        transaction_date: transaction.transactionDate,
        receipt_status: transaction.receiptStatus,
        business_purpose: transaction.businessPurpose,
        employee_department: employee.department,
        accounting_period_status: period.status
      },
      allowed_categories: categories
        .filter((category) => category.status === "active")
        .map((category) => ({
          id: category.id,
          label: category.displayName,
          allowed_departments: category.allowedDepartments
        })),
      historical_examples: context.optional.history.slice(0, 8),
      duplicate_transaction_ids: context.optional.duplicateTransactionIds,
      optional_context_degraded_reason_codes: context.optional.degradedReasonCodes
    },
    null,
    2
  );
}

function extractOutputText(data: unknown): string | null {
  if (typeof data !== "object" || data === null) return null;
  const direct = (data as { output_text?: unknown }).output_text;
  if (typeof direct === "string") return direct;
  const output = (data as { output?: unknown }).output;
  if (!Array.isArray(output)) return null;
  for (const item of output) {
    if (typeof item !== "object" || item === null) continue;
    const content = (item as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (typeof part !== "object" || part === null) continue;
      const text = (part as { text?: unknown }).text;
      if (typeof text === "string") return text;
    }
  }
  return null;
}

const classifierJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "contract_version",
    "transaction_id",
    "classification_run_id",
    "suggested_category_id",
    "suggested_category_label",
    "model_confidence",
    "rationale",
    "evidence",
    "missing_information",
    "risk_flags"
  ],
  properties: {
    contract_version: { type: "string", enum: ["1.0"] },
    transaction_id: { type: "string" },
    classification_run_id: { type: "string" },
    suggested_category_id: { type: "string" },
    suggested_category_label: { type: "string" },
    model_confidence: { type: "number", minimum: 0, maximum: 1 },
    rationale: { type: "string" },
    evidence: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["type", "id"],
        properties: {
          type: { type: "string" },
          id: { type: "string" }
        }
      }
    },
    missing_information: { type: "array", items: { type: "string" } },
    risk_flags: { type: "array", items: { type: "string" } }
  }
};

export async function parseClassifierResponse(
  raw: RawClassifierResponse,
  context: ContextPacket,
  runId: string
): StageResult<ValidatedSuggestion> {
  const parsed = responseSchema.safeParse(raw);
  if (!parsed.success) {
    return err(
      workflowError({
        stage: "MODEL_PARSE",
        reasonCode: "MODEL_SCHEMA_INVALID",
        severity: "warn",
        owner: "system_operator",
        retryable: true,
        remediation: "Inspect classifier response and contract version.",
        message: parsed.error.message
      })
    );
  }

  if (parsed.data.classification_run_id !== runId || parsed.data.transaction_id !== context.required.transaction.id) {
    return err(
      workflowError({
        stage: "MODEL_PARSE",
        reasonCode: "MODEL_SCHEMA_INVALID",
        severity: "warn",
        owner: "system_operator",
        retryable: true,
        remediation: "Reject stale classifier responses and rerun the active classification.",
        message: "Classifier echoed a transaction_id or classification_run_id that does not match the active run."
      })
    );
  }

  const category = context.required.categories.find((item) => item.id === parsed.data.suggested_category_id);
  if (!category || category.status !== "active") {
    return err(
      workflowError({
        stage: "MODEL_PARSE",
        reasonCode: "CATEGORY_ID_INVALID",
        severity: "warn",
        owner: "system_operator",
        retryable: false,
        remediation: "Constrain classifier output to active category IDs supplied in the prompt.",
        message: `Category ${parsed.data.suggested_category_id} is not active or was not supplied.`
      })
    );
  }

  return ok({ ...parsed.data, category });
}

function chooseCategory(context: ContextPacket): Category {
  const { merchant, categories, transaction } = context.required;
  const byId = (id: string) => categories.find((item) => item.id === id) ?? categories[0];
  if (transaction.id === "txn_ambiguous") return byId("cat_office_supplies");
  if (transaction.id === "txn_new_vendor") return byId("cat_office_supplies");
  if (transaction.id === "txn_international") return byId("cat_tax_review");
  if (merchant.merchantRuleCategoryId) return byId(merchant.merchantRuleCategoryId);
  return byId("cat_office_supplies");
}

function chooseConfidence(transactionId: string): number {
  if (transactionId === "txn_ambiguous") return 0.89;
  return 0.96;
}

function rationaleFor(merchant: string, category: string, confidence: number): string {
  if (confidence < 0.92) {
    return `${merchant} has limited supporting context, so the suggestion should be reviewed.`;
  }
  return `${merchant} maps cleanly to ${category} based on merchant profile and supporting context.`;
}
