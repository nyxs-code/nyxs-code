// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolDetail } from "@/lib/agentTools";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), convertFileSrc: (p: string) => p }));

const { ToolChip } = await import("../ToolChips");
const { traceSummary } = await import("../traceSummary");
const { getTranslations } = await import("@/lib/i18n");
const t = getTranslations("en-US").message;

afterEach(cleanup);

const info: ToolDetail = {
  name: "Script",
  detail: "Overdue invoices",
  output: "Rivas: 2",
  script: { code: "return tools.list();", calls: [{ name: "mcp__bills__list_invoices", count: 50, failed: 2 }, { name: "Read", count: 1, failed: 0 }] },
};
const chip = (over: Partial<Parameters<typeof ToolChip>[0]> = {}) => <ToolChip name="Script" detail="Overdue invoices" end={{ status: "ok" }} streaming={false} info={info} {...over} />;

describe("a script's row", () => {
  it("says what it did and how many calls it made, and opens to all of it", () => {
    render(chip());
    const row = screen.getByRole("button", { name: /Overdue invoices/ });
    expect(row.textContent).toContain("Ran a script");
    expect(row.textContent).toContain(t.scriptCalls.replace("{n}", "51"));
    expect(row.textContent).not.toContain(t.scriptFailed);
    expect(screen.queryByText("Rivas: 2")).toBeNull();
    fireEvent.click(row);
    expect(screen.getByLabelText(t.scriptCode).textContent).toBe("return tools.list();");
    expect(screen.getByText("list_invoices").parentElement!.textContent).toBe(`list_invoices${t.scriptTimes.replace("{n}", "50")}· ${t.scriptFailedCalls.replace("{n}", "2")}`);
    expect(screen.getByLabelText(t.scriptResult).textContent).toBe("Rivas: 2");
  });

  it("shows the script while it runs, with its live count", () => {
    render(chip({ end: undefined, streaming: true, info: { name: "Script", detail: "x", progress: "23 calls", script: { code: "await 1" } } }));
    expect(screen.getByText("23 calls")).toBeTruthy();
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByLabelText(t.scriptCode).textContent).toBe("await 1");
  });

  it("says when the script failed", () => {
    render(chip({ info: { ...info, script: { ...info.script!, failed: true } } }));
    expect(screen.getByRole("button").textContent).toContain(t.scriptFailed);
  });

  it("is named in the turn's summary", () => {
    const one = { kind: "tool" as const, id: "a", name: "Script", detail: "x" };
    expect(traceSummary([one] as never, {}, new Map(), t).phrases).toEqual([[{ text: t.sumScriptOne }]]);
  });
});
