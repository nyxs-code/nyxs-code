// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ video: true }));
vi.mock("@/lib/appKind", () => ({ isVideoApp: () => app.video, appKind: () => (app.video ? "video" : "code") }));
vi.mock("@/lib/ipc", () => ({ invoke: vi.fn(async () => null), describeError: String }));

import { getTranslations } from "@/lib/i18n";
import { AppearanceSettingsSection } from "../AppearanceSettingsSection";
import { NotificationsSection } from "../NotificationsSection";
import { PrivacySection } from "../PrivacySection";
import { SETTINGS_SEARCH_INDEX } from "../settingsSearchIndex";
import { YourNyxsSection } from "../YourNyxsSection";

const t = getTranslations("en-US");
const ap = t.settings.appearancePane;
const cs = t.codeSettings;
/** What Nyxs Video never draws, so its page doesn't offer it. */
const ONLY_IN_CODE = [ap.transcriptWidth, cs.mascotTitle, cs.themeSoundTitle, cs.serverFillTitle, ap.popups, ap.dynamicTitle, cs.codeGroupTitle, ap.codeFont, ap.codeFontSize];

beforeEach(() => {
  localStorage.clear();
  app.video = true;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("the Settings pages both apps have", () => {
  it("leave out of Nyxs Video what only Nyxs Code draws, in the page and in its search", () => {
    render(<AppearanceSettingsSection />);
    expect(ONLY_IN_CODE.filter((name) => screen.queryByText(name))).toEqual([]);
    expect(screen.getByText(cs.transcriptSizeTitle)).toBeTruthy();
    const found = SETTINGS_SEARCH_INDEX.filter((e) => e.section === "apariencia" && (e.when?.() ?? true)).map((e) => e.label(t));
    expect(ONLY_IN_CODE.filter((name) => found.includes(name))).toEqual([]);
  });

  it("keep all of it in Nyxs Code", () => {
    app.video = false;
    render(<AppearanceSettingsSection />);
    expect(ONLY_IN_CODE.filter((name) => !screen.queryByText(name))).toEqual([]);
  });

  it("don't talk of code in Nyxs Video's privacy page", () => {
    const { container } = render(<PrivacySection title="Privacy" />);
    for (const button of screen.getAllByRole("button", { expanded: false })) button.click();
    expect(container.textContent).not.toMatch(/\bcode\b|artifact|cloud/i);
    expect(screen.getByText(t.videoSettings.privacyErrors)).toBeTruthy();
  });

  it("offer in Nyxs Video its own notifications and instructions, without the sessions of Nyxs Code", () => {
    const p = t.settings.notificationsPane;
    const y = t.settings.yourNyxsPane;
    render(<><NotificationsSection /><YourNyxsSection /></>);
    for (const kept of [p.taskComplete, p.question, p.sound, y.generateMemory]) expect(screen.getByText(kept)).toBeTruthy();
    expect(screen.getByRole("textbox", { name: t.settings.generalPage.customInstructions })).toBeTruthy();
    for (const gone of [p.codeUpdates, p.scheduledTasks, p.projects, y.searchChats]) expect(screen.queryByText(gone)).toBeNull();
  });
});
