// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VISUAL_PROMPT_EVENT } from "@/lib/visualBridge";

const disk = vi.hoisted(() => ({ text: "uno\ndos\ntres" }));
vi.mock("@/lib/ipc", () => ({
  invoke: async (cmd: string) => (cmd === "agent_read_text" ? disk.text : cmd === "agent_file_mtime" ? 1 : null),
}));

import { FileEditor } from "../FileEditor";
import { addDiffComment, clearDiffComments, diffComments } from "@/lib/diffComments";
import { getLanguage, getTranslations } from "@/lib/i18n";

const t = getTranslations(getLanguage()).diffComments;
const WS = "/ws";
const editor = (text = disk.text, workspace: string | null = WS) => (
  <FileEditor path="/ws/src/a.txt" rel="src/a.txt" workspace={workspace} diskText={text} diskMtime={1} readOnly={false} />
);
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

const sent: string[] = [];
const onSent = (e: Event) => void sent.push((e as CustomEvent<string>).detail);
beforeEach(() => {
  sent.length = 0;
  disk.text = "uno\ndos\ntres";
  window.addEventListener(VISUAL_PROMPT_EVENT, onSent);
});
afterEach(() => {
  window.removeEventListener(VISUAL_PROMPT_EVENT, onSent);
  clearDiffComments(WS);
  cleanup();
});

const write = async (line: number, text: string) => {
  fireEvent.click(screen.getAllByRole("button", { name: t.add })[line - 1]);
  fireEvent.change(screen.getByPlaceholderText(t.placeholder), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: t.save }));
  await settle();
};

describe("comments on a file's lines", () => {
  it("goes to the agent with its file, line and code", async () => {
    render(editor());
    await write(2, "¿Por qué dos?");
    expect(diffComments(WS)).toMatchObject([{ path: "src/a.txt", line: 2, code: "dos", text: "¿Por qué dos?" }]);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(t.send) }));
    await vi.waitFor(() => expect(sent).toEqual([`${t.introFiles}\n\n\`src/a.txt:2\`\n> dos\n¿Por qué dos?`]));
    expect(diffComments(WS)).toEqual([]);
  });

  it("leaves a mark on the line, which opens the comment", async () => {
    render(editor());
    await write(1, "Renombrar");
    expect(screen.queryByText("Renombrar")).toBeNull();
    const mark = screen.getAllByRole("button", { name: t.countOne })[0];
    fireEvent.click(mark);
    expect(screen.getByText("Renombrar")).toBeTruthy();
    fireEvent.click(mark);
    expect(screen.queryByText("Renombrar")).toBeNull();
  });

  it("follows its line when the file changes on disk", async () => {
    const view = render(editor());
    await write(3, "Ojo");
    disk.text = "cero\nuno\ndos\ntres";
    view.rerender(editor());
    await vi.waitFor(() => expect(diffComments(WS)[0].line).toBe(4));
  });

  it("is sent with the ones on the changes, under their heading", async () => {
    render(editor());
    await write(1, "Aquí");
    act(() => void addDiffComment(WS, { path: "b.ts", side: "old", line: 9, code: "x", text: "Allí" }));
    fireEvent.keyDown(screen.getByLabelText("/ws/src/a.txt"), { key: "Enter", ctrlKey: true });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].startsWith(t.intro)).toBe(true);
    expect(sent[0]).toContain("Aquí");
    expect(sent[0]).toContain("Allí");
  });

  it("isn't offered outside a project", () => {
    render(editor(disk.text, null));
    expect(screen.queryAllByRole("button", { name: t.add })).toHaveLength(0);
  });
});
