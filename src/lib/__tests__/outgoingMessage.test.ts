import { describe, it, expect } from "vitest";
import type { SendPayload } from "@/components/ui/claude-style-chat-input";
import { chatHistory } from "@/lib/chatHistory";
import { outgoingMessage } from "@/lib/outgoingMessage";

const payload = (message: string, pasted: string[] = []): SendPayload => ({
  message,
  files: [],
  pastedContent: pasted.map((content, i) => ({ id: `p${i}`, content, timestamp: new Date(0) })),
  model: "m",
  isThinkingEnabled: false,
});

describe("outgoingMessage", () => {
  it("sends nothing for an empty message", async () => {
    expect(await outgoingMessage(payload("   "))).toBeNull();
  });

  it("gives the text files and says the others can't be opened where nothing is saved", async () => {
    const file = (name: string, content: BlobPart, type: string) => ({ id: name, file: new File([content], name, { type }), type, preview: null, uploadStatus: "complete" });
    const files = [file("log.txt", "boom", "text/plain"), file("a.pdf", new Uint8Array([0, 1, 2]), "application/pdf")];
    const out = (await outgoingMessage({ ...payload("mira"), files }, undefined, { saveFiles: false }))!;
    expect(out.modelText).toContain("boom");
    expect(out.modelText).toContain("could not be saved for you to open");
  });

  it("shows the typed text and gives the model the pasted text too", async () => {
    const out = (await outgoingMessage(payload("  arregla esto ", ["error en la línea 3"])))!;
    expect(out.userMessage).toMatchObject({ role: "user", content: "arregla esto", pasted: ["error en la línea 3"] });
    expect(out.modelText).toBe("arregla esto\n\n<pasted-text>\nerror en la línea 3\n</pasted-text>");
    expect(out.titleText).toBe("arregla esto");
    expect(out.modelImages).toBeUndefined();
  });

  it("shows a command's label instead of its expanded text", async () => {
    const out = (await outgoingMessage(payload("Read the plan.md file and apply it"), "Apply plan"))!;
    expect(out.userMessage.content).toBe("Apply plan");
    expect(out.modelText).toBe("Read the plan.md file and apply it");
  });

  it("takes what was drawn over the video: its text and its picture, also without a word", async () => {
    const drawing = {
      width: 100,
      height: 100,
      marks: [{ n: 1, tool: "pen" as const, color: "#ff0000", frame: 3, shape: { kind: "point" as const, at: { x: 5, y: 6 } }, clips: [] }],
      pictures: [{ frame: 3, width: 10, height: 10, dataUrl: "data:image/jpeg;base64,AA", view: { x: 0, y: 0, width: 100, height: 100 }, marks: [1] }],
    };
    const video = { slug: "trip", compositionId: "Main", fps: 30, clips: [], playhead: 3, inPoint: null, outPoint: null, drawing };
    const out = (await outgoingMessage({ ...payload(""), video }))!;
    expect(out.modelText).toContain("Mark 1: red #ff0000 point at (5, 6)");
    expect(out.modelImages).toEqual([{ mediaType: "image/jpeg", dataUrl: "data:image/jpeg;base64,AA", name: "drawing.jpg" }]);
    // The picture isn't one of the user's own: it stays with the drawing.
    expect(out.userMessage.images).toBeUndefined();
    expect(out.userMessage.video?.drawing).toEqual(drawing);
    // Later turns read it from the saved message.
    const { history } = chatHistory([out.userMessage]);
    expect(history[0].content).toBe(out.modelText);
    expect(history[0].images).toEqual(out.modelImages);
    expect(await outgoingMessage({ ...payload(""), video: { ...video, drawing: undefined } })).toBeNull();
  });

  it("names the chat after the pasted text when nothing was typed", async () => {
    expect((await outgoingMessage(payload("", ["un log largo"])))!.titleText).toBe("un log largo");
  });
});
