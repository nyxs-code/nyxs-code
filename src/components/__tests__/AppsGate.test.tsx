// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ ask: true as unknown, stays: true as unknown, chosen: [] as unknown[], signedIn: false }));
vi.mock("@/components/TitleBar", () => ({ TitleBar: () => null }));
vi.mock("@/lib/auth", async (real) => ({ ...(await real<object>()), knownSignedInUser: () => (h.signedIn ? { id: 1 } : null) }));
vi.mock("@/lib/ipc", async (real) => ({
  ...(await real<object>()),
  invoke: async (cmd: string, args?: { choice: string }) => {
    if (cmd === "choose_apps") h.chosen.push(args?.choice);
    const answer = cmd === "apps_to_choose" ? h.ask : h.stays;
    if (answer instanceof Error) throw answer;
    return answer;
  },
}));

const { AppsGate } = await import("@/components/AppsGate");
const { getTranslations } = await import("@/lib/i18n");
const t = getTranslations("en-US");

beforeEach(() => {
  Object.assign(h, { ask: true, stays: true, chosen: [], signedIn: false });
});
afterEach(cleanup);

const show = () => render(<AppsGate>the app</AppsGate>);
const card = (name: string) => screen.findByRole("checkbox", { name: new RegExp(name) });
const next = () => screen.getByRole<HTMLButtonElement>("button", { name: t.onboarding.next });

it("starts with both, and goes on to the app", async () => {
  show();
  expect((await card("Nyxs Code")).getAttribute("aria-checked")).toBe("true");
  expect((await card("Nyxs Video")).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(next());
  await screen.findByText("the app");
  expect(h.chosen).toEqual(["both"]);
});

it("waits for the other app to take over when it's the only one", async () => {
  h.stays = false;
  show();
  fireEvent.click(await card("Nyxs Code"));
  expect(screen.getByText(t.chooseApps.later)).toBeTruthy();
  fireEvent.click(next());
  await waitFor(() => expect(h.chosen).toEqual(["video"]));
  expect(screen.queryByText("the app")).toBeNull();
  expect(next().disabled).toBe(true);
});

it("needs at least one, and says what went wrong", async () => {
  show();
  fireEvent.click(await card("Nyxs Code"));
  fireEvent.click(await card("Nyxs Video"));
  expect(next().disabled).toBe(true);
  expect(screen.getByText(t.chooseApps.none)).toBeTruthy();
  fireEvent.click(await card("Nyxs Video"));
  h.stays = new Error("no window");
  fireEvent.click(next());
  await waitFor(() => expect(h.chosen).toEqual(["video"]));
  await waitFor(() => expect(next().disabled).toBe(false));
  expect(screen.queryByText(t.chooseApps.later)).toBeNull();
});

it("never stands in the way of whoever already uses it", async () => {
  h.ask = null;
  show();
  await screen.findByText("the app");
  cleanup();
  Object.assign(h, { ask: true, signedIn: true });
  show();
  expect(screen.getByText("the app")).toBeTruthy();
});
