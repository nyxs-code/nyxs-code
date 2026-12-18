// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ViewErrorBoundary } from "@/components/ViewErrorBoundary";
import { lazyDialog } from "@/lib/lazyRetry";

const Hello = ({ name }: { name: string }) => <p>Hello {name}</p>;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe("a dialog loaded the first time it opens", () => {
  it("shows as soon as its code is there, without a fallback's wait", async () => {
    let arrive: (m: { default: typeof Hello }) => void = () => {};
    const View = lazyDialog(() => new Promise<{ default: typeof Hello }>((r) => (arrive = r)));
    const { container } = render(<View name="you" />);
    expect(container.innerHTML).toBe("");
    await act(async () => arrive({ default: Hello }));
    expect(screen.getByText("Hello you")).toBeTruthy();
  });

  it("is drawn at once when it was loaded before", async () => {
    const load = vi.fn(async () => ({ default: Hello }));
    const View = lazyDialog(load);
    await View.preload();
    render(<View name="you" />);
    expect(screen.getByText("Hello you")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("is loaded again after a moment when the first try fails", async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => ({ default: Hello })).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const View = lazyDialog(load);
    render(<View name="you" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getByText("Hello you")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("shows the view's failure when it doesn't load, and Retry loads it", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The page reloaded itself a moment ago: it doesn't again.
    sessionStorage.setItem("nyxs.lazyChunkReloadAt", String(Date.now()));
    let works = false;
    const View = lazyDialog(async () => {
      if (!works) throw new TypeError("Failed to fetch");
      return { default: Hello };
    });
    render(
      <ViewErrorBoundary view="files" resetKey="" fallback={(error, retry) => <button onClick={retry}>{error.message}</button>}>
        <View name="you" />
      </ViewErrorBoundary>,
    );
    const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    // The boundary draws it anew once by itself.
    await settle();
    await settle();
    const retry = screen.getByRole("button", { name: "Failed to fetch" });
    works = true;
    act(() => retry.click());
    await settle();
    expect(screen.getByText("Hello you")).toBeTruthy();
  });
});
