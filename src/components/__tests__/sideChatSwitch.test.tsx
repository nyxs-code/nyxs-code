// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SideTurn } from "@/lib/sideChat";

let asked: { signal: AbortSignal; onDelta: (d: string) => void; turns: SideTurn[] } | null = null;
vi.mock("@/lib/sideChat", async (orig) => ({
  ...(await orig<typeof import("@/lib/sideChat")>()),
  askSideQuestion: (o: { signal: AbortSignal; onDelta: (d: string) => void; turns: SideTurn[] }) => {
    asked = o;
    return new Promise<boolean>(() => {});
  },
}));

const { SideChatPane } = await import("@/components/SideChat");
const { closeSideChat, setSideChatFor, sideSessionOf } = await import("@/lib/sideChat");

afterEach(cleanup);
// jsdom lays nothing out, so elements can't scroll or change size.
Element.prototype.scrollTo = () => {};
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const props = {
  messages: [],
  modelId: "m",
  settings: {} as never,
  input: { models: [] },
  onToggleMaximize: () => {},
  maximized: false,
};

function askIn(chatId: string, question: string) {
  act(() => setSideChatFor(chatId));
  const view = render(<SideChatPane chatId={chatId} {...props} />);
  const box = view.container.querySelector("textarea")!;
  fireEvent.change(box, { target: { value: question } });
  fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
  return view;
}

describe("what's attached to a side question", () => {
  /** Pastes into the side chat's box and sends what's in it. */
  async function pasteAndSend(chatId: string, clipboardData: object) {
    asked = null;
    act(() => setSideChatFor(chatId));
    const view = render(<SideChatPane chatId={chatId} {...props} />);
    const box = view.container.querySelector("textarea")!;
    fireEvent.paste(box, { clipboardData });
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
    await vi.waitFor(() => expect(asked).not.toBeNull());
    return view;
  }

  it("sends a pasted screenshot, also without a word, and shows it in the conversation", async () => {
    URL.createObjectURL ??= () => "blob:x";
    URL.revokeObjectURL ??= () => {};
    const shot = new File([new Uint8Array([1, 2, 3])], "captura.png", { type: "image/png" });
    const view = await pasteAndSend("img", { items: [{ kind: "file", getAsFile: () => shot }], getData: () => "" });
    const image = { mediaType: "image/png", dataUrl: "data:image/png;base64,AQID", name: "captura.png" };
    expect(asked!.turns).toEqual([expect.objectContaining({ role: "user", images: [image] })]);
    await vi.waitFor(() => expect(view.container.querySelector(`img[src="${image.dataUrl}"]`)).not.toBeNull());
  });

  it("sends a long pasted text", async () => {
    const log = "error ".repeat(100);
    await pasteAndSend("txt", { items: [], getData: () => log });
    expect(asked!.turns[0].modelText).toContain(log);
  });
});

describe("each session's side chat", () => {
  it("keeps its answer in its own session when another session opens", () => {
    const view = askIn("a", "¿qué hace esto?");
    expect(asked).not.toBeNull();
    view.unmount();
    act(() => setSideChatFor("b"));
    act(() => asked!.onDelta("la respuesta de a"));
    expect(sideSessionOf("b").turns).toEqual([]);
    expect(sideSessionOf("a").turns.at(-1)).toMatchObject({ role: "assistant", content: "la respuesta de a" });
  });

  it("stops its answer when it's closed, and doesn't bring the conversation back", () => {
    askIn("c", "¿y esto?");
    act(() => closeSideChat());
    expect(asked!.signal.aborted).toBe(true);
    act(() => asked!.onDelta("tarde"));
    expect(sideSessionOf("c").turns).toEqual([]);
  });
});
