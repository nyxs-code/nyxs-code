// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

const h = vi.hoisted(() => ({
  invoked: [] as string[],
  focused: false,
  focusChanged: null as null | ((e: { payload: boolean }) => unknown),
}));
vi.mock("@/lib/ipc", () => ({ invoke: async (cmd: string) => void h.invoked.push(cmd) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => undefined }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onFocusChanged: async (cb: (e: { payload: boolean }) => unknown) => {
      h.focusChanged = cb;
      return () => undefined;
    },
    isFocused: async () => h.focused,
  }),
}));

import { QuickWindow } from "../QuickWindow";

const blur = () => act(async () => void (await h.focusChanged?.({ payload: false })));

describe("the quick window", () => {
  beforeEach(() => {
    h.invoked.length = 0;
    render(<QuickWindow />);
  });
  afterEach(cleanup);

  it("stays when the focus comes straight back, as when it's shown again", async () => {
    h.focused = true;
    await blur();
    expect(h.invoked).not.toContain("quick_hide");
  });

  it("hides when the user goes to another window", async () => {
    h.focused = false;
    await blur();
    expect(h.invoked).toContain("quick_hide");
  });
});
