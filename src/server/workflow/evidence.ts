import type { EvidenceComponent, EvidenceScore, StageResult } from "../../shared/types";
import { ok } from "./result";
import type { ContextPacket, ValidatedSuggestion } from "./types";

export async function scoreEvidence(context: ContextPacket, suggestion: ValidatedSuggestion): StageResult<EvidenceScore> {
  const components: EvidenceComponent[] = [];
  const degradedReasonCodes = [...context.optional.degradedReasonCodes];
  const { merchant, employee, policies, transaction } = context.required;

  if (merchant.merchantRuleCategoryId === suggestion.suggested_category_id) {
    components.push({ key: "merchant_rule", points: 2, evidenceId: merchant.id });
  }

  const historySummary = summarizeHistory(context.optional.history, suggestion.suggested_category_id);
  if (historySummary.total >= 5 && historySummary.matchRate >= 0.8 && historySummary.correctionRate <= 0.1) {
    components.push({
      key: "history",
      points: 2,
      evidenceId: `history:${merchant.id}:${employee.department}`
    });
  }

  if (transaction.receiptStatus === "processed") {
    components.push({ key: "receipt_ocr", points: 1, evidenceId: `receipt:${transaction.id}` });
  }

  if (suggestion.category.allowedDepartments.includes(employee.department)) {
    components.push({ key: "department_usage", points: 1, evidenceId: `department:${employee.department}` });
  }

  if (policies.some((policy) => JSON.stringify(policy.appliesTo).includes(suggestion.suggested_category_id))) {
    components.push({ key: "policy", points: 1, evidenceId: "policy:category" });
  }

  if (historySummary.correctionRate > 0.1) {
    degradedReasonCodes.push("HIGH_HISTORY_CORRECTION_RATE");
  }

  return ok({
    score: components.reduce((sum, item) => sum + item.points, 0),
    components,
    degraded: degradedReasonCodes.length > 0,
    degradedReasonCodes
  });
}

export function summarizeHistory(history: Array<{ categoryId: string; corrected: boolean }>, categoryId: string) {
  const total = history.length;
  const matches = history.filter((item) => item.categoryId === categoryId).length;
  const corrected = history.filter((item) => item.corrected).length;
  return {
    total,
    matches,
    matchRate: total ? matches / total : 0,
    correctionRate: total ? corrected / total : 0,
    topCategoryId: topCategory(history)
  };
}

function topCategory(history: Array<{ categoryId: string }>): string | null {
  const counts = new Map<string, number>();
  for (const item of history) counts.set(item.categoryId, (counts.get(item.categoryId) ?? 0) + 1);
  let winner: string | null = null;
  let max = 0;
  for (const [categoryId, count] of counts) {
    if (count > max) {
      winner = categoryId;
      max = count;
    }
  }
  return winner;
}
