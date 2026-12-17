// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn(async (cmd: string) => (cmd === "agent_bg_list" || cmd === "agent_bg_clear" ? [] : null)));

vi.mock("@/lib/ipc", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@/lib/i18n", () => ({
  // Any text shows as its key.
  useTranslations: () => new Proxy({}, { get: () => new Proxy({}, { get: (_, key: string) => key }) }),
}));

import { BackgroundTasksView } from "../BackgroundTasksView";
import { getTaskRegistry } from "@/lib/taskRegistrySingleton";

afterEach(() => {
  cleanup();
  getTaskRegistry().reset();
});

describe("BackgroundTasksView", () => {
  it("lists the background sub-agents its own session started, with their report once done", async () => {
    const registry = getTaskRegistry();
    registry.create("t1", "Audit the parser", undefined, "chat-1");
    registry.create("t2", "Another session's task", undefined, "chat-2");
    registry.start("t1");
    registry.start("t2");
    render(<BackgroundTasksView sessionId="chat-1" workspace={null} />);
    await act(async () => {});

    expect(screen.getByText("Audit the parser")).toBeTruthy();
    expect(screen.queryByText("Another session's task")).toBeNull();

    act(() => {
      registry.appendOutput("t1", "Two unused exports.");
      registry.finish("t1", "done");
    });
    // Done, it moves to the finished group, which starts folded.
    if (!screen.queryByText("Audit the parser")) fireEvent.click(screen.getByText("finished"));
    fireEvent.click(screen.getByText("Audit the parser"));
    expect(screen.getByText("Two unused exports.")).toBeTruthy();
  });

  it("stops a running one from its row", async () => {
    const registry = getTaskRegistry();
    const controller = new AbortController();
    registry.create("t1", "Long scan", controller, "chat-1");
    registry.start("t1");
    render(<BackgroundTasksView sessionId="chat-1" workspace={null} />);
    await act(async () => {});

    act(() => fireEvent.click(screen.getByRole("button", { name: "stop" })));
    expect(controller.signal.aborted).toBe(true);
    expect(registry.get("t1")!.status).toBe("stopped");
  });
});
