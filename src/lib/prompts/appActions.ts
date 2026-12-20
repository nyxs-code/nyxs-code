import { getLanguage, getTranslations } from "@/lib/i18n";
import { withLanguageNote } from "@/lib/slashCommand";

// Messages the app sends to the agent for its own buttons. The second string is what the chat
// shows instead of the long instruction.

// They are written in the app's language: the model takes them for the user's words and answers in
// the language they are in.

const LAUNCH_SHAPE = '{ "version": "0.0.1", "configurations": [{ "name", "runtimeExecutable", "runtimeArgs", "port", "cwd" }] }';

export function addDevServerPrompt(): readonly [string, string] {
  const t = getTranslations(getLanguage()).chatUi;
  return [t.addDevServerPrompt.replace("{shape}", LAUNCH_SHAPE), t.addDevServerShown];
}

export function startDevServerPrompt(): readonly [string, string] {
  const t = getTranslations(getLanguage()).chatUi;
  return [t.startDevServerPrompt, t.startDevServerShown];
}

const APPLY_PLAN_INSTRUCTION =
  "Apply the approved plan to the letter: create or edit the necessary files following EXACTLY the design direction and the decisions described in the plan. Do not use a generic design or change the plan's aesthetic.";

/** "Apply plan", with the plan the chat holds (from WritePlan or an agent CLI's own plan mode):
 *  no plan file is kept in the project for the model to read. */
export function applyPlanPrompt(plan: string | null | undefined): readonly [string, string] {
  const body = plan?.trim();
  const instruction = body
    ? `${APPLY_PLAN_INSTRUCTION}\n\n<plan>\n${body}\n</plan>`
    : `${APPLY_PLAN_INSTRUCTION} The plan is the one you presented in plan mode earlier in this conversation.`;
  return [withLanguageNote(instruction), getTranslations(getLanguage()).app.applyPlan];
}
