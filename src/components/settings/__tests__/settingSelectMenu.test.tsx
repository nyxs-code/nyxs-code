// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingSelect } from "../SettingSelect";

const options = [
  { id: "a", label: "Uno" },
  { id: "b", label: "Dos" },
];

function rectAt(top: number): DOMRect {
  return { top, bottom: top + 27, left: 600, right: 700, width: 100, height: 27, x: 600, y: top, toJSON: () => ({}) } as DOMRect;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a settings dropdown's menu", () => {
  it("is drawn over the window, outside the scrolling pane that holds the button", () => {
    const view = render(
      <div data-testid="pane" style={{ overflow: "auto" }}>
        <SettingSelect pane value="a" options={options} onChange={() => {}} ariaLabel="Sonido" />
      </div>,
    );
    fireEvent.click(view.getByRole("button", { name: "Sonido" }));
    const menu = view.getByRole("menu");
    expect(view.getByTestId("pane").contains(menu)).toBe(false);
    expect(menu.className).toContain("fixed");
  });

  it("opens above the button when there's no room under it", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rectAt(window.innerHeight - 40));
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => 120 });
    const view = render(<SettingSelect pane value="a" options={options} onChange={() => {}} ariaLabel="Sonido" />);
    fireEvent.click(view.getByRole("button", { name: "Sonido" }));
    const menu = view.getByRole("menu");
    expect(menu.style.bottom).not.toBe("");
    expect(menu.style.top).toBe("");
    delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
  });

  it("is marked to take the dialog's color only when it opens from Settings", () => {
    const select = <SettingSelect pane value="a" options={options} onChange={() => {}} ariaLabel="Sonido" />;
    const inside = render(<div data-settings-pane>{select}</div>);
    fireEvent.click(inside.getByRole("button", { name: "Sonido" }));
    expect(inside.getByRole("menu").hasAttribute("data-over-settings")).toBe(true);
    inside.unmount();
    const outside = render(select);
    fireEvent.click(outside.getByRole("button", { name: "Sonido" }));
    expect(outside.getByRole("menu").hasAttribute("data-over-settings")).toBe(false);
  });

  it("closes when a click lands outside both the button and the menu, not inside the menu", () => {
    const view = render(<SettingSelect pane value="a" options={options} onChange={() => {}} ariaLabel="Sonido" />);
    fireEvent.click(view.getByRole("button", { name: "Sonido" }));
    fireEvent.mouseDown(view.getByRole("menu"));
    expect(view.queryByRole("menu")).not.toBeNull();
    fireEvent.mouseDown(document.body);
    expect(view.queryByRole("menu")).toBeNull();
  });

  it("goes by the keyboard like a list, from the chosen option, and keeps its keys to itself", () => {
    const onChange = vi.fn();
    const editor = vi.fn();
    const three = [...options, { id: "c", label: "Desenfoque" }];
    const view = render(<div onKeyDown={editor}><SettingSelect field="w-full" value="b" options={three} onChange={onChange} ariaLabel="Sonido" /></div>);
    const button = view.getByRole("button", { name: "Sonido" });
    const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
    button.focus();
    press("ArrowDown");
    expect(document.activeElement?.textContent).toBe("Dos");
    press("ArrowDown");
    expect(document.activeElement?.textContent).toBe("Desenfoque");
    press("Home");
    expect(document.activeElement?.textContent).toBe("Uno");
    press("d");
    press("e");
    expect(document.activeElement?.textContent).toBe("Desenfoque");
    fireEvent.click(document.activeElement!);
    expect(onChange).toHaveBeenCalledWith("c");
    expect(view.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
    press("ArrowDown");
    press("Escape");
    expect(view.queryByRole("menu")).toBeNull();
    expect(editor).not.toHaveBeenCalled();
  });
});
