// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Nyxs' own pages are tested where they live: here only that they're the ones shown.
vi.mock("@/components/settings/ProvidersSection", () => ({ ProvidersSection: () => <div data-testid="providers-page" /> }));
vi.mock("@/components/settings/AccountSection", () => ({ AccountSection: () => <div data-testid="account-page" /> }));
vi.mock("@/components/settings/usage/UsageSection", () => ({ UsageSection: () => <div data-testid="usage-page" /> }));
vi.mock("@/components/settings/AppearanceSettingsSection", () => ({ AppearanceSettingsSection: () => <div data-testid="appearance-page" /> }));
vi.mock("@/components/settings/DesktopAppSection", () => ({ DesktopAppSection: () => <div data-testid="desktop-page" /> }));
vi.mock("@/components/settings/VoiceSettingsSection", () => ({ VoiceSettingsSection: ({ title }: { title: string }) => <h3>{title}</h3> }));
vi.mock("@/lib/windowSettings", () => ({ useWindowSettings: () => [{}, () => {}] }));
const storage = vi.hoisted(() => ({ usage: vi.fn(), free: vi.fn() }));
vi.mock("@/lib/video/videoStorage", () => ({ storageUsage: storage.usage, freeSpace: storage.free }));

import { getTranslations, setLanguage } from "@/lib/i18n";
import { getVideoSettings, resetVideoSettingsForTests } from "@/lib/video/videoSettings";
import { VideoSettingsDialog } from "../settings/VideoSettingsDialog";

const tr = getTranslations("en-US");
const t = tr.videoSettings;

beforeEach(() => {
  setLanguage("en-US");
  localStorage.clear();
  resetVideoSettingsForTests();
  storage.usage.mockReset();
  storage.free.mockReset();
});
afterEach(cleanup);

const open = (initial?: Parameters<typeof VideoSettingsDialog>[0]["initial"]) => render(<VideoSettingsDialog initial={initial} workspace="C:/work" onClose={() => {}} />);

describe("Nyxs Video's Settings", () => {
  it("splits its menu into its own pages and the ones shared with Nyxs Code", () => {
    open();
    expect(screen.getByText(t.groupVideo)).toBeTruthy();
    expect(screen.getByText(t.groupShared)).toBeTruthy();
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual([t.editor, t.export, t.audioVoice, t.subtitles, t.record, t.storage, tr.settings.account, tr.settings.providers, tr.settings.usage, tr.settings.appearanceNav, tr.settings.desktopApp]);
  });

  it("shows Nyxs' own page under a note only on the shared ones", () => {
    open();
    expect(screen.queryByText(t.sharedNote)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: tr.settings.providers }));
    expect(screen.getByText(t.sharedNote)).toBeTruthy();
    expect(screen.getByTestId("providers-page")).toBeTruthy();
  });

  it("saves what its pages change where the editor reads it", () => {
    open("export");
    fireEvent.click(screen.getByRole("switch", { name: t.gpu }));
    fireEvent.click(screen.getByRole("switch", { name: t.reveal }));
    expect(getVideoSettings()).toMatchObject({ exportGpu: false, exportReveal: true });
    fireEvent.click(screen.getByRole("button", { name: t.editor }));
    fireEvent.click(screen.getByRole("radio", { name: t.trackLarge }));
    expect(getVideoSettings().trackSize).toBe("l");
  });

  it("finds a row of its pages in the search box", () => {
    open();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: t.gpu.slice(0, 12) } });
    fireEvent.click(screen.getByRole("option", { name: new RegExp(t.gpu) }));
    expect(screen.getByRole("switch", { name: t.gpu })).toBeTruthy();
  });

  it("says what freeing space deletes and asks before it", async () => {
    storage.usage.mockResolvedValue({ projects: 2, mediaBytes: 5e9, unusedFiles: 3, unusedBytes: 3 * 1024 ** 3, historyBytes: 1e6, cacheBytes: 2e8 });
    storage.free.mockResolvedValue({ files: 3, bytes: 3 * 1024 ** 3, failed: 0 });
    open("storage");
    await act(async () => {});
    expect(screen.getByText(t.unusedDesc.replace("{n}", "3").replace("{size}", "3 GB"))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t.freeSpace }));
    await act(async () => {});
    expect(storage.free).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: t.freeConfirm }));
    await act(async () => {});
    expect(storage.free).toHaveBeenCalledWith("C:/work");
    expect(screen.getByRole("status").textContent).toContain(t.freed.replace("{size}", "3 GB"));
  });
});
