import { parseClassifierResponse } from "../../src/server/workflow/classifier";
import type { ContextPacket, RawClassifierResponse } from "../../src/server/workflow/types";

export async function discardedStageResult(raw: RawClassifierResponse, context: ContextPacket) {
  await parseClassifierResponse(raw, context, "run_fixture");
}
