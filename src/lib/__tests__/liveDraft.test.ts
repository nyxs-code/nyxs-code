import { describe, expect, it } from "vitest";
import { LiveDraft } from "@/lib/liveDraft";

describe("LiveDraft", () => {
  it("writes the transcript after the draft, each update replacing the previous one", () => {
    const d = new LiveDraft("Oye,");
    expect(d.update("revisa", "Oye,")).toBe("Oye, revisa");
    expect(d.update("revisa el login", "Oye, revisa")).toBe("Oye, revisa el login");
  });

  it("keeps what the user edits in a pause and goes on with what is said next", () => {
    const d = new LiveDraft("");
    const box = d.update("revisa el loguin", "");
    expect(box).toBe("revisa el loguin");
    expect(d.update("revisa el loguin y el registro", "revisa el login")).toBe("revisa el login y el registro");
    expect(d.update("revisa el loguin y el registro ya", "revisa el login y el registro")).toBe("revisa el login y el registro ya");
  });

  it("leaves an edit alone when the final transcript brings nothing new", () => {
    const d = new LiveDraft("");
    d.update("hola mundo", "");
    expect(d.update("hola mundo", "hola")).toBe("hola");
    expect(d.update("hola mundo", "")).toBe("");
  });
});
