import { describe, expect, it, vi } from "vitest";
import { dateFormat, numberFormat, relativeTimeFormat } from "../intl";
import { fullDateTime, relativeTime } from "../time";

describe("the formatters", () => {
  it("are made once for each language and shape", () => {
    expect(numberFormat("es", { notation: "compact" })).toBe(numberFormat("es", { notation: "compact" }));
    expect(numberFormat("es", { notation: "compact" })).not.toBe(numberFormat("en", { notation: "compact" }));
    expect(numberFormat("es")).not.toBe(numberFormat("es", { notation: "compact" }));
    expect(relativeTimeFormat("es")).toBe(relativeTimeFormat("es"));
    const here = dateFormat("es", { hour: "numeric" });
    expect(dateFormat("es", { hour: "numeric" })).toBe(here);
    // The laptop landed somewhere else.
    vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(-777);
    expect(dateFormat("es", { hour: "numeric" })).not.toBe(here);
    vi.restoreAllMocks();
  });

  it("say what the dates said before", () => {
    const at = Date.UTC(2026, 11, 22, 21, 5, 9);
    for (const lang of ["es-ES", "en-US", "ja-JP", "hi-IN"]) {
      const full = { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" } as const;
      expect(fullDateTime(at, lang)).toBe(new Date(at).toLocaleString(lang, full));
      expect(relativeTime(at, lang, at + 30 * 86_400_000)).toBe(new Date(at).toLocaleDateString(lang, { day: "numeric", month: "short" }));
    }
  });
});
