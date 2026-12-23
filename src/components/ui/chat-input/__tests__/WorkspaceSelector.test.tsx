// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getTranslations } from "@/lib/i18n";

const env = { id: "e1", name: "API", folder: "C:/work/api", worktree: false };
let environments = [env];
const applyEnvironment = vi.fn();
vi.mock("@/lib/environments", () => ({
  applyEnvironment: (...args: unknown[]) => applyEnvironment(...args),
  savedEnvironments: () => environments,
  setPendingEnvironment: vi.fn(),
  usePendingEnvironment: () => null,
  useSavedEnvironments: () => environments,
}));
vi.mock("../EnvironmentDialog", () => ({ EnvironmentDialog: () => <div>new environment dialog</div> }));

let github = "connected";
vi.mock("@/lib/githubAuth", () => ({ useGithubStatus: () => ({ state: github, login: "me" }), connectGithub: vi.fn() }));

const { WorkspaceSelector } = await import("../WorkspaceSelector");

function mount() {
  render(<WorkspaceSelector workspace="C:/work/api" recentWorkspaces={[]} />);
}

/** A key pressed in the composer, as Chromium on Windows reports it. */
function press(init: KeyboardEventInit) {
  const box = document.createElement("textarea");
  document.body.appendChild(box);
  box.focus();
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => { box.dispatchEvent(e); });
  box.remove();
  return e;
}

/** Ctrl+Alt+digit; AltGr arrives the same way on Windows, with the character it types. */
const ctrlAlt = (digit: number, key = String(digit), altGraph = false): KeyboardEventInit =>
  ({ key, code: `Digit${digit}`, ctrlKey: true, altKey: true, modifierAltGraph: altGraph }) as KeyboardEventInit;

afterEach(() => {
  cleanup();
  applyEnvironment.mockClear();
  environments = [env];
  github = "connected";
});

describe("WorkspaceSelector shortcuts", () => {
  it("lets AltGr type @, # and | in a new session", () => {
    mount();
    // Spanish layout: | is AltGr+1, @ AltGr+2, # AltGr+3; with or without the AltGraph flag.
    for (const [digit, char] of [[1, "|"], [2, "@"], [3, "#"]] as const) {
      expect(press(ctrlAlt(digit, char, true)).defaultPrevented, char).toBe(false);
      expect(press(ctrlAlt(digit, char)).defaultPrevented, char).toBe(false);
    }
    // AltGr on a key that types nothing on this layout still isn't the shortcut.
    expect(press(ctrlAlt(1, "1", true)).defaultPrevented).toBe(false);
    expect(press(ctrlAlt(0, "0", true)).defaultPrevented).toBe(false);
    expect(applyEnvironment).not.toHaveBeenCalled();
    expect(screen.queryByText("new environment dialog")).toBeNull();
  });

  it("only takes a digit that has an environment", () => {
    mount();
    expect(press(ctrlAlt(2)).defaultPrevented).toBe(false);
    expect(applyEnvironment).not.toHaveBeenCalled();
    const e = press(ctrlAlt(1));
    expect(e.defaultPrevented).toBe(true);
    expect(applyEnvironment).toHaveBeenCalledWith(env, expect.any(Function));
  });

  it("opens New environment with Ctrl+Alt+0", () => {
    mount();
    expect(press(ctrlAlt(0)).defaultPrevented).toBe(true);
    expect(screen.getByText("new environment dialog")).toBeTruthy();
  });

  it("keeps Cmd+Option on macOS", () => {
    mount();
    const e = press({ key: "¡", code: "Digit1", metaKey: true, altKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(applyEnvironment).toHaveBeenCalledTimes(1);
  });
});

describe("the folder menu", () => {
  const t = getTranslations("en-US");
  const RECENT = ["C:/work/api", "C:/work/web", "C:/work/docs", "C:/work/tools", "C:/work/site"];
  const onSelect = vi.fn();
  const onClose = vi.fn();
  const open = (workspace: string | null = RECENT[0], recent = RECENT) => {
    render(<WorkspaceSelector workspace={workspace} recentWorkspaces={recent} onSelect={onSelect} onClose={onClose} onPick={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { expanded: false }));
  };
  const folders = () => screen.getAllByRole("menuitemradio").map((r) => r.textContent).filter((n) => n !== t.chatInput.startFromScratch);
  const search = (text: string) => fireEvent.change(screen.getByLabelText(t.chatInput.searchFolders), { target: { value: text } });
  afterEach(() => vi.clearAllMocks());

  it("shows the first recent folders and the rest on request, the open one always among them", () => {
    open("C:/work/site");
    expect(folders()).toEqual(["api", "web", "site"]);
    fireEvent.click(screen.getByText(t.chatInput.showMoreFolders.replace("{n}", "2")));
    expect(folders()).toEqual(["api", "web", "docs", "tools", "site"]);
  });

  it("shows them all when they are few", () => {
    open(RECENT[0], RECENT.slice(0, 4));
    expect(folders()).toHaveLength(4);
    expect(screen.queryByText(/^Show \d+ more$/)).toBeNull();
  });

  it("knows the open folder however its path is written", () => {
    open("C:\\work\\api\\");
    expect(folders()).toEqual(["api", "web", "docs"]);
    expect(screen.getByRole("menuitemradio", { name: "api" }).getAttribute("aria-checked")).toBe("true");
  });

  it("finds folders and environments, also those behind Show more", () => {
    environments = [{ ...env, name: "Night shift" }];
    open();
    search("too");
    expect(folders()).toEqual(["tools"]);
    fireEvent.keyDown(screen.getByLabelText(t.chatInput.searchFolders), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("C:/work/tools");
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    search("night");
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Night shift/ }));
    expect(applyEnvironment).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    search("nothing like it");
    expect(screen.getByText(t.chatInput.noFolderMatches)).toBeTruthy();
  });

  it("takes a folder off the list, but not the open one", () => {
    open();
    const off = (name: string) => screen.queryByRole("button", { name: t.chatInput.removeRecent.replace("{name}", name) });
    expect(off("api")).toBeNull();
    fireEvent.click(off("web")!);
    expect(onClose).toHaveBeenCalledWith("C:/work/web");
    // Its row is gone, and the keys still reach the menu.
    expect(document.activeElement).toBe(screen.getByLabelText(t.chatInput.searchFolders));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("has the environments in a submenu", () => {
    open();
    expect(screen.queryByText("Ctrl+Alt+1")).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: t.environments.title }));
    expect(screen.getByText("Ctrl+Alt+1")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /New environment/ }));
    expect(screen.getByText("new environment dialog")).toBeTruthy();
  });

  it("offers to connect GitHub only while it isn't", () => {
    open();
    expect(screen.queryByText(t.github.connect)).toBeNull();
    cleanup();
    github = "disconnected";
    open();
    expect(screen.getByText(t.github.connect)).toBeTruthy();
  });
});
