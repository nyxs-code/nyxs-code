import type { PermissionDecision } from "@/components/PermissionCard";
import type { AskAnswer, AskQuestion } from "@/lib/agentTools";

/** Answers a session's waiting permission request or question from outside its chat (a voice
 *  call answers for the user, Nyxs Video's window shows the cards). usePermissionPrompts fills this in. */
export interface PromptAnswers {
  /** Answers the permission request `id`, with its "always" rule: false when it's no longer waiting. */
  decide(id: string, decision: PermissionDecision): boolean;
  /** Answers (null: dismisses) the question `id`: false when it's no longer open. */
  reply(id: string, answers: AskAnswer[] | null): boolean;
  /** Allows or denies the session's oldest permission request: false when it has none. */
  permission(chatId: string, allow: boolean): boolean;
  /** The session's open question, if it has one. */
  question(chatId: string): AskQuestion[] | null;
  /** Answers the session's open question, one answer per question in order: false when it has none. */
  answer(chatId: string, answers: string[]): boolean;
}

let current: PromptAnswers | null = null;
export const setPromptAnswers = (p: PromptAnswers | null) => {
  current = p;
};
export const promptAnswers = () => current;
