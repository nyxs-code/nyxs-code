// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { getLanguage, getTranslations } from "@/lib/i18n";
import { __forgetRoutineRuns, noteRoutineNotRun, noteRoutineStarted, noteRoutineTurnEnded, routineState, useRoutineRunLog, type RoutineRun } from "@/lib/routineStatus";

const log = () => {
  // As the next start of the app reads it.
  __forgetRoutineRuns();
  return renderHook(() => useRoutineRunLog()).result.current;
};
const idle = { working: false, blocked: false };

beforeEach(() => {
  localStorage.clear();
  __forgetRoutineRuns();
});

describe("a scheduled task's last run", () => {
  it("is kept with how its turn ended", () => {
    for (const id of ["ok", "ask", "bad", "cut", "refused"]) noteRoutineStarted(id, `chat-${id}`, "/ws");
    noteRoutineTurnEnded("chat-ok", "done");
    noteRoutineTurnEnded("chat-ask", "done", { needsYou: true });
    noteRoutineTurnEnded("chat-bad", "error", { error: "⚠️ Error: rate limited\nmore" });
    noteRoutineTurnEnded("chat-cut", "stopped");
    noteRoutineTurnEnded("chat-refused", "done", { replyStop: { reason: "safety" } });
    noteRoutineTurnEnded("another-chat", "error", { error: "x" });
    const runs = log();
    expect(Object.keys(runs)).toHaveLength(5);
    expect(runs.ok).toMatchObject({ outcome: "done", chatId: "chat-ok", workspace: "/ws" });
    expect(runs.ask.outcome).toBe("needsYou");
    expect(runs.bad).toMatchObject({ outcome: "failed", error: "rate limited" });
    expect(runs.cut.outcome).toBe("stopped");
    expect(runs.refused).toMatchObject({ outcome: "failed", error: getTranslations(getLanguage()).chatUi.replyStoppedSafety });
  });

  it("goes by the latest turn of its session, and by the latest run", () => {
    noteRoutineStarted("t", "chat-1", null);
    noteRoutineTurnEnded("chat-1", "error", { error: "no" });
    noteRoutineTurnEnded("chat-1", "done");
    expect(log().t).toMatchObject({ outcome: "done" });
    expect(log().t.error).toBeUndefined();
    noteRoutineNotRun("t", "folder");
    noteRoutineTurnEnded("chat-1", "done");
    expect(log().t).toMatchObject({ outcome: "notRun", notRun: "folder" });
  });

  it("follows what its session is doing now", () => {
    const run = (outcome: RoutineRun["outcome"]): RoutineRun => ({ at: 0, outcome, chatId: "c" });
    expect(routineState(run("running"), { working: true, blocked: false }, 1e9)).toBe("running");
    expect(routineState(run("running"), { working: true, blocked: true }, 1e9)).toBe("needsYou");
    // Just started, and one whose end never came (Nyxs closed).
    expect(routineState(run("running"), idle, 1000)).toBe("running");
    expect(routineState(run("running"), idle, 60_000)).toBe("stopped");
    expect(routineState(run("failed"), { working: true, blocked: false }, 1e9)).toBe("running");
    expect(routineState(run("failed"), idle, 1e9)).toBe("failed");
  });
});
