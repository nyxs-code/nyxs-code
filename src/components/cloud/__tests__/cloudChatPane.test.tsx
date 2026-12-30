// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import type { CloudChatPane as Pane } from "@/components/cloud/CloudChatPane";
import { FakeCloud } from "@/lib/cloud/__tests__/fakeCloud";

const back = vi.hoisted(() => ({ cloud: null as unknown as FakeCloud }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (url: string, init: RequestInit) => back.cloud.fetch(url, init as never) }));
vi.mock("@/lib/auth", async (load) => ({ ...(await load<object>()), getToken: async () => "tok", checkSession: async () => {} }));
vi.mock("@/lib/ipc", async (load) => ({ ...(await load<object>()), invoke: async () => null }));
vi.mock("@/lib/cloud/deviceName", async (load) => ({ ...(await load<object>()), deviceName: () => "Casa", useDeviceName: () => "Casa" }));

const { CloudChatPane } = await import("@/components/cloud/CloudChatPane");
const { settledSession } = await import("@/lib/cloud/cloudPane");
const { CloudSessions } = await import("@/lib/cloud/cloudSessions");
const { cloudSessionsApi } = await import("@/lib/cloud/cloudSessionsApi");
const { setCloudSessions } = await import("@/lib/cloud/cloudAccount");
const { loadSettings } = await import("@/lib/settings");
const { getTranslations } = await import("@/lib/i18n");
const tr = getTranslations("en-US");
const t = tr.cloudSessions;

const MODEL = { id: "anthropic:opus", name: "Opus", description: "", provider: "anthropic" };
type Props = ComponentProps<typeof Pane>;
const props = (send: Props["send"]): Props =>
  ({
    id: "s1",
    send,
    settings: loadSettings(),
    findOpen: false,
    onCloseFind: () => {},
    openReview: () => {},
    createPr: () => {},
    transcript: {
      zoom: 1,
      widthClass: "max-w-3xl",
      commandRunEnv: { workspace: "/code/app", openView: () => {} },
      restorableMsgIds: new Set(["m1"]),
      onOpenView: () => {},
      onRevert: () => {},
      onRetry: () => {},
      onContinue: () => {},
      onEdit: () => {},
      onFork: () => {},
      onReviewChanges: () => {},
      onReplyToSelection: () => {},
      queue: { items: [], delivering: [], paused: false, onEdit: () => {}, onRemove: () => {}, onSendNow: () => {}, onResume: () => {} },
    },
    prompts: { widthClass: "", planReady: false, onApplyPlan: () => {}, onRespondPermission: () => {}, onAnswerQuestion: () => {} },
    input: { models: [MODEL], selectedModel: MODEL.id, onModelChange: () => {}, onSendMessage: send, workspace: "/code/app", commands: [{ name: "compact", description: "" }, { name: "commit", description: "" }] },
  }) as unknown as Props;

const copies = { list: async () => [], read: async () => "", write: async () => {}, remove: async () => {} };
let store: InstanceType<typeof CloudSessions>;
let stop = () => {};
beforeEach(async () => {
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (v: string) => v });
  Element.prototype.scrollTo ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
  back.cloud = new FakeCloud();
  store = new CloudSessions({ api: cloudSessionsApi, copies, device: () => "Casa", times: { retryMin: 5, retryMax: 10, grace: 30 } });
  setCloudSessions(store);
  stop = store.start();
  await store.create({ id: "s1", title: "Arreglar el login", settings: {} }, { id: "m1", text: "hola" });
});
afterEach(() => {
  cleanup();
  stop();
  setCloudSessions(null);
});

const working = () => {
  back.cloud.take("s1", "m1");
  back.cloud.event("s1", "status", { status: "working" });
  back.cloud.event("s1", "message", { message: { id: "r1", role: "assistant", content: "Voy", streaming: true, startedAt: Date.now() } });
};
const body = () => document.body.textContent ?? "";

describe("a session in the cloud on screen", () => {
  it("draws what is written without drawing the pane with each word", async () => {
    render(<CloudChatPane {...props(vi.fn())} />);
    await screen.findByText("hola");
    await act(async () => working());
    await waitFor(() => expect(body()).toContain("Voy"));
    // What the pane is told, on its own: the row being written gets the words by itself.
    const told = vi.fn();
    const leave = settledSession(store, "s1").subscribe(told);
    const heard = vi.fn();
    const off = store.subscribe("s1", heard);
    let text = "Voy";
    for (let i = 0; i < 30; i++) {
      const add = ` p${i}`;
      await act(async () => back.cloud.delta("s1", { messages: [{ id: "r1", text: { at: text.length, add } }] }));
      text += add;
    }
    await waitFor(() => expect(body()).toContain("p29"));
    expect(heard.mock.calls.length).toBeGreaterThanOrEqual(25);
    expect(told.mock.calls.length).toBeLessThanOrEqual(2);
    off();
    leave();
    // Ends whole, also in the pane, and stays finished.
    await act(async () => {
      back.cloud.event("s1", "patch", { id: "r1", text: { at: 0, add: "Ya está" }, unset: ["streaming"] });
      back.cloud.event("s1", "status", { status: "done" });
    });
    await waitFor(() => expect(body()).toContain("Ya está"));
    expect(body()).not.toContain("p29");
  });

  it("stops, answers and writes to the cloud", async () => {
    const send = vi.fn(async () => {});
    const user = userEvent.setup();
    render(<CloudChatPane {...props(send)} />);
    await screen.findByText("hola");
    await act(async () => working());
    await waitFor(() => expect(body()).toContain("Voy"));
    // Enter with the agent at work: there is no queue on this PC.
    await user.type(screen.getByRole("textbox"), "y esto{Enter}");
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ message: "y esto", model: MODEL.id }));
    await user.click(screen.getByRole("button", { name: tr.chatInput.stop }));
    await waitFor(() => expect(back.cloud.asked("s1", "stop")).toHaveLength(1));

    await act(async () => {
      back.cloud.event("s1", "question", { id: "q1", questions: [{ question: "¿Qué base?", header: "Base", options: [{ label: "Postgres", description: "" }, { label: "SQLite", description: "" }] }] });
      back.cloud.event("s1", "status", { status: "needs_input" });
    });
    await user.click(await screen.findByText("Postgres"));
    await user.click(screen.getByRole("button", { name: new RegExp(tr.question.send) }));
    await waitFor(() => expect(back.cloud.asked("s1", "answer").map((a) => a.data.answers)).toEqual([[{ question: "¿Qué base?", answer: "Postgres" }]]));
    expect(screen.queryByText("¿Qué base?")).toBeNull();
  });

  it("doesn't offer what needs the conversation here", async () => {
    render(<CloudChatPane {...props(vi.fn())} />);
    await screen.findByText("hola");
    await act(async () => {
      working();
      back.cloud.event("s1", "patch", { id: "r1", text: { at: 0, add: "Hecho" }, unset: ["streaming"] });
      back.cloud.event("s1", "status", { status: "done" });
    });
    await waitFor(() => expect(body()).toContain("Hecho"));
    for (const name of [tr.chatUi.fork, tr.chatUi.retry, tr.chatUi.edit, tr.message.rewindToHere]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getByText(t.name)).toBeTruthy();
  });

  it("shows what fills the context as its computer measured it, with what was said since", async () => {
    const ci = tr.chatInput;
    const user = userEvent.setup();
    render(<CloudChatPane {...props(vi.fn())} />);
    await screen.findByText("hola");
    await act(async () => {
      working();
      back.cloud.event("s1", "chat", { set: { model: MODEL.id, contextTokens: 30_000 } });
      back.cloud.event("s1", "context", {
        model: MODEL.id,
        tokens: 30_000,
        details: {
          categories: [
            { id: "system-tools", name: "System tools", tokens: 20_000, kind: "used" },
            { id: "messages", name: "Messages", tokens: 10_000, kind: "used" },
            { id: "skills", name: "Skills", tokens: 2_000, kind: "used", children: [{ name: "review", tokens: 2_000 }] },
          ],
          totalTokens: 32_000,
          maxTokens: 1_000_000,
        },
      });
    });
    await user.click(screen.getByRole("button", { name: ci.contextWindow }));
    const panel = await screen.findByRole("dialog", { name: ci.ctxTitle });
    expect(panel.textContent).toContain("32K / 1M");
    for (const label of [ci.ctxSystemTools, ci.ctxMessages, ci.ctxSkills, ci.ctxFree]) expect(panel.textContent).toContain(label);
    // Open, it goes on with the conversation.
    await act(async () => back.cloud.event("s1", "chat", { set: { contextTokens: 45_000 } }));
    await waitFor(() => expect(panel.textContent).toContain("47K / 1M"));
    expect(panel.textContent).toContain("25K");
  });

  it("says where a message came from, and only there", async () => {
    await store.send("s1", { id: "m2", text: "otro" });
    back.cloud.sessions.get("s1")!.asks.find((a) => a.id === "m2")!.device = "Trabajo";
    render(<CloudChatPane {...props(vi.fn())} />);
    await act(async () => {
      back.cloud.take("s1", "m1");
      back.cloud.take("s1", "m2");
    });
    await waitFor(() => expect(screen.getAllByText("from Trabajo")).toHaveLength(1));
    expect(screen.queryByText("from Casa")).toBeNull();
  });

  it("says there is no connection, and that a wiped computer's session can only be read", async () => {
    const { container } = render(<CloudChatPane {...props(vi.fn())} />);
    await screen.findByText("hola");
    await waitFor(() => expect(store.getSession("s1")!.offline).toBe(false));
    back.cloud.down = true;
    await act(async () => back.cloud.cut());
    await screen.findByText(t.offline);
    back.cloud.down = false;
    await waitFor(() => expect(screen.queryByText(t.offline)).toBeNull());
    const kept = back.cloud.sessions.get("s1")!;
    kept.row.readOnly = "wiped";
    await act(async () => back.cloud.event("s1", "status", { status: "stopped" }));
    await screen.findByText(t.wiped);
    expect(container.querySelector("textarea")).toBeNull();
  });

  it("can only be read once it is in another computer, or on its way to one", async () => {
    const openHere = vi.fn();
    const { rerender } = render(<CloudChatPane {...props(vi.fn())} />);
    await screen.findByText("hola");
    expect(screen.queryByRole("textbox")).not.toBeNull();
    await act(async () => void (await back.cloud.fetch("https://x/api/cloud/sessions/s1/handoff", { method: "POST", body: JSON.stringify({ id: "h", device: "Trabajo" }) })));
    await waitFor(() => expect(body()).toContain(t.takingIt.replace("{device}", "Trabajo")));
    expect(screen.queryByRole("textbox")).toBeNull();
    back.cloud.handed("s1", {});
    await act(async () => void (await back.cloud.fetch("https://x/api/cloud/sessions/s1/handoff/done", { method: "POST", body: JSON.stringify({ id: "h" }) })));
    await waitFor(() => expect(body()).toContain(t.goesOnIn.replace("{device}", "Trabajo")));
    expect(screen.queryByRole("button", { name: t.openIt })).toBeNull();
    rerender(<CloudChatPane {...props(vi.fn())} openHere={openHere} />);
    await userEvent.click(screen.getByRole("button", { name: t.openIt }));
    expect(openHere).toHaveBeenCalled();
  });

  it("shows the pictures of a reply from the server, and says which one isn't there", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:1", revokeObjectURL: () => {} }));
    render(<CloudChatPane {...props(vi.fn())} />);
    await screen.findByText("hola");
    back.cloud.take("s1", "m1");
    const named = "Antes:\n\n![captura](shots/a.png)\n\nDespués:\n\n![perdida](shots/b.png)";
    await act(async () => back.cloud.event("s1", "message", { message: { id: "r1", role: "assistant", content: named } }));
    // Named before its file got there.
    await screen.findByRole("img", { name: "captura" });
    expect(document.querySelector('img[alt="captura"]')).toBeNull();
    back.cloud.sessions.get("s1")!.files.set("f1", { type: "image/png", data: new Uint8Array([1, 2, 3]) });
    const cloudFiles = { "shots/a.png": { fid: "f1", name: "a.png", mime: "image/png", size: 3 }, "shots/b.png": { missing: "gone" } };
    await act(async () => back.cloud.event("s1", "patch", { id: "r1", set: { cloudFiles } }));
    await waitFor(() => expect(document.querySelector('img[alt="captura"]')?.getAttribute("src")).toBe("blob:1"));
    expect(screen.getByText("perdida")).not.toBeNull();
  });
});
