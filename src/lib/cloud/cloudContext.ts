import { useCallback, useMemo } from "react";
import type { Model } from "@/components/ui/chat-input/types";
import { claudeCodeCompactWindow, type CompactWindow } from "@/lib/claudeCodeCompactWindow";
import type { ContextBreakdown } from "@/lib/claudeCodeUsage";
import { contextModelKey, readClaudeWindows, useRealWindow } from "@/lib/claudeContextReadings";
import { useSettings } from "@/lib/useSettings";
import type { SessionContext, SessionView } from "./sessionEvents";

// The context of a session in the cloud. Its computer measures it at the end of each turn and tells
// it as an event (host/session.ts), so it is there with the computer asleep too.

/** The measurement brought to now: since it was taken only the conversation has grown, or shrunk
 *  when it was compacted. */
export function contextNow({ details, tokens: then }: SessionContext, tokens: number): ContextBreakdown {
  const more = tokens > 0 ? tokens - then : 0;
  if (!more) return details;
  const said = details.categories.find((c) => c.id === "messages");
  const change = Math.max(more, -(said?.tokens ?? 0));
  const categories = said
    ? details.categories.map((c) => (c === said ? { ...c, tokens: c.tokens + change } : c))
    : change > 0
      ? [...details.categories, { id: "messages", name: "Messages", tokens: change, kind: "used" }]
      : details.categories;
  return { ...details, categories, totalTokens: details.totalTokens + change };
}

/** The measurement as the panel shows it, if it is of the model in the box. */
export function shownContext(view: Pick<SessionView, "context" | "contextTokens"> | undefined, model: string | undefined, chosen: CompactWindow | null): ContextBreakdown | null {
  const { context, contextTokens = 0 } = view ?? {};
  if (!context || context.model !== model) return null;
  const details = contextNow(context, contextTokens);
  // Only Claude Code has a size to choose, and it takes a new one with the next message.
  return details.compactSource && (context.compactWindow ?? null) !== chosen ? { ...details, windowChanged: true } : details;
}

/** What the chat box shows of it. Until it is measured, the total and the window this computer last
 *  saw the model with: the list's is the smallest one, not the one the account gets. */
export function useCloudContext(view: SessionView | undefined, model: Pick<Model, "id" | "provider" | "context"> | undefined) {
  const chosen = claudeCodeCompactWindow(useSettings().settings);
  const key = contextModelKey(model?.id ?? "", chosen);
  const seen = useRealWindow(key);
  const context = view?.context;
  const tokens = view?.contextTokens;
  const details = useMemo(() => shownContext({ context, contextTokens: tokens }, model?.id, chosen), [context, tokens, model?.id, chosen]);
  const load = useCallback(() => Promise.resolve(details), [details]);
  const cached = useCallback(() => details, [details]);
  const own = model?.provider === "claude-code" ? (seen ?? readClaudeWindows()[key]) : undefined;
  return {
    contextUsed: details?.totalTokens ?? tokens ?? 0,
    contextTotal: details?.maxTokens || own || model?.context,
    onLoadContextDetails: details ? load : undefined,
    cachedContextDetails: details ? cached : undefined,
  };
}
