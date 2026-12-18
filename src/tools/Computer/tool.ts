import { listen } from "@tauri-apps/api/event";
import { tool } from "@/tools/defineTool";
import { z } from "zod";
import { getLanguage, getTranslations } from "@/lib/i18n";
import { invoke } from "@/lib/ipc";
import { abortChatTurn } from "@/lib/turnAborts";
import type { ToolContext } from "@/tools/context";
import { checkGate } from "@/tools/gate";
import { COMPUTER_ACTIONS, COMPUTER_BATCH_ACTIONS, COMPUTER_LOOK_ACTIONS } from "./actions";
import { controlsSource, getComputerDescription, shortcutModifier } from "./prompt";
import { systemShortcut } from "./shortcuts";

interface Display {
  index: number;
  primary: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  shotWidth: number;
  shotHeight: number;
}

interface Shot {
  data: string;
  width: number;
  height: number;
  display: Display;
  displays: Display[];
  cursor: [number, number] | null;
}

interface WindowShot {
  data: string;
  width: number;
  height: number;
}

interface WindowInfo {
  id: number;
  title: string;
  process: string;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
  focused: boolean;
}

interface WindowState {
  windowId: number;
  title: string;
  tree: string;
  count: number;
  truncated: boolean;
  /** It shows a web page, and nothing of it could be read. */
  pageMissing?: boolean;
}

/** What the Rust side (`computer_act`) takes, coordinates in screenshot space. */
type NativeAction =
  | { kind: "move"; x: number; y: number }
  | { kind: "click"; x?: number; y?: number; button?: string; count?: number; modifiers?: string }
  | { kind: "down" | "up"; x?: number; y?: number; button?: string }
  | { kind: "drag"; from: [number, number]; to: [number, number] }
  | { kind: "scroll"; x?: number; y?: number; dx: number; dy: number; modifiers?: string }
  | { kind: "type"; text: string }
  | { kind: "key"; keys: string }
  | { kind: "hold_key"; keys: string; ms: number };

export type ComputerOutput =
  | { kind: "shot"; text: string; data: string; mediaType: "image/jpeg" }
  | { kind: "text"; text: string }
  | { kind: "error"; message: string };

const point = z.tuple([z.number(), z.number()]);

/** A batch's steps take the fields a call of their own does, described there. */
const batchStepSchema = z.object({
  action: z.enum(COMPUTER_BATCH_ACTIONS),
  coordinate: point.optional(),
  start_coordinate: point.optional(),
  text: z.string().optional(),
  scroll_direction: z.enum(["up", "down", "left", "right"]).optional(),
  scroll_amount: z.number().optional(),
  duration: z.number().optional(),
  window_id: z.number().optional(),
  element_index: z.number().int().min(0).optional(),
  button: z.enum(["left", "right"]).optional(),
  click_count: z.number().int().min(1).max(2).optional(),
  display: z.number().int().min(0).optional(),
  background: z.boolean().optional(),
});

const MAX_BATCH = 20;

export const computerInputSchema = z.object({
  action: z.enum(COMPUTER_ACTIONS),
  coordinate: point.optional().describe("[x, y] in the latest screenshot's pixels."),
  start_coordinate: point.optional().describe("Where left_click_drag starts."),
  region: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional().describe("zoom: [x1, y1, x2, y2] in the screenshot's pixels."),
  text: z.string().optional().describe("type/set_value: the text. key/hold_key: the keys. Clicks and scroll: modifier keys to hold. teach_step: what the guide tells the user."),
  scroll_direction: z.enum(["up", "down", "left", "right"]).optional(),
  scroll_amount: z.number().optional().describe("Wheel clicks to scroll (default 3)."),
  duration: z.number().optional().describe("Seconds, for wait and hold_key."),
  window_id: z.number().optional().describe("focus_window, get_window_state, click_element, set_value, teach_step, and anything with background: the window_id from list_windows."),
  element_index: z.number().int().min(0).optional().describe("click_element, set_value, teach_step, and type, key and scroll with background: the [number] from get_window_state."),
  button: z.enum(["left", "right"]).optional().describe("click_element: which button (default left)."),
  click_count: z.number().int().min(1).max(2).optional().describe("click_element: 2 for a double click."),
  display: z.number().int().min(0).optional().describe("Which monitor (0 = main). Default: the one of the latest screenshot."),
  background: z.boolean().optional().describe("get_window_state, click_element, set_value, type, key, scroll: work on window_id without bringing it to the front or using the user's mouse and keyboard."),
  actions: z.array(batchStepSchema).min(1).max(MAX_BATCH).optional().describe("batch: the actions to run in order, each with the fields it takes on its own."),
});

export type ComputerInput = z.infer<typeof computerInputSchema>;

/** How long the screen gets to settle before the screenshot that follows an action. */
const SETTLE_MS = 500;
/** The same between two steps of a batch, which nobody looks at: enough for a menu or a field to
 *  take the next one. */
const STEP_SETTLE_MS = 120;
const MAX_WAIT_S = 30;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });

/** The chats whose agents used the computer this turn: their hold is let go when the turn ends. */
const holders = new Set<string>();

/** What each chat's calls running now are stopped with. The CLI agents' calls bring no signal of
 *  their own, and a batch waiting between two steps would go on after its turn ended. */
const running = new Map<string, Set<AbortController>>();

function stopCalls(chat: string): void {
  for (const c of running.get(chat) ?? []) c.abort();
}

/** Runs a chat's call with a signal that its own, Esc and the end of its turn abort. */
async function stoppable<T>(chat: string, own: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (own?.aborted) stop();
  own?.addEventListener("abort", stop, { once: true });
  const calls = running.get(chat) ?? new Set();
  running.set(chat, calls.add(controller));
  try {
    return await run(controller.signal);
  } finally {
    own?.removeEventListener("abort", stop);
    calls.delete(controller);
    if (calls.size === 0) running.delete(chat);
  }
}

/** A chat's turn ended: if its agent held the computer, the frame goes and others may take it. */
export function releaseComputer(chat: string): void {
  stopCalls(chat);
  if (!holders.delete(chat)) return;
  void invoke("computer_release", { chat }).catch(() => undefined);
}

/** The display of each chat's latest screenshot: the one its coordinates are of. */
const lastDisplay = new Map<string, number>();

let lastLabel = "";
let listening = false;

/** Before acting: the frame's texts in the app's language, and Esc ending the turn of whoever
 *  held the computer (Rust stops the frame and the actions; the turn itself ends here). */
async function prepareControl(): Promise<void> {
  const t = getTranslations(getLanguage()).codeSettings;
  const label = t.computerUseOverlay;
  if (label !== lastLabel) {
    lastLabel = label;
    // The keys are the ones `Action::says` gives in src-tauri/src/computer/mod.rs.
    const actions = {
      click: t.computerActClick,
      move: t.computerActMove,
      drag: t.computerActDrag,
      scroll: t.computerActScroll,
      type: t.computerActType,
      key: t.computerActKey,
      fill: t.computerActFill,
    };
    await invoke("computer_set_label", { label, actions }).catch(() => undefined);
  }
  if (listening) return;
  listening = true;
  void listen<string>("computer-stop", ({ payload }) => {
    holders.delete(payload);
    stopCalls(payload);
    if (payload) abortChatTurn(payload);
  }).catch(() => {
    listening = false;
  });
}

function describeDisplays(shot: Shot): string {
  if (shot.displays.length < 2) return "";
  const list = shot.displays
    .map((d) => `${d.index}${d.primary ? " (main)" : ""}: ${d.width}×${d.height} at ${d.x},${d.y}`)
    .join("; ");
  return ` Displays: ${list}.`;
}

function shotOutput(shot: Shot, lead: string, zoomed: boolean): ComputerOutput {
  const where = zoomed
    ? `Zoomed region of display ${shot.display.index}, ${shot.width}×${shot.height}. Coordinates for actions are still those of the full screenshot (${shot.display.shotWidth}×${shot.display.shotHeight}), not of this zoom.`
    : `Screenshot of display ${shot.display.index}, ${shot.width}×${shot.height}${shot.cursor ? `, pointer at (${shot.cursor[0]}, ${shot.cursor[1]})` : ""}.${describeDisplays(shot)}`;
  return { kind: "shot", text: [lead, where].filter(Boolean).join("\n"), data: shot.data, mediaType: "image/jpeg" };
}

function describeWindows(list: WindowInfo[]): string {
  if (list.length === 0) return "No app windows are open.";
  const rows = list.map((w) => {
    const state = [w.focused ? "focused" : "", w.minimized ? "minimized" : ""].filter(Boolean).join(", ");
    return `- window_id ${w.id}: "${w.title}" (${w.process || "unknown process"})${state ? ` [${state}]` : ""}`;
  });
  return `Open windows, front to back:\n${rows.join("\n")}`;
}

function describeWindowState(s: WindowState): string {
  if (s.count === 0) {
    return `Window ${s.windowId} "${s.title}" exposes no controls to ${controlsSource()} (common in games and some custom-drawn apps). Work from the screenshot and coordinates instead.`;
  }
  return [
    `Controls of window ${s.windowId} "${s.title}" (${s.count}${s.truncated ? ", cut short: the window has more" : ""}). Act on one with click_element or set_value and its [number]; the numbers hold until the window changes, then read it again.`,
    s.tree,
    s.pageMissing ? "[These are only the window's own controls: the web page in it gave none. It may still be loading: wait a moment and read the window again before going by coordinates.]" : "",
  ].filter(Boolean).join("\n");
}

/** The model's call to what Rust does, or why the call can't be done. */
export function toNativeAction(input: Pick<ComputerInput, "action" | "coordinate" | "start_coordinate" | "text" | "scroll_direction" | "scroll_amount" | "duration">): NativeAction | string {
  const { action, coordinate: c, text } = input;
  const at = c ? { x: c[0], y: c[1] } : {};
  const mods = text?.trim() || undefined;
  switch (action) {
    case "left_click":
      return { kind: "click", ...at, button: "left", modifiers: mods };
    case "right_click":
      return { kind: "click", ...at, button: "right", modifiers: mods };
    case "middle_click":
      return { kind: "click", ...at, button: "middle", modifiers: mods };
    case "double_click":
      return { kind: "click", ...at, button: "left", count: 2, modifiers: mods };
    case "triple_click":
      return { kind: "click", ...at, button: "left", count: 3, modifiers: mods };
    case "mouse_move":
      return c ? { kind: "move", x: c[0], y: c[1] } : "mouse_move needs coordinate.";
    case "left_click_drag":
      return c && input.start_coordinate
        ? { kind: "drag", from: input.start_coordinate, to: c }
        : "left_click_drag needs start_coordinate and coordinate.";
    case "left_mouse_down":
      return { kind: "down", ...at, button: "left" };
    case "left_mouse_up":
      return { kind: "up", ...at, button: "left" };
    case "scroll": {
      const n = Math.max(1, Math.min(50, Math.round(input.scroll_amount ?? 3)));
      const dir = input.scroll_direction ?? "down";
      const dy = dir === "down" ? n : dir === "up" ? -n : 0;
      const dx = dir === "right" ? n : dir === "left" ? -n : 0;
      return { kind: "scroll", ...at, dx, dy, modifiers: mods };
    }
    case "type":
      return text ? { kind: "type", text } : "type needs text.";
    case "key":
      return text?.trim() ? { kind: "key", keys: text.trim() } : `key needs text, e.g. "${shortcutModifier()}+s".`;
    case "hold_key":
      return text?.trim()
        ? { kind: "hold_key", keys: text.trim(), ms: Math.round(Math.min(10, Math.max(0, input.duration ?? 1)) * 1000) }
        : "hold_key needs text.";
    default:
      return `${action} isn't an input action.`;
  }
}

export interface ComputerRunOptions {
  /** The model sees images: actions answer with a screenshot. */
  allowImages: boolean;
  /** Screenshots as large as Claude's models read them whole. Other models may shrink one that
   *  size, and then their coordinates would be off. */
  sharp?: boolean;
  /** The chat whose agent acts, for the one-session lock and for Esc to stop its turn. */
  chat?: string;
  signal?: AbortSignal;
}

/** What to show the model after an action: the window it acted on, alone when it was in the
 *  background, else the display. */
interface Where {
  display?: number;
  window?: number;
  background?: boolean;
}

/** What an action did, and where to look next. */
interface Done extends Where {
  lead: string;
  /** Nothing moved that needs a moment to settle (a wait has had its own). */
  settled?: boolean;
}

type Step = Omit<ComputerInput, "region" | "actions">;

/** What can be done in a window in the background besides its controls' own actions. */
const BEHIND = new Set<string>(["type", "key", "scroll"]);

/** Does one action that isn't only a look. Throws what went wrong, for the model. */
async function perform(input: Step, chat: string | null, sharp: boolean, signal: AbortSignal): Promise<Done> {
  const { action, display, window_id: window, element_index: index } = input;
  if (signal.aborted) throw new Error("Stopped before acting.");
  switch (action) {
    case "focus_window":
      if (window === undefined) throw new Error(needs(action, "window_id"));
      await invoke("computer_focus", { chat, id: window });
      return { lead: `Window ${window} is in front.`, display, window };
    case "click_element":
    case "set_value": {
      if (window === undefined) throw new Error(needs(action, "window_id"));
      if (index === undefined) throw new Error(needs(action, "element_index"));
      if (action === "set_value" && input.text === undefined) throw new Error("set_value needs text.");
      const background = input.background === true;
      const lead = await invoke<string>("computer_element", {
        chat,
        window,
        index,
        action: action === "set_value" ? "set_value" : input.button === "right" ? "right_click" : input.click_count === 2 ? "double_click" : "click",
        text: input.text ?? null,
        background,
      });
      return { lead, display, window, background };
    }
    case "wait": {
      const s = Math.min(MAX_WAIT_S, Math.max(0, input.duration ?? 1));
      await sleep(s * 1000, signal);
      return { lead: `Waited ${s}s.`, display, settled: true };
    }
    default: {
      // Never with the user's mouse or keyboard when the model asked for them to be left alone.
      if (input.background && !BEHIND.has(action)) {
        throw new Error(`${action} can't be done in the background: use click_element, set_value, type, key or scroll with window_id, or make the call without background.`);
      }
      if ((action === "key" || action === "hold_key") && systemShortcut(input.text ?? "") === "microphone") {
        throw new Error(`"${input.text}" turns on the microphone, so it is never pressed. Type the text instead, or ask the user to press it.`);
      }
      const native = toNativeAction(input);
      if (typeof native === "string") throw new Error(native);
      if (input.background) {
        if (window === undefined) throw new Error(needs(action, "window_id"));
        const lead = await invoke<string>("computer_act_in_window", { chat, window, index: index ?? null, action: native });
        return { lead, display, window, background: true };
      }
      await invoke("computer_act", { chat, display: display ?? lastDisplay.get(chat ?? "") ?? null, action: native, sharp });
      return { lead: `Done: ${action}.`, display };
    }
  }
}

const needs = (action: string, field: "window_id" | "element_index") =>
  `${action} needs ${field} (from ${field === "window_id" ? "list_windows" : "get_window_state"}).`;

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Runs a batch's steps in order up to the first that fails, then looks once. */
async function runBatch(
  steps: Step[],
  chat: string | null,
  sharp: boolean,
  signal: AbortSignal,
  look: (lead: string, at: Where) => Promise<ComputerOutput>,
): Promise<ComputerOutput> {
  const done: string[] = [];
  let last: Done = { lead: "", settled: true };
  for (const [i, step] of steps.entries()) {
    try {
      if (i > 0 && !last.settled) await sleep(STEP_SETTLE_MS, signal);
      last = await perform(step, chat, sharp, signal);
      done.push(`${i + 1}. ${last.lead}`);
    } catch (e) {
      const left = steps.length - i - 1;
      const report = [...done, `${i + 1}. ${step.action} failed: ${messageOf(e)}`, left > 0 ? `The ${left} after it ${left === 1 ? "wasn't" : "weren't"} done.` : ""].filter(Boolean).join("\n");
      if (signal.aborted) return { kind: "error", message: report };
      // Where it stopped matters to go on from there; after the user's Esc no look is given.
      return look(report, last).catch(() => ({ kind: "error", message: report }));
    }
  }
  if (!last.settled) await sleep(SETTLE_MS, signal);
  return look(done.join("\n"), last);
}

/** Runs one Computer call: shared by the built-in tool and the MCP server for CLI agents. */
export function runComputer(input: ComputerInput, opts: ComputerRunOptions): Promise<ComputerOutput> {
  return stoppable(opts.chat ?? "", opts.signal, (signal) => runCall(input, opts, signal));
}

async function runCall(input: ComputerInput, opts: ComputerRunOptions, signal: AbortSignal): Promise<ComputerOutput> {
  const { action, display } = input;
  const { allowImages, sharp = false } = opts;
  const chat = opts.chat ?? null;
  const chatKey = opts.chat ?? "";
  if (opts.chat) holders.add(opts.chat);
  await prepareControl();
  /** Without a display it's the one `window` is on, else the one of the latest screenshot. */
  const screenshot = async (region: ComputerInput["region"] | null, at: Where = { display }): Promise<Shot> => {
    const latest = at.display === undefined && at.window === undefined ? lastDisplay.get(chatKey) : undefined;
    const take = (on: number | undefined) =>
      invoke<Shot>("computer_screenshot", { chat, display: on ?? null, window: at.window ?? null, region: region ?? null, sharp });
    const shot = await take(at.display ?? latest).catch((e: unknown) => {
      // The latest one was unplugged since.
      if (latest === undefined || !/There is no display/.test(messageOf(e))) throw e;
      return take(undefined);
    });
    lastDisplay.set(chatKey, shot.display.index);
    return shot;
  };
  const look = async (lead: string, at: Where = { display }): Promise<ComputerOutput> => {
    if (!allowImages) {
      return { kind: "text", text: `${lead}\n[The current model can't see images, so no screenshot. Use get_window_state to read windows as text.]`.trim() };
    }
    if (at.background && at.window !== undefined) return lookAtWindow(lead, at.window);
    return shotOutput(await screenshot(null, at), lead, false);
  };
  /** A window worked on in the background, by itself. What was done stands without its picture (a
   *  minimized window has none). */
  const lookAtWindow = async (lead: string, id: number): Promise<ComputerOutput> => {
    try {
      const shot = await invoke<WindowShot>("computer_window_shot", { chat, id, sharp });
      const note = `Picture of window ${id} alone, ${shot.width}×${shot.height}. Its pixels aren't screen coordinates: act on its controls by number, not by coordinate.`;
      return { kind: "shot", text: `${lead}\n${note}`, data: shot.data, mediaType: "image/jpeg" };
    } catch (e) {
      return { kind: "text", text: `${lead}\n[No picture: ${messageOf(e)}]` };
    }
  };
  try {
    switch (action) {
      case "screenshot":
        if (!allowImages) {
          return { kind: "error", message: "The current model can't see images. Use list_windows and get_window_state to read windows as text." };
        }
        return await look("");
      case "zoom": {
        if (!input.region) return { kind: "error", message: "zoom needs region [x1, y1, x2, y2]." };
        if (!allowImages) return { kind: "error", message: "The current model can't see images." };
        return shotOutput(await screenshot(input.region), "", true);
      }
      case "cursor_position": {
        const shot = await screenshot(null);
        return {
          kind: "text",
          text: shot.cursor
            ? `The pointer is at (${shot.cursor[0]}, ${shot.cursor[1]}) on display ${shot.display.index}.`
            : `The pointer isn't on display ${shot.display.index}.${describeDisplays(shot)}`,
        };
      }
      case "list_windows":
        return { kind: "text", text: describeWindows(await invoke<WindowInfo[]>("computer_windows", { chat })) };
      case "get_window_state": {
        const window = input.window_id;
        if (window === undefined) return { kind: "error", message: needs(action, "window_id") };
        const background = input.background === true;
        const state = await invoke<WindowState>("computer_window_state", { chat, id: window, background });
        return await look(describeWindowState(state), { display, window, background });
      }
      case "teach_step":
        return await teachStep(input, chat, sharp, signal, look);
      case "batch":
        if (!input.actions?.length) return { kind: "error", message: "batch needs actions: the list of actions to run." };
        return await runBatch(input.actions, chat, sharp, signal, look);
      default: {
        const done = await perform(input, chat, sharp, signal);
        if (!done.settled) await sleep(SETTLE_MS, signal);
        return await look(done.lead, done);
      }
    }
  } catch (e) {
    return { kind: "error", message: messageOf(e) };
  }
}

/** What the user did with a teach step, for the model. */
const TEACH_ANSWERS: Record<string, string> = {
  next: "The user pressed Next: they did this step (check the screenshot) and are ready for the next one.",
  end: "The user pressed End: they want to stop the guide. Don't show more steps unless they ask.",
  gone: "The guide was closed without an answer (the turn stopped or nobody answered).",
};

/** Teach mode: a guide balloon beside a control (or a point) and the user's answer. */
async function teachStep(
  input: ComputerInput,
  chat: string | null,
  sharp: boolean,
  signal: AbortSignal | undefined,
  look: (lead: string) => Promise<ComputerOutput>,
): Promise<ComputerOutput> {
  if (!input.text?.trim()) return { kind: "error", message: "teach_step needs text: what the guide tells the user to do." };
  const onControl = input.window_id !== undefined && input.element_index !== undefined;
  if (!onControl && !input.coordinate) {
    return { kind: "error", message: "teach_step needs window_id and element_index (from get_window_state), or a coordinate." };
  }
  if (signal?.aborted) return { kind: "error", message: "Stopped before showing the guide." };
  const t = getTranslations(getLanguage()).codeSettings;
  const cancel = () => void invoke("computer_teach_cancel").catch(() => undefined);
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const answer = await invoke<string>("computer_teach_step", {
      chat,
      window: onControl ? input.window_id : null,
      index: onControl ? input.element_index : null,
      display: input.display ?? lastDisplay.get(chat ?? "") ?? null,
      point: onControl ? null : input.coordinate,
      text: input.text.trim(),
      next: t.computerTeachNext,
      end: t.computerTeachEnd,
      sharp,
    });
    return await look(TEACH_ANSWERS[answer] ?? TEACH_ANSWERS.gone);
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

/** Why an action that moves the mouse or keyboard can't run in plan mode. */
export function computerPlanModeMessage(action: string): string {
  return `${action} is blocked: plan mode is active, so the agent may only look at the desktop (screenshot, list_windows, get_window_state), not use it.`;
}

export function createComputerTool(ctx: ToolContext) {
  const { allowImages, nativeToolImages, sharpScreens, sessionKey, gate, planMode } = ctx;
  return tool({
    description: getComputerDescription(),
    inputSchema: computerInputSchema,
    execute: async (input, { abortSignal }): Promise<ComputerOutput> => {
      // The gate already refuses this in plan mode; a run without one must not act either.
      if (planMode && !COMPUTER_LOOK_ACTIONS.has(input.action)) return { kind: "error", message: computerPlanModeMessage(input.action) };
      const denied = await checkGate(gate, "Computer", input);
      if (denied) return { kind: "error", message: denied };
      return runComputer(input, { allowImages, sharp: sharpScreens, chat: sessionKey, signal: abortSignal });
    },
    toModelOutput: ({ output }) => computerModelOutput(output, nativeToolImages),
  });
}

export function computerModelOutput(o: ComputerOutput, nativeToolImages: boolean) {
  if (o.kind === "error") return { type: "error-text" as const, value: o.message };
  if (o.kind === "text") return { type: "text" as const, value: o.text };
  const image = nativeToolImages
    ? { type: "image-data" as const, data: o.data, mediaType: o.mediaType }
    : { type: "file-data" as const, data: o.data, mediaType: o.mediaType, filename: "screenshot.jpg" };
  return { type: "content" as const, value: [{ type: "text" as const, text: o.text || "Screenshot:" }, image] };
}
