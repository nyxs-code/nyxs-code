/** Why the provider ended a reply before the model was done with it. */
export interface ReplyStop {
  /** `safety`: its safety filter stopped it (Anthropic's `refusal`, others' content filter).
   *  `schema`: what the model wrote never matched the schema asked for (Claude 5.6 on). */
  reason: "safety" | "schema";
  /** What the filter objected to, when the provider says so ("cyber", "bio"). */
  category?: string;
}

/** The stop a finished step ended with; undefined when it ended any other way. The AI SDK turns
 *  Anthropic's `schema_enforcement_failed` into a plain "error", so that one is read as sent. */
export function replyStopOf(step: { finishReason?: string; rawFinishReason?: string; providerMetadata?: unknown }): ReplyStop | undefined {
  if (step.rawFinishReason === "schema_enforcement_failed") return { reason: "schema" };
  if (step.finishReason !== "content-filter") return undefined;
  const category = (step.providerMetadata as { anthropic?: { stopDetails?: { category?: unknown } } } | undefined)?.anthropic?.stopDetails?.category;
  return { reason: "safety", ...(typeof category === "string" && category ? { category } : {}) };
}

/** What the model reads on later turns where its reply was stopped. Without it a reply stopped
 *  before its first word stayed in the history as an empty message, which Anthropic refuses. */
export function replyStopNote(stop: ReplyStop): string {
  return stop.reason === "safety"
    ? "[The provider's safety filter stopped this reply here. The rest of it was never written.]"
    : "[This reply was stopped here: it didn't match the required output format.]";
}
