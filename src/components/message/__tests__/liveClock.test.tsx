// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LiveStatus } from "@/components/message/LiveStatus";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("shows the turn's time from its first frame, moves on the animations' beat and keeps it through a render", async () => {
  const startedAt = Date.now() - 3_200;
  const status = (rerender = 0) => <LiveStatus key="s" live={{ phase: "writing", startedAt, tokens: rerender }} />;
  const { container, rerender } = render(status());
  expect(container.textContent).toContain("3.2s");
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(container.textContent).toContain("4.2s");
  // The row renders again (a second's tick, new tokens): the time doesn't go back to the rendered text.
  rerender(status(5));
  expect(container.textContent).toContain("4.2s");
  expect(container.textContent).not.toContain("0.0s");
});
