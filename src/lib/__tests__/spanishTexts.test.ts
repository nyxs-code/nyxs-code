import fs from "node:fs";
import path from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";

// Every text the user sees comes from src/locales, and what the agent and the logs read is in
// English. Spanish is the language the app was first written in, and sentences of it were left in the
// code for a year: this finds the next one. Single words aren't told from names, so they pass.

const WORDS = new Set("al aquí aún con cuando de del desde el en es esta este estas estos está hay hasta la las lo los más muy ningún o para pero por que qué se si sin sobre su sus te todavía tu tus un una y ya".split(" "));

/** Files with sentences in several languages on purpose. */
const IN_MANY_LANGUAGES = ["src/lib/transcribe.ts", "src/lib/updateCardSample.ts", "src/lib/updateCardVideoSample.ts"];
/** What a stopped reply ends with in the chats already saved: found by its text. */
const KEPT = ["_⏹ Interrumpido por el usuario._"];

function isSpanish(text: string): boolean {
  // A language's code ("en", "es-ES") isn't a word.
  const words = text.replace(/"[a-z]{2}(-[A-Z]{2})?"/g, " ").toLowerCase().match(/\p{L}+/gu) ?? [];
  const hits = words.filter((w) => WORDS.has(w));
  return new Set(hits).size >= 2 && hits.length >= words.length / 4;
}

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const at = path.posix.join(dir, e.name);
    if (e.isDirectory()) return e.name === "__tests__" || at === "src/locales" ? [] : sources(at);
    return /\.tsx?$/.test(e.name) && !/\.test\.|changelog/i.test(at) ? [at] : [];
  });
}

/** The strings, templates and JSX text of a file, never its comments. */
function textsOf(file: string, code: string): { text: string; at: number }[] {
  const found: { text: string; at: number }[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const n = node as { type?: string; start: number; value?: unknown; quasis?: { value: { cooked: string | null } }[] };
    if ((n.type === "Literal" || n.type === "JSXText") && typeof n.value === "string") found.push({ text: n.value, at: n.start });
    if (n.type === "TemplateLiteral") found.push({ text: n.quasis!.map((q) => q.value.cooked).join(" "), at: n.start });
    Object.values(n).forEach(visit);
  };
  visit(parseSync(file, code).program);
  return found;
}

describe("texts written in the code", () => {
  it("tells Spanish sentences from English ones", () => {
    expect(isSpanish("No se pudo guardar el chat")).toBe(true);
    expect(isSpanish("Elige la carpeta de trabajo")).toBe(true);
    expect(isSpanish('The video\'s language: "en", "es-ES".')).toBe(false);
    expect(isSpanish("A referenced file no longer exists.")).toBe(false);
    expect(textsOf("a.tsx", "// No se pudo guardar el chat\nconst a = <p>Elige la carpeta de trabajo</p>;").map((x) => x.text)).toEqual(["Elige la carpeta de trabajo"]);
  });

  it("aren't in Spanish: they go in src/locales, in the ten languages", () => {
    const left = sources("src")
      .filter((f) => !IN_MANY_LANGUAGES.includes(f))
      .flatMap((f) => {
        const code = fs.readFileSync(f, "utf8");
        return textsOf(f, code)
          .filter((x) => isSpanish(x.text) && !KEPT.includes(x.text))
          .map((x) => `${f}:${code.slice(0, x.at).split("\n").length} ${x.text.slice(0, 100)}`);
      });
    expect(left).toEqual([]);
  }, 60_000);
});
