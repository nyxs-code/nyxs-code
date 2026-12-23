// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock("@/lib/ipc", () => ({
  invoke: async (cmd: string) => {
    h.asked.push(cmd);
    return cmd === "other_app_added" ? false : null;
  },
}));

const { OtherAppOffer } = await import("@/components/OtherAppOffer");
const { openOtherApp } = await import("@/lib/otherApp");
const { getTranslations } = await import("@/lib/i18n");
const t = getTranslations("en-US");

beforeEach(() => {
  h.asked = [];
});
afterEach(cleanup);

const opened = async () => {
  render(<OtherAppOffer />);
  await act(() => openOtherApp());
  await screen.findByText(t.addApp.title.replace("{app}", "Nyxs Video"));
};

it("adds the app that wasn't installed and opens it", async () => {
  await opened();
  fireEvent.click(screen.getByText(t.addApp.confirm));
  await waitFor(() => expect(h.asked).toEqual(["other_app_added", "add_other_app", "open_other_app"]));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("does nothing when it's cancelled", async () => {
  await opened();
  fireEvent.click(screen.getByText(t.modals.cancel));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(h.asked).toEqual(["other_app_added"]);
});
