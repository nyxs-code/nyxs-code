// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { PluginItem } from "../usePluginsData";

const fake = vi.hoisted(() => ({
  values: {} as Record<string, string>,
  setEnabled: vi.fn(async (_id: string, _on: boolean) => {}),
}));

vi.mock("@/lib/plugins", () => ({
  checkPluginUpdates: async () => [],
  refreshMarketplace: async () => {},
  uninstallPlugin: async () => {},
  updatePlugin: async () => {},
  setEnabled: (id: string, on: boolean) => fake.setEnabled(id, on),
}));
vi.mock("@/lib/plugins/pluginLoader", () => ({ clearPluginLoaderCache: () => {} }));
vi.mock("@/lib/plugins/userConfig", () => ({
  hasUserConfig: (m: { userConfig?: object }) => !!m.userConfig,
  getPluginConfigForEdit: async () => ({ ...fake.values }),
  validateUserConfig: (_m: unknown, v: Record<string, string>) => (v.apiKey ? [] : ["apiKey"]),
  setPluginConfig: async (_id: string, _m: unknown, v: Record<string, string>) => {
    fake.values = { ...v };
  },
}));

const { usePluginActions } = await import("../usePluginActions");
const { getTranslations, setLanguage } = await import("@/lib/i18n");
const t = getTranslations("en-US").pluginsModal;

const item = {
  key: "search@mp", kind: "plugin", name: "search", description: "", keywords: [], group: "mp", enabled: false,
  installed: { id: "search@mp", plugin: "search", marketplace: "mp", version: "1.0.0", installLocation: "/p/search", installedAt: 1 },
  manifest: { name: "search", version: "1.0.0", userConfig: { apiKey: { type: "string", title: "API key", required: true } } },
} as unknown as PluginItem;

function Row() {
  const actions = usePluginActions(item, () => {});
  return <><button onClick={() => void actions.toggle()}>switch</button>{actions.dialogs}</>;
}

beforeAll(() => setLanguage("en-US"));
afterEach(cleanup);

describe("usePluginActions", () => {
  it("turns a plugin on once the settings it asked for when enabled are saved", async () => {
    render(<Row />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "switch" })); });
    await act(async () => {
      fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: t.enable }));
    });
    expect(fake.setEnabled).not.toHaveBeenCalled();

    const config = await screen.findByRole("dialog", { name: t.configureTitle.replace("{name}", "search") });
    fireEvent.change(within(config).getByRole("textbox"), { target: { value: "sk-1" } });
    await act(async () => { fireEvent.click(within(config).getByRole("button", { name: t.save })); });
    expect(fake.values).toEqual({ apiKey: "sk-1" });
    expect(fake.setEnabled).toHaveBeenCalledWith("search@mp", true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
