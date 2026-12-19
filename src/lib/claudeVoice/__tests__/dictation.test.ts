import { describe, expect, it } from "vitest";
import { ClaudeTranscript } from "../dictation";

describe("ClaudeTranscript", () => {
  it("replaces the utterance being heard and locks it at each endpoint", () => {
    const t = new ClaudeTranscript();
    t.push({ type: "TranscriptInterim", data: "hola" });
    t.push({ type: "TranscriptInterim", data: "hola qué tal" });
    expect(t.text).toBe("hola qué tal");
    expect(t.push({ type: "TranscriptEndpoint" })).toBe(true);
    t.push({ type: "TranscriptText", data: "arregla el login" });
    expect(t.text).toBe("hola qué tal arregla el login");
  });

  it("keeps the last words when no endpoint follows them", () => {
    const t = new ClaudeTranscript();
    t.push({ type: "TranscriptInterim", data: "abre el archivo" });
    t.push({ type: "TranscriptInterim", data: "" });
    expect(t.text).toBe("abre el archivo");
  });

  const heard = (...messages: [type: "Interim" | "Text" | "Endpoint", data?: string][]) => {
    const t = new ClaudeTranscript();
    for (const [type, data] of messages) t.push({ type: `Transcript${type}`, data });
    return t.text;
  };

  it("takes the text of the whole dictation the service sends through a pause and at the end", () => {
    // As the service streamed a Spanish clip with a pause of 2.5 s.
    expect(heard(
      ["Interim", "Revisa el componente del panel de cambios."],
      ["Interim", "Revisa el componente del panel de cambios. Y"],
      ["Interim", "Revisa el componente del panel de cambios. Y luego arregla el registro"],
      ["Text", "Revisa el componente del panel de cambios. Y luego arregla el registro."],
      ["Endpoint"],
    )).toBe("Revisa el componente del panel de cambios. Y luego arregla el registro.");
  });

  it("doesn't write again what comes repeated after its endpoint", () => {
    expect(heard(["Interim", "revisa el login"], ["Endpoint"], ["Text", "Revisa el login."], ["Endpoint"])).toBe("Revisa el login.");
    expect(heard(["Interim", "haz commit"], ["Endpoint"], ["Text", "Haz commit."], ["Endpoint"])).toBe("Haz commit.");
    expect(heard(["Interim", "revisa el login"], ["Endpoint"], ["Interim", "revisa el login y el registro"])).toBe("revisa el login y el registro");
    expect(heard(
      ["Interim", "revisa el login"], ["Endpoint"], ["Interim", "y"], ["Interim", "y el registro"], ["Endpoint"],
      ["Text", "Revisa el login y el registro."],
    )).toBe("Revisa el login y el registro.");
  });

  it("keeps a sentence the user says twice on purpose", () => {
    expect(heard(
      ["Interim", "no cambies nada todavía."], ["Endpoint"],
      ["Interim", "no"], ["Interim", "no cambies nada todavía, solo dime"], ["Endpoint"],
    )).toBe("no cambies nada todavía. no cambies nada todavía, solo dime");
    expect(heard(["Interim", "sí"], ["Endpoint"], ["Interim", "sí"], ["Endpoint"])).toBe("sí sí");
  });
});
