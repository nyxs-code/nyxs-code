// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/lib/ipc", () => ({ invoke: vi.fn(async (_cmd: string, args: { html: string }) => `id-${args.html}`) }));
vi.mock("@/lib/visualTheme", () => ({ visualThemeCss: async () => "" }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: async () => null }));
vi.mock("../markdown", () => ({ Highlighted: () => null }));

const { InlinePreview } = await import("../InlinePreview");
const { setPanelVisual, usePanelVisual } = await import("@/lib/visualPanel");

function PanelProbe() {
  return <output data-testid="panel">{usePanelVisual()?.id ?? "none"}</output>;
}
const panel = () => screen.getByTestId("panel").textContent;

const OPEN = { id: "old", src: "http://x/old", title: "Antes" };

afterEach(() => {
  cleanup();
  localStorage.clear();
  setPanelVisual(null);
});

describe("InlinePreview in the panel", () => {
  it("takes the panel when the agent finishes writing a new visual", async () => {
    setPanelVisual(OPEN);
    const { rerender } = render(<><PanelProbe /><InlinePreview html="nuevo" closed={false} /></>);
    expect(panel()).toBe("old");
    await act(async () => { rerender(<><PanelProbe /><InlinePreview html="nuevo" closed /></>); });
    expect(panel()).toBe("id-nuevo");
  });

  it("leaves the panel alone when a chat is read again", async () => {
    setPanelVisual(OPEN);
    await act(async () => { render(<><PanelProbe /><InlinePreview html="viejo" closed /></>); });
    expect(panel()).toBe("old");
  });

  it("doesn't open the panel when it was closed", async () => {
    const { rerender } = render(<><PanelProbe /><InlinePreview html="nuevo" closed={false} /></>);
    await act(async () => { rerender(<><PanelProbe /><InlinePreview html="nuevo" closed /></>); });
    expect(panel()).toBe("none");
  });
});

describe("InlinePreview collapsed", () => {
  const show = (html: string) => act(async () => { render(<InlinePreview html={html} closed />); });
  const frame = () => document.querySelector("iframe");
  const toggle = () => document.querySelector("button[aria-expanded]")!;

  it("stays as it was left when its chat is shown again", async () => {
    await show("uno");
    expect(frame()).not.toBeNull();
    fireEvent.click(toggle());
    expect(frame()).toBeNull();
    cleanup();
    await show("uno");
    expect(frame()).toBeNull();
    fireEvent.click(toggle());
    expect(frame()).not.toBeNull();
    cleanup();
    await show("uno");
    expect(frame()).not.toBeNull();
  });

  it("collapses only that visual", async () => {
    await show("uno");
    fireEvent.click(toggle());
    cleanup();
    await show("dos");
    expect(frame()).not.toBeNull();
  });

  it("shows its collapsed line from the first render, not the loading card", async () => {
    await show("uno");
    fireEvent.click(toggle());
    cleanup();
    render(<InlinePreview html="uno" closed />);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(".animate-spin")).toBeNull();
    await act(async () => {});
  });
});
