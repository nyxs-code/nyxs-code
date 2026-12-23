import type { ToolSet } from "ai";
import { emitEvent } from "@/lib/events";
import { takeCommandRefusal } from "@/lib/commandPermits";

export async function checkGate(
  gate: PermissionGate | undefined,
  toolName: string,
  input: unknown,
): Promise<string | null> {
  if (!gate) return null;
  const allowed = await gate(toolName, input);
  if (allowed) return null;
  emitEvent({ type: "tool.denied", tool: toolName });
  const refusal = gate.refusal?.(toolName, input) ?? takeCommandRefusal(toolName, input) ?? `Permission denied by the user for this ${toolName} action.`;
  refusals.add(refusal);
  if (refusals.size > MAX_REFUSALS) refusals.delete(refusals.values().next().value!);
  return refusal;
}

const MAX_REFUSALS = 100;
const refusals = new Set<string>();

/** Whether a tool's answer is the gate's refusal: the model reads it as text, a script (lib/codemode)
 *  needs it as an error. */
export const wasRefused = (answer: string): boolean => refusals.has(answer);

export function gateToolSet(tools: ToolSet, gate?: PermissionGate): ToolSet {
  if (!gate) return tools;
  const out: ToolSet = {};
  for (const [name, t] of Object.entries(tools)) {
    const run = t.execute;
    out[name] = run
      ? {
          ...t,
          execute: async (input: unknown, options: Parameters<typeof run>[1]) => {
            const denied = await checkGate(gate, name, input);
            return denied ?? run(input, options);
          },
        }
      : t;
  }
  return out;
}

/** Whether a tool call may run. `refusal`, when the gate has one, explains a refusal that is the
 *  app's own rule rather than the user's answer (a project thread's "Puede tocar" folders). */
export type PermissionGate = ((toolName: string, input: unknown) => Promise<boolean>) & {
  refusal?: (toolName: string, input: unknown) => string | null;
};
