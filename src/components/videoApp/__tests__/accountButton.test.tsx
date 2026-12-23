// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ invoked: [] as string[], signedOut: 0, reloads: [] as string[] }));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  getSession: async () => ({ id: "u1", email: "ana.ruiz@example.com", name: "Ana Ruiz" }),
  signOut: async () => void h.signedOut++,
}));
vi.mock("@/lib/ipc", async (original) => ({
  ...(await original<typeof import("@/lib/ipc")>()),
  invoke: vi.fn(async (cmd: string) => void h.invoked.push(cmd)),
}));
vi.mock("@/lib/reloadCause", () => ({ reloadApp: (cause: string) => void h.reloads.push(cause) }));
vi.mock("@/components/FeedbackModal", () => ({ FeedbackModal: () => null }));
vi.mock("@/components/ChangelogModal", () => ({ ChangelogModal: () => null }));

import { getTranslations, setLanguage } from "@/lib/i18n";
import { AccountButton } from "../AccountButton";

const t = getTranslations("en-US").sidebar;
const opened: (string | undefined)[] = [];

beforeEach(async () => {
  setLanguage("en-US");
  h.invoked = [];
  h.signedOut = 0;
  h.reloads = [];
  opened.length = 0;
  render(<AccountButton onOpenSettings={(page) => void opened.push(page)} />);
  await act(async () => {});
});
afterEach(cleanup);

describe("the account in Nyxs Video's title bar", () => {
  it("shows the signed-in name and opens Nyxs' account menu, with Open Nyxs Code", async () => {
    fireEvent.click(screen.getByRole("button", { name: /Ana Ruiz/ }));
    expect(screen.getByText("ana.ruiz@example.com")).toBeTruthy();
    for (const label of [t.settings, t.usage, t.language, t.help, t.sendFeedback, t.logOut]) expect(screen.getByText(label)).toBeTruthy();
    fireEvent.click(screen.getByText(t.openNyxsCode));
    await waitFor(() => expect(h.invoked).toContain("open_other_app"));
  });

  it("opens Settings from the menu, on Usage from its row, and with Ctrl+,", () => {
    fireEvent.click(screen.getByRole("button", { name: /Ana Ruiz/ }));
    fireEvent.click(screen.getByText(t.usage));
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    expect(opened).toEqual(["uso", undefined]);
  });

  it("signs out of Nyxs Video alone, and goes to its sign-in screen", async () => {
    fireEvent.click(screen.getByRole("button", { name: /Ana Ruiz/ }));
    await act(async () => fireEvent.click(screen.getByText(t.logOut)));
    await vi.waitFor(() => expect(h.reloads).toEqual(["signed out"]));
    expect(h.signedOut).toBe(1);
    expect(h.invoked).not.toContain("open_other_app");
  });
});
