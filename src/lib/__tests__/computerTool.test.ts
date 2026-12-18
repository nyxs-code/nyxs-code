import { describe, it, expect, vi, beforeEach } from "vitest";

const invoke = vi.fn();
vi.mock("@/lib/ipc", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
const stopHandlers: ((e: { payload: string }) => void)[] = [];
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_name: string, cb: (e: { payload: string }) => void) => {
    stopHandlers.push(cb);
    return () => undefined;
  },
}));
const abortChatTurn = vi.fn();
vi.mock("@/lib/turnAborts", () => ({ abortChatTurn: (id: string) => abortChatTurn(id) }));

import { checkPermission, permissionKey } from "@/lib/permissions";
import { describeComputerCall } from "@/lib/toolDetail";
import { handleComputerMcp } from "@/lib/computerMcp";
import { systemShortcut } from "@/tools/Computer/shortcuts";
import { computerInputSchema, computerModelOutput, createComputerTool, releaseComputer, toNativeAction } from "@/tools/Computer/tool";
import type { ToolContext } from "@/tools/context";

const display = { index: 0, primary: true, x: 0, y: 0, width: 2560, height: 1440, shotWidth: 1280, shotHeight: 720 };
const shot = { data: "AAAA", width: 1280, height: 720, display, displays: [display], cursor: [10, 20] };

function run(input: Record<string, unknown>, allowImages = true) {
  const t = createComputerTool({ allowImages, nativeToolImages: true, sessionKey: "chat-1" } as unknown as ToolContext);
  return t.execute!(input as never, { toolCallId: "c1", messages: [] });
}

beforeEach(() => {
  invoke.mockReset();
  abortChatTurn.mockReset();
  invoke.mockImplementation(async (cmd: string) => (cmd === "computer_screenshot" ? shot : cmd === "computer_element" ? "Clicked element 3." : undefined));
});

describe("toNativeAction", () => {
  it("maps clicks with their button, count and held modifiers", () => {
    expect(toNativeAction({ action: "left_click", coordinate: [5, 6] })).toEqual({ kind: "click", x: 5, y: 6, button: "left", modifiers: undefined });
    expect(toNativeAction({ action: "double_click", coordinate: [1, 2], text: "ctrl" })).toMatchObject({ count: 2, modifiers: "ctrl" });
    expect(toNativeAction({ action: "right_click" })).toEqual({ kind: "click", button: "right", modifiers: undefined });
  });

  it("turns scroll directions into signed wheel clicks", () => {
    expect(toNativeAction({ action: "scroll", coordinate: [0, 0], scroll_direction: "up", scroll_amount: 5 })).toMatchObject({ dx: 0, dy: -5 });
    expect(toNativeAction({ action: "scroll", scroll_direction: "right" })).toMatchObject({ dx: 3, dy: 0 });
  });

  it("says what is missing instead of acting", () => {
    expect(toNativeAction({ action: "left_click_drag", coordinate: [1, 1] })).toMatch(/start_coordinate/);
    expect(toNativeAction({ action: "key" })).toMatch(/needs text/);
    expect(toNativeAction({ action: "mouse_move" })).toMatch(/coordinate/);
  });

  it("caps hold_key at ten seconds", () => {
    expect(toNativeAction({ action: "hold_key", text: "shift", duration: 60 })).toEqual({ kind: "hold_key", keys: "shift", ms: 10_000 });
  });
});

describe("Computer tool", () => {
  it("acts, then answers with a fresh screenshot", async () => {
    const out = await run({ action: "left_click", coordinate: [100, 200] });
    expect(invoke).toHaveBeenCalledWith("computer_act", expect.objectContaining({ chat: "chat-1", action: { kind: "click", x: 100, y: 200, button: "left", modifiers: undefined } }));
    expect(out).toMatchObject({ kind: "shot", data: "AAAA" });
    expect((out as { text: string }).text).toContain("pointer at (10, 20)");
  });

  it("refuses screenshots for a model that can't see, but still acts", async () => {
    expect(await run({ action: "screenshot" }, false)).toMatchObject({ kind: "error" });
    const out = await run({ action: "key", text: "ctrl+s" }, false);
    expect(out).toMatchObject({ kind: "text" });
    expect(invoke).not.toHaveBeenCalledWith("computer_screenshot", expect.anything());
  });

  it("returns native errors as error text", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "computer_act") throw new Error("blocked");
    });
    expect(await run({ action: "type", text: "hi" })).toEqual({ kind: "error", message: "blocked" });
  });

  it("lists windows with their ids", async () => {
    invoke.mockImplementation(async (cmd: string) => cmd === "computer_windows" ? [{ id: 42, title: "Notepad", process: "notepad.exe", x: 0, y: 0, width: 1, height: 1, minimized: false, focused: true }] : undefined);
    const out = await run({ action: "list_windows" });
    expect((out as { text: string }).text).toContain('window_id 42: "Notepad" (notepad.exe) [focused]');
  });

  it("reads a window's controls and acts on one by number", async () => {
    invoke.mockImplementation(async (cmd: string) =>
      cmd === "computer_window_state"
        ? { windowId: 7, title: "Bloc de notas", tree: '[0] edit "Texto"\n[1] button "Guardar"', count: 2, truncated: false }
        : cmd === "computer_screenshot" ? shot : cmd === "computer_element" ? "Clicked element 1." : undefined,
    );
    const state = await run({ action: "get_window_state", window_id: 7 });
    expect((state as { text: string }).text).toContain('[1] button "Guardar"');
    await run({ action: "click_element", window_id: 7, element_index: 1, click_count: 2 });
    expect(invoke).toHaveBeenCalledWith("computer_element", { chat: "chat-1", window: 7, index: 1, action: "double_click", text: null, background: false });
    await run({ action: "set_value", window_id: 7, element_index: 0, text: "hola" });
    expect(invoke).toHaveBeenCalledWith("computer_element", { chat: "chat-1", window: 7, index: 0, action: "set_value", text: "hola", background: false });
    expect(await run({ action: "click_element", window_id: 7 })).toMatchObject({ kind: "error" });
  });

  it("says when a browser gave no controls of its page", async () => {
    const state = { windowId: 7, title: "Edge", tree: '[0] button "Back"', count: 1, truncated: false };
    invoke.mockImplementation(async (cmd: string) => (cmd === "computer_window_state" ? { ...state, pageMissing: true } : cmd === "computer_screenshot" ? shot : undefined));
    expect(((await run({ action: "get_window_state", window_id: 7 })) as { text: string }).text).toContain("read the window again");
    invoke.mockImplementation(async (cmd: string) => (cmd === "computer_window_state" ? { ...state, pageMissing: false } : cmd === "computer_screenshot" ? shot : undefined));
    expect(((await run({ action: "get_window_state", window_id: 7 })) as { text: string }).text).not.toContain("read the window again");
  });

  it("ends the holder's turn on Esc and lets go of the computer when a turn ends", async () => {
    await run({ action: "screenshot" });
    for (const h of stopHandlers) h({ payload: "chat-1" });
    expect(abortChatTurn).toHaveBeenCalledWith("chat-1");
    await run({ action: "screenshot" });
    releaseComputer("chat-1");
    expect(invoke).toHaveBeenCalledWith("computer_release", { chat: "chat-1" });
    invoke.mockClear();
    releaseComputer("chat-1");
    expect(invoke).not.toHaveBeenCalledWith("computer_release", expect.anything());
  });

  it("asks the permission gate before acting, and does nothing when denied", async () => {
    const gate = vi.fn(async () => false);
    const t = createComputerTool({ allowImages: true, nativeToolImages: true, sessionKey: "chat-1", gate } as unknown as ToolContext);
    const out = await t.execute!({ action: "left_click", coordinate: [1, 2] } as never, { toolCallId: "c2", messages: [] });
    expect(gate).toHaveBeenCalledWith("Computer", { action: "left_click", coordinate: [1, 2] });
    expect(out).toMatchObject({ kind: "error", message: expect.stringMatching(/Permission denied/) });
    expect(invoke).not.toHaveBeenCalledWith("computer_act", expect.anything());
  });

  it("refuses to act in plan mode even without a gate, but still looks", async () => {
    const t = createComputerTool({ allowImages: true, nativeToolImages: true, sessionKey: "chat-1", planMode: true } as unknown as ToolContext);
    const exec = (input: Record<string, unknown>) => t.execute!(input as never, { toolCallId: "c3", messages: [] });
    expect(await exec({ action: "type", text: "hi" })).toMatchObject({ kind: "error", message: expect.stringMatching(/plan mode/) });
    expect(invoke).not.toHaveBeenCalledWith("computer_act", expect.anything());
    expect(await exec({ action: "screenshot" })).toMatchObject({ kind: "shot" });
  });

  it("guides the user through a step and says what they answered", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "computer_screenshot" ? shot : cmd === "computer_teach_step" ? "next" : undefined));
    const out = await run({ action: "teach_step", window_id: 7, element_index: 2, text: " Pulsa Guardar " });
    expect(invoke).toHaveBeenCalledWith("computer_teach_step", {
      chat: "chat-1", window: 7, index: 2, display: expect.anything(), point: null, text: "Pulsa Guardar", next: "Next", end: "End", sharp: false,
    });
    expect(out).toMatchObject({ kind: "shot" });
    expect((out as { text: string }).text).toContain("The user pressed Next");
    expect(await run({ action: "teach_step", window_id: 7, element_index: 2 })).toMatchObject({ kind: "error", message: expect.stringMatching(/needs text/) });
    expect(await run({ action: "teach_step", text: "Aquí" })).toMatchObject({ kind: "error", message: expect.stringMatching(/coordinate/) });
  });

  it("takes the guide down when the turn stops", async () => {
    let answer: (a: string) => void = () => {};
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "computer_teach_step") return new Promise((r) => { answer = r; });
      if (cmd === "computer_teach_cancel") answer("gone");
      return cmd === "computer_screenshot" ? shot : undefined;
    });
    const stop = new AbortController();
    const t = createComputerTool({ allowImages: true, nativeToolImages: true, sessionKey: "chat-1", planMode: true } as unknown as ToolContext);
    const pending = t.execute!({ action: "teach_step", coordinate: [100, 50], text: "Aquí" } as never, { toolCallId: "c4", messages: [], abortSignal: stop.signal });
    await new Promise((r) => setTimeout(r, 0));
    expect(invoke).toHaveBeenCalledWith("computer_teach_step", expect.objectContaining({ window: null, index: null, point: [100, 50] }));
    stop.abort();
    expect(((await pending) as { text: string }).text).toContain("closed without an answer");
    expect(invoke).toHaveBeenCalledWith("computer_teach_cancel");
  });

  describe("on several displays", () => {
    const second = { ...shot, display: { ...display, index: 1, primary: false } };
    const exec = (chat: string, input: Record<string, unknown>) =>
      createComputerTool({ allowImages: true, nativeToolImages: true, sessionKey: chat } as unknown as ToolContext).execute!(input as never, { toolCallId: "d1", messages: [] });
    const calls = (cmd: string) => invoke.mock.calls.filter(([c]) => c === cmd).map(([, args]) => args as Record<string, unknown>);

    it("shows the display a window is on, and acts there next", async () => {
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => (cmd === "computer_screenshot" ? (args.window === 7 || args.display === 1 ? second : shot) : undefined));
      await exec("chat-two", { action: "focus_window", window_id: 7 });
      expect(calls("computer_screenshot")[0]).toMatchObject({ display: null, window: 7 });
      await exec("chat-two", { action: "left_click", coordinate: [5, 5] });
      expect(calls("computer_act")[0]).toMatchObject({ display: 1 });
      expect(calls("computer_screenshot")[1]).toMatchObject({ display: 1, window: null });
      await exec("chat-two", { action: "left_click", coordinate: [5, 5], display: 0 });
      expect(calls("computer_act")[1]).toMatchObject({ display: 0 });
    });

    it("goes back to the main display when the latest one was unplugged", async () => {
      invoke.mockImplementation(async (cmd: string) => (cmd === "computer_screenshot" ? second : undefined));
      await exec("chat-unplugged", { action: "screenshot", display: 1 });
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
        if (cmd === "computer_screenshot" && args.display === 1) throw new Error("There is no display 1: this computer has 1 (0 to 0).");
        return cmd === "computer_screenshot" ? shot : undefined;
      });
      expect(await exec("chat-unplugged", { action: "screenshot" })).toMatchObject({ kind: "shot" });
      expect(await exec("chat-unplugged", { action: "screenshot", display: 1 })).toMatchObject({ kind: "error" });
    });
  });

  it("works on a window in the background and shows that window alone", async () => {
    invoke.mockImplementation(async (cmd: string) =>
      cmd === "computer_element" ? "Pressed element 1 in the background." : cmd === "computer_window_shot" ? { data: "WIN", width: 800, height: 600 } : undefined,
    );
    const out = await run({ action: "click_element", window_id: 7, element_index: 1, background: true });
    expect(invoke).toHaveBeenCalledWith("computer_element", expect.objectContaining({ window: 7, index: 1, background: true }));
    expect(invoke).not.toHaveBeenCalledWith("computer_screenshot", expect.anything());
    expect(out).toMatchObject({ kind: "shot", data: "WIN" });
    expect((out as { text: string }).text).toContain("aren't screen coordinates");
  });

  it("types, presses keys and scrolls in a window from behind, never with the user's keyboard", async () => {
    invoke.mockImplementation(async (cmd: string) =>
      cmd === "computer_act_in_window" ? "Typed the text in the background." : cmd === "computer_window_shot" ? { data: "WIN", width: 800, height: 600 } : undefined,
    );
    const out = await run({ action: "type", text: "Ana", window_id: 7, element_index: 2, background: true });
    expect(invoke).toHaveBeenCalledWith("computer_act_in_window", { chat: "chat-1", window: 7, index: 2, action: { kind: "type", text: "Ana" } });
    expect(out).toMatchObject({ kind: "shot", data: "WIN" });
    await run({ action: "batch", actions: [{ action: "key", text: "Return", window_id: 7, background: true }, { action: "scroll", scroll_direction: "down", window_id: 7, background: true }] });
    expect(invoke).toHaveBeenCalledWith("computer_act_in_window", expect.objectContaining({ window: 7, index: null, action: { kind: "key", keys: "Return" } }));
    expect(invoke).toHaveBeenCalledWith("computer_act_in_window", expect.objectContaining({ action: expect.objectContaining({ kind: "scroll", dy: 3 }) }));
    for (const input of [{ action: "type", text: "x" }, { action: "left_click", coordinate: [1, 2] }, { action: "left_click_drag", start_coordinate: [1, 2], coordinate: [3, 4] }]) {
      expect(await run({ ...input, background: true })).toMatchObject({ kind: "error" });
    }
    expect(invoke).not.toHaveBeenCalledWith("computer_act", expect.anything());
    expect(invoke).not.toHaveBeenCalledWith("computer_screenshot", expect.anything());
  });

  it("says what was done in the background even without a picture", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "computer_window_shot") throw new Error("That window is minimized.");
      return cmd === "computer_element" ? "Pressed element 1 in the background." : undefined;
    });
    const out = await run({ action: "click_element", window_id: 7, element_index: 1, background: true });
    expect(out).toMatchObject({ kind: "text", text: expect.stringMatching(/Pressed element 1[^]*minimized/) });
  });

  it("never presses the keys that turn on the microphone", async () => {
    vi.stubGlobal("navigator", { userAgent: "Windows" });
    try {
      expect(await run({ action: "key", text: "Win+H" })).toMatchObject({ kind: "error", message: expect.stringMatching(/microphone/) });
      expect(await run({ action: "batch", actions: [{ action: "key", text: "super+h" }] })).toMatchObject({ text: expect.stringMatching(/microphone/) });
      expect(invoke).not.toHaveBeenCalledWith("computer_act", expect.anything());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sends the screenshot to the model as an image", () => {
    const o = computerModelOutput({ kind: "shot", text: "Screenshot", data: "AAAA", mediaType: "image/jpeg" }, true);
    expect(o).toEqual({ type: "content", value: [{ type: "text", text: "Screenshot" }, { type: "image-data", data: "AAAA", mediaType: "image/jpeg" }] });
  });
});

describe("a batch", () => {
  const actions = [
    { action: "left_click", coordinate: [100, 200] },
    { action: "type", text: "Ana" },
    { action: "key", text: "Return" },
  ];
  const acts = () => invoke.mock.calls.filter(([c]) => c === "computer_act").map(([, a]) => (a as { action: { kind: string } }).action.kind);

  it("runs its steps in order and looks once, at the end", async () => {
    const out = await run({ action: "batch", actions });
    expect(acts()).toEqual(["click", "type", "key"]);
    expect(invoke.mock.calls.filter(([c]) => c === "computer_screenshot")).toHaveLength(1);
    expect(invoke.mock.calls.at(-1)?.[0]).toBe("computer_screenshot");
    expect((out as { text: string }).text).toContain("3. Done: key.");
  });

  it("stops at the first step that fails, and says what was and wasn't done", async () => {
    invoke.mockImplementation(async (cmd: string, args: { action?: { kind: string } }) => {
      if (cmd === "computer_act" && args.action?.kind === "type") throw new Error("blocked");
      return cmd === "computer_screenshot" ? shot : undefined;
    });
    const out = await run({ action: "batch", actions });
    expect(acts()).toEqual(["click", "type"]);
    expect(out).toMatchObject({ kind: "shot", text: expect.stringMatching(/1\. Done: left_click\.\n2\. type failed: blocked\nThe 1 after it wasn't done\./) });
  });

  it("does nothing more once the turn stops", async () => {
    const stop = new AbortController();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "computer_act") stop.abort();
      return cmd === "computer_screenshot" ? shot : undefined;
    });
    const t = createComputerTool({ allowImages: true, nativeToolImages: true, sessionKey: "chat-1" } as unknown as ToolContext);
    const out = await t.execute!({ action: "batch", actions } as never, { toolCallId: "b1", messages: [], abortSignal: stop.signal });
    expect(acts()).toEqual(["click"]);
    expect(out).toMatchObject({ kind: "error", message: expect.stringMatching(/Stopped before acting/) });
  });

  it("ends on Esc for an agent whose calls bring no signal, even in the middle of a wait", async () => {
    const call = handleComputerMcp(
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "computer", arguments: { action: "batch", actions: [{ action: "wait", duration: 30 }, ...actions] } } },
      "chat-esc",
    ) as Promise<{ result: { isError?: boolean; content: { text: string }[] } }>;
    await vi.waitFor(() => expect(stopHandlers.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 0));
    for (const h of stopHandlers) h({ payload: "chat-esc" });
    expect((await call).result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/Stopped before acting/) }] });
    expect(acts()).toEqual([]);
  });

  it("takes only what can go in one, and at least a step", () => {
    const ok = (steps: unknown[]) => computerInputSchema.safeParse({ action: "batch", actions: steps }).success;
    expect(ok(actions)).toBe(true);
    expect(ok([])).toBe(false);
    expect(ok([{ action: "batch", actions }])).toBe(false);
    expect(ok([{ action: "screenshot" }])).toBe(false);
  });

  it("is allowed only when each of its steps is", () => {
    const check = (steps: unknown[], mode: string, rules: Parameters<typeof checkPermission>[3] = []) => checkPermission("Computer", { action: "batch", actions: steps }, mode as never, rules);
    expect(check(actions, "auto")).toBe("allow");
    expect(check(actions, "ask")).toBe("ask");
    expect(check(actions, "plan")).toBe("deny");
    expect(check(actions, "skip", [{ toolName: "Computer", ruleContent: "type", behavior: "deny" }])).toBe("deny");
    expect(check(actions, "ask", [{ toolName: "Computer", behavior: "allow" }])).toBe("allow");
    expect(checkPermission("mcp__nyxs-computer__computer", { action: "batch", actions }, "ask", [])).toBe("ask");
  });

  it("names its steps", () => {
    expect(describeComputerCall({ action: "batch", actions })).toBe('left_click (100, 200) → type "Ana" → key "Return"');
  });
});

describe("systemShortcut", () => {
  it("knows the shortcuts that act on the computer, however they are written", () => {
    expect(systemShortcut("Win+Shift+S", "windows")).toBe("system");
    expect(systemShortcut("shift_l+super+s", "windows")).toBe("system");
    expect(systemShortcut("ctrl+a win+r", "windows")).toBe("system");
    expect(systemShortcut("meta+h", "windows")).toBe("microphone");
    expect(systemShortcut("cmd+ctrl+q", "macos")).toBe("system");
  });

  it("leaves an app's own shortcuts alone", () => {
    for (const keys of ["ctrl+s", "ctrl+shift+s", "alt+F4", "win", "Return"]) expect(systemShortcut(keys, "windows")).toBeNull();
    for (const keys of ["cmd+r", "cmd+h", "cmd+shift+s"]) expect(systemShortcut(keys, "macos")).toBeNull();
  });

  it("makes Auto ask, but not a mode that skips permissions", () => {
    vi.stubGlobal("navigator", { userAgent: "Windows" });
    try {
      const check = (text: string, mode: string) => checkPermission("Computer", { action: "key", text }, mode as never, []);
      expect(check("win+l", "auto")).toBe("ask");
      expect(check("ctrl+s", "auto")).toBe("allow");
      expect(check("win+l", "skip")).toBe("allow");
      expect(checkPermission("Computer", { action: "batch", actions: [{ action: "key", text: "win+r" }] }, "auto", [])).toBe("ask");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Computer permissions", () => {
  const check = (action: string, mode: string) => checkPermission("Computer", { action }, mode as never, []);

  it("lets the agent look without asking", () => {
    expect(check("screenshot", "ask")).toBe("allow");
    expect(check("list_windows", "plan")).toBe("allow");
  });

  it("asks before using the mouse or keyboard unless the mode acts alone", () => {
    expect(check("left_click", "ask")).toBe("ask");
    expect(check("type", "acceptEdits")).toBe("ask");
    expect(check("type", "plan")).toBe("deny");
    expect(check("key", "auto")).toBe("allow");
    expect(check("key", "skip")).toBe("allow");
  });

  it("honors rules on the action", () => {
    expect(permissionKey("Computer", { action: "type" })).toBe("type");
    expect(checkPermission("Computer", { action: "type" }, "ask", [{ toolName: "Computer", behavior: "allow" }])).toBe("allow");
    expect(checkPermission("Computer", { action: "key" }, "skip", [{ toolName: "Computer", ruleContent: "key", behavior: "deny" }])).toBe("deny");
  });
});

describe("computer MCP server", () => {
  it("lists one tool with a JSON schema and runs it for the asking chat", async () => {
    const list = (await handleComputerMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as { result: { tools: { name: string; inputSchema: { properties: Record<string, unknown> } }[] } };
    expect(list.result.tools.map((t) => t.name)).toEqual(["computer"]);
    expect(Object.keys(list.result.tools[0].inputSchema.properties)).toContain("element_index");
    const call = (await handleComputerMcp(
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "computer", arguments: { action: "screenshot" } } },
      "chat-9",
    )) as { result: { content: { type: string }[] } };
    expect(call.result.content.map((c) => c.type)).toEqual(["text", "image"]);
    expect(invoke).toHaveBeenCalledWith("computer_screenshot", { chat: "chat-9", display: null, window: null, region: null, sharp: false });
  });

  it("gives Claude Code the larger screenshot, and takes its coordinates in it", async () => {
    const call = (args: Record<string, unknown>) =>
      handleComputerMcp({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "computer", arguments: args } }, "chat-claude", true);
    await call({ action: "screenshot" });
    await call({ action: "left_click", coordinate: [700, 400] });
    expect(invoke).toHaveBeenCalledWith("computer_screenshot", expect.objectContaining({ chat: "chat-claude", sharp: true }));
    expect(invoke).toHaveBeenCalledWith("computer_act", expect.objectContaining({ chat: "chat-claude", sharp: true }));
  });

  it("refuses everything but looking while the chat is in plan mode", async () => {
    const { noteVideoChatTurn } = await import("@/lib/video/videoControl");
    noteVideoChatTurn("chat-plan", "plan");
    try {
      const call = (action: string) =>
        handleComputerMcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "computer", arguments: { action, text: "x" } } }, "chat-plan") as Promise<{
          result: { content: { text: string }[]; isError?: boolean };
        }>;
      const typed = await call("type");
      expect(typed.result.isError).toBe(true);
      expect(typed.result.content[0].text).toMatch(/plan mode/);
      expect(invoke).not.toHaveBeenCalledWith("computer_act", expect.anything());
      expect((await call("screenshot")).result.isError).toBeUndefined();
    } finally {
      noteVideoChatTurn("chat-plan", "ask");
    }
  });

  it("is gated like the built-in tool", () => {
    const name = "mcp__nyxs-computer__computer";
    expect(checkPermission(name, { action: "get_window_state" }, "ask", [])).toBe("allow");
    expect(checkPermission(name, { action: "click_element" }, "ask", [])).toBe("ask");
  });
});

describe("describeComputerCall", () => {
  it("names the action and its target", () => {
    expect(describeComputerCall({ action: "left_click", coordinate: [3, 4] })).toBe("left_click (3, 4)");
    expect(describeComputerCall({ action: "type", text: "hola" })).toBe('type "hola"');
    expect(describeComputerCall({ action: "scroll", scroll_direction: "up", coordinate: [1, 2] })).toBe("scroll up (1, 2)");
    expect(describeComputerCall({ action: "teach_step", window_id: 7, element_index: 2, text: "Pulsa Guardar" })).toBe('teach_step [2] "Pulsa Guardar"');
    expect(describeComputerCall({ action: "teach_step", coordinate: [100, 50], text: "Aquí" })).toBe('teach_step "Aquí" (100, 50)');
  });
});

describe("the Computer tool's description per desktop", () => {
  it("speaks macOS on a Mac and Windows on Windows", async () => {
    const { getComputerDescription } = await import("@/tools/Computer/prompt");
    const mac = getComputerDescription("Bash", "macos");
    expect(mac).toContain("cmd+space");
    expect(mac).toContain("Accessibility");
    expect(mac).toContain("Finder");
    expect(mac).not.toMatch(/UI Automation|ctrl\+|Start-Process/);
    const win = getComputerDescription("Bash", "windows");
    expect(win).toContain("UI Automation");
    expect(win).toContain("ctrl+s");
    expect(win).not.toMatch(/cmd\+|Finder/);
  });
});
