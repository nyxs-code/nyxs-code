// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ipc", async (original) => ({ ...(await original<typeof import("@/lib/ipc")>()), invoke }));

const { SketchfabSettingsSection } = await import("../SketchfabSettingsSection");
const { getTranslations } = await import("@/lib/i18n");
const t = getTranslations("en-US");

const settle = () => act(async () => {});
let saved: boolean;

beforeEach(() => {
  saved = false;
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => {
    if (command === "video_sketchfab_connected") return saved;
    if (command === "video_sketchfab_connect") saved = true;
    if (command === "video_sketchfab_disconnect") saved = false;
    return null;
  });
});
afterEach(cleanup);

describe("SketchfabSettingsSection", () => {
  it("takes the token once, says where it is and forgets it when asked", async () => {
    render(<SketchfabSettingsSection title={t.videoSettings.models3d} />);
    await settle();
    expect(screen.getByText(t.videoSettings.sketchfabDesc)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: `${t.settings.connect} Sketchfab` }));
    await settle();
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain(t.videoSettings.sketchfabTip);
    expect(within(dialog).getByRole("link", { name: t.settings.getKey }).getAttribute("href")).toBe("https://sketchfab.com/settings/password");
    fireEvent.change(within(dialog).getByLabelText(t.settings.apiKey), { target: { value: " tok_abc " } });
    fireEvent.click(within(dialog).getByRole("button", { name: t.settings.connect }));
    await settle();
    expect(invoke).toHaveBeenCalledWith("video_sketchfab_connect", expect.objectContaining({ token: "tok_abc" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.innerHTML).not.toContain("tok_abc");
    fireEvent.click(screen.getByRole("button", { name: `${t.settings.disconnect} Sketchfab` }));
    await settle();
    expect(screen.getByRole("button", { name: `${t.settings.connect} Sketchfab` })).toBeTruthy();
  });
});
