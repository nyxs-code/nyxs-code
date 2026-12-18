// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAccount, ACCOUNT } from "./fakeAccount";

const world = vi.hoisted(() => ({
  server: null as unknown as FakeAccount,
  keychain: new Map<string, string>(),
  locked: false,
  session: true,
}));

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (url: string, init: object) => world.server.fetch(url, init) }));
vi.mock("@/lib/ipc", () => ({
  invoke: async (cmd: string, args: Record<string, string>) => {
    if (cmd === "device_name") return "PC-TRABAJO";
    if (cmd.startsWith("cloud_")) return world.server.command(cmd, args);
    return null;
  },
}));
vi.mock("@/lib/auth", () => ({
  AUTH_BASE: "https://api.test",
  AUTH_CHANGED_EVENT: "nyxs:auth-changed",
  getToken: async () => (world.session ? "tok" : null),
  getAuthSnapshot: () => (world.session ? { token: "tok", email: "a@b.test", uid: "7" } : null),
  getCurrentUserId: () => "7",
  checkSession: async () => undefined,
}));
vi.mock("@/lib/secureStore", () => {
  const read = async (a: string) => {
    if (world.locked) throw "the keychain is locked";
    return world.keychain.get(a) ?? null;
  };
  const quiet = async (a: string) => read(a).catch(() => null);
  const remove = async (a: string) => {
    if (world.locked) throw "the keychain is locked";
    world.keychain.delete(a);
  };
  return {
    readSecret: read,
    getSecret: quiet,
    getSecrets: (all: string[]) => Promise.all(all.map(quiet)),
    setSecret: async (a: string, v: string) => {
      if (world.locked) return;
      if (v.trim()) world.keychain.set(a, v);
      else world.keychain.delete(a);
    },
    deleteSecret: (a: string) => remove(a).catch(() => undefined),
    removeSecret: remove,
    providerSecretAccount: (id: string, uid?: string | null) => (uid ? `provider:${uid}:${id}` : `provider:${id}`),
  };
});

/** The GitHub connector, as githubAuth.ts has it. */
const github = vi.hoisted(() => ({ connector: null as string | null, off: false }));
vi.mock("@/lib/githubAuth", () => ({
  githubServer: () => (github.connector && !github.off ? { id: github.connector } : undefined),
  githubTurnedOff: () => !!github.connector && github.off,
  adoptGithub: async (signIn: (id: string) => Promise<void>) => {
    const id = github.connector ?? "arrived";
    await signIn(id);
    github.connector = id;
    return id;
  },
  forgetGithub: (id: string) => {
    world.server.kept.delete(id);
    if (github.connector === id) github.connector = null;
  },
}));

const sync = await import("../keySync");
const { keyDigest, readLedger } = await import("../keyLedger");
const { hydrateProviderKeys, loadSettings, saveSettings } = await import("@/lib/settings");
type Settings = ReturnType<typeof loadSettings>;

const OPENAI = "OPENAI_API_KEY";
const GROQ = "GROQ_API_KEY";
const account = (id: string) => `provider:${ACCOUNT}:${id}`;

/** The app: its settings, saved on every change as React's effect does. */
let settings: Settings;
let stop: (() => void) | null = null;
const change = (fn: (prev: Settings) => Settings) => {
  settings = fn(settings);
  saveSettings(settings);
};
/** What the user does in Settings › Providers. */
const type = (id: "openai" | "groq", apiKey: string) => change((p) => ({ ...p, [id]: { ...p[id], apiKey } }));

async function open(): Promise<void> {
  stop?.();
  sync.resetKeySync();
  await hydrateProviderKeys();
  settings = loadSettings();
  stop = sync.startKeySync({ get: () => settings, set: change });
  await sync.syncNow();
}

const server = () => world.server;
const ledger = () => readLedger(ACCOUNT);
const inKeychain = (id: string) => world.keychain.get(account(id));
const later = (ms = 1000) => vi.setSystemTime(Date.now() + ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date("2026-12-17T10:00:00.000Z"));
  world.server = new FakeAccount();
  world.keychain.clear();
  world.locked = false;
  world.session = true;
  github.connector = null;
  github.off = false;
  localStorage.clear();
});
afterEach(() => {
  stop?.();
  stop = null;
  vi.useRealTimers();
});

describe("this computer in the account", () => {
  it("signs up with the system's name, and the first one is approved", async () => {
    await open();
    expect(sync.cloudSyncState()).toMatchObject({ available: true, device: { name: "PC-TRABAJO", status: "approved" }, error: null });
  });

  it("signs up once while Nyxs is open, and again with another name", async () => {
    await open();
    await sync.syncNow();
    expect(server().requests.filter((r) => r === "POST /devices")).toHaveLength(1);
    await sync.renameDevice("Trabajo <b>");
    expect(server().devices).toHaveLength(1);
    expect(server().me?.name).toBe("Trabajo b");
  });

  it("waits without keys until another computer approves it", async () => {
    server().add("Casa");
    server().put(OPENAI, "sk-casa", true);
    await open();
    expect(sync.cloudSyncState().device?.status).toBe("pending");
    expect(server().requests).not.toContain("GET /secrets/values");
    expect(settings.openai.apiKey).toBe("");
    server().me!.status = "approved";
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("sk-casa");
    expect(inKeychain("openai")).toBe("sk-casa");
  });

  it("is approved with the code from the email", async () => {
    server().add("Casa");
    await open();
    await expect(sync.sendDeviceCode("es-ES")).rejects.toMatchObject({ code: "mail_disabled" });
    expect(sync.cloudSyncState().mailDisabled).toBe(true);
    server().mail = "a@b.test";
    expect(await sync.sendDeviceCode("es-ES")).toBe(600);
    later(25_000);
    expect(await sync.sendDeviceCode("es-ES")).toBe(575);
    expect(server().mailed).toEqual(["es-ES"]);
    await expect(sync.confirmDeviceCode("000000")).rejects.toMatchObject({ code: "wrong_code" });
    await sync.confirmDeviceCode("042317");
    expect(sync.cloudSyncState().device?.status).toBe("approved");
  });

  it("asks about a new computer once", async () => {
    await open();
    const other = server().add("Portátil", "pending");
    await sync.syncNow();
    expect(sync.cloudSyncState().asking?.id).toBe(other.id);
    sync.answered(other.id);
    await open();
    expect(sync.cloudSyncState().asking).toBeNull();
    expect(sync.cloudSyncState().devices.map((d) => d.name)).toContain("Portátil");
  });

  it("asks for another pass when the server no longer takes the one it has", async () => {
    await open();
    server().passes++;
    await sync.syncNow();
    expect(sync.cloudSyncState().error).toBeNull();
    expect(server().requests.filter((r) => r.endsWith("/grant"))).toHaveLength(2);
  });

  it("makes nothing of an account without the cloud", async () => {
    for (const everything of [{ status: 404 }, { status: 200 }, { status: 503, error: "cloud_disabled" }, { status: 403, error: "not_allowed" }]) {
      localStorage.clear();
      server().requests = [];
      server().everything = everything;
      await open();
      expect(sync.cloudSyncState()).toMatchObject({ available: false, error: null });
      // Nor does it tell that server about this computer.
      expect(new Set(server().requests)).toEqual(new Set(["GET /devices"]));
    }
  });
});

describe("a server that is being replaced", () => {
  it("doesn't take the cloud from an account that has it", async () => {
    await open();
    expect(sync.cloudSyncState().available).toBe(true);
    server().everything = { status: 404 };
    await sync.syncNow();
    expect(sync.cloudSyncState().available).toBe(true);
    server().everything = { status: 403, error: "not_allowed" };
    await sync.syncNow();
    expect(sync.cloudSyncState().available).toBe(false);
  });
});

describe("sharing a key", () => {
  it("goes to every computer when the user says so, and not before", async () => {
    await open();
    type("openai", "sk-1");
    await sync.syncNow();
    expect(server().secrets.size).toBe(0);
    await sync.shareKey("openai", "devices");
    expect(server().secrets.get(OPENAI)).toMatchObject({ value: "sk-1", devices: true });
    expect(sync.keyPlace(sync.cloudSyncState(), OPENAI)).toBe("devices");
    expect(ledger().entries[OPENAI]).toMatchObject({ follows: "devices", received: false });
  });

  it("sends a change of a shared key, and of one that is only in the cloud", async () => {
    await open();
    type("openai", "sk-1");
    type("groq", "gk-1");
    await sync.shareKey("openai", "devices");
    await sync.shareKey("groq", "cloud");
    later();
    type("openai", "sk-2");
    type("groq", "gk-2");
    await sync.syncNow();
    expect(server().secrets.get(OPENAI)).toMatchObject({ value: "sk-2", devices: true });
    expect(server().secrets.get(GROQ)).toMatchObject({ value: "gk-2", devices: false });
  });

  it("keeps a change made without a connection, with the time it was made", async () => {
    await open();
    type("openai", "sk-1");
    await sync.shareKey("openai", "devices");
    server().down = true;
    later(60_000);
    const when = Date.now();
    type("openai", "sk-2");
    await sync.syncNow();
    expect(sync.cloudSyncState().error).toBeTruthy();
    later(3_600_000);
    server().down = false;
    await open();
    expect(server().secrets.get(OPENAI)).toMatchObject({ value: "sk-2", updatedAt: when });
    expect(ledger().pending).toEqual({});
  });

  it("loses to a later change made on another computer, and takes it", async () => {
    await open();
    type("openai", "sk-1");
    await sync.shareKey("openai", "devices");
    server().down = true;
    later();
    type("openai", "sk-mine");
    await sync.syncNow();
    later();
    server().put(OPENAI, "sk-theirs", true);
    later();
    server().down = false;
    await sync.syncNow();
    expect(server().secrets.get(OPENAI)?.value).toBe("sk-theirs");
    expect(settings.openai.apiKey).toBe("sk-theirs");
    expect(inKeychain("openai")).toBe("sk-theirs");
  });

  it("wins with a clock that runs late", async () => {
    server().ahead = 20 * 60_000;
    await open();
    type("openai", "sk-1");
    await sync.shareKey("openai", "devices");
    server().put(OPENAI, "sk-2", true);
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("sk-2");
    later();
    type("openai", "sk-3");
    await sync.syncNow();
    expect(server().secrets.get(OPENAI)?.value).toBe("sk-3");
    expect(settings.openai.apiKey).toBe("sk-3");
  });

  it("wins over the version it was changed from, with a clock a little late", async () => {
    server().ahead = 3_000;
    server().put(OPENAI, "sk-1", true);
    await open();
    expect(settings.openai.apiKey).toBe("sk-1");
    later(500);
    type("openai", "sk-2");
    await sync.syncNow();
    expect(server().secrets.get(OPENAI)?.value).toBe("sk-2");
    expect(settings.openai.apiKey).toBe("sk-2");
  });

  it("isn't sent back by the computers it arrives to", async () => {
    server().put(OPENAI, "sk-1", true);
    await open();
    expect(ledger().entries[OPENAI]).toMatchObject({ follows: "devices", received: true });
    later();
    server().put(OPENAI, "sk-2", true);
    await sync.syncNow();
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("sk-2");
    expect(ledger().entries[OPENAI].received).toBe(true);
    expect(server().puts).toEqual([]);
  });

  it("isn't lost when the answer is", async () => {
    await open();
    type("openai", "sk-1");
    server().loseAnswer = /^PUT/;
    await sync.shareKey("openai", "devices");
    expect(ledger().pending[OPENAI]).toBeTruthy();
    await sync.syncNow();
    expect(ledger().pending).toEqual({});
    expect(settings.openai.apiKey).toBe("sk-1");
  });

  it("isn't offered, sent or taken for a provider whose address isn't the usual one", async () => {
    await open();
    change((p) => ({ ...p, groq: { ...p.groq, apiKey: "gk-proxy", baseUrl: "https://proxy.example.com/v1" } }));
    await sync.shareKey("groq", "devices");
    expect(server().puts).toEqual([]);
    server().put(GROQ, "gk-other", true);
    await sync.syncNow();
    expect(settings.groq.apiKey).toBe("gk-proxy");
    expect(sync.cloudSyncState().different).toEqual([GROQ]);
  });

  it("drops a change the server refuses, and says it", async () => {
    server().add("Casa");
    server().put(OPENAI, "sk-casa", true);
    await open();
    type("openai", "sk-1");
    await sync.shareKey("openai", "cloud");
    expect(ledger().pending).toEqual({});
    expect(sync.cloudSyncState().error).toMatchObject({ code: "device_not_approved" });
    expect(settings.openai.apiKey).toBe("sk-1");
  });
});

describe("a key of this computer is never lost by mistake", () => {
  const shared = async () => {
    await open();
    type("openai", "sk-1");
    await sync.shareKey("openai", "devices");
    later();
  };

  it("keeps its own key when another one is shared", async () => {
    world.keychain.set(account("openai"), "sk-own");
    server().put(OPENAI, "sk-shared", true);
    await open();
    expect(settings.openai.apiKey).toBe("sk-own");
    expect(inKeychain("openai")).toBe("sk-own");
    expect(sync.cloudSyncState().different).toEqual([OPENAI]);
    expect(sync.keyPlace(sync.cloudSyncState(), OPENAI)).toBe("here");
    // Unless the user makes theirs the shared one.
    later();
    await sync.shareKey("openai", "devices");
    expect(server().secrets.get(OPENAI)?.value).toBe("sk-own");
  });

  it("doesn't take an unreadable keychain for an empty one", async () => {
    world.keychain.set(account("openai"), "sk-own");
    server().put(OPENAI, "sk-shared", true);
    world.locked = true;
    await open();
    expect(settings.openai.apiKey).toBe("");
    world.locked = false;
    await sync.syncNow();
    expect(inKeychain("openai")).toBe("sk-own");
    expect(settings.openai.apiKey).toBe("");
    await open();
    expect(settings.openai.apiKey).toBe("sk-own");
  });

  it("deletes nothing only because it's missing from the list", async () => {
    await shared();
    server().secrets.clear();
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("sk-1");
    expect(inKeychain("openai")).toBe("sk-1");
  });

  it("keeps its copy when sharing is turned off elsewhere, and leaves it alone from then on", async () => {
    await shared();
    server().put(OPENAI, "sk-1", false);
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("sk-1");
    expect(ledger().entries[OPENAI].follows).toBe("none");
    later();
    server().put(OPENAI, "sk-2", false);
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("sk-1");
  });

  it("deletes a shared key that was deleted elsewhere", async () => {
    await shared();
    server().remove(OPENAI);
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("");
    expect(inKeychain("openai")).toBeUndefined();
    expect(ledger().entries).toEqual({});
  });

  it("never deletes one that wasn't shared, whatever `deleted` says", async () => {
    server().deletions.set(OPENAI, Date.now() + 5_000);
    world.keychain.set(account("openai"), "sk-own");
    await open();
    type("groq", "gk-1");
    await sync.shareKey("groq", "cloud");
    server().deletions.set(GROQ, Date.now() + 5_000);
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("sk-own");
    expect(settings.groq.apiKey).toBe("gk-1");
  });

  it("keeps one changed after it was deleted elsewhere, and shares it again", async () => {
    await shared();
    server().down = true;
    await sync.syncNow();
    server().remove(OPENAI);
    later();
    type("openai", "sk-2");
    server().down = false;
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("sk-2");
    expect(server().secrets.get(OPENAI)).toMatchObject({ value: "sk-2", devices: true });
  });

  it("keeps one changed before it was deleted elsewhere: it isn't the one that was shared", async () => {
    await shared();
    server().down = true;
    type("openai", "sk-2");
    await sync.syncNow();
    later();
    server().remove(OPENAI);
    later();
    server().down = false;
    await sync.syncNow();
    expect(server().secrets.has(OPENAI)).toBe(false);
    expect(settings.openai.apiKey).toBe("sk-2");
    expect(ledger().entries[OPENAI]).toBeUndefined();
  });

  it("keeps one it can't tell was the shared one", async () => {
    await shared();
    // An older Nyxs, which keeps no notes, changed it.
    stop?.();
    world.keychain.set(account("openai"), "sk-older");
    server().remove(OPENAI);
    await open();
    expect(settings.openai.apiKey).toBe("sk-older");
  });

  it("doesn't replace one it can't tell was the shared one either", async () => {
    await shared();
    stop?.();
    world.keychain.set(account("openai"), "sk-older");
    server().put(OPENAI, "sk-2", true);
    await open();
    expect(settings.openai.apiKey).toBe("sk-older");
    expect(sync.cloudSyncState().different).toEqual([OPENAI]);
  });

  it("doesn't delete over a deletion older than the copy it has", async () => {
    server().put(OPENAI, "sk-shared", true);
    await open();
    server().put(OPENAI, "sk-shared", false);
    server().deletions.set(OPENAI, Date.now() - 60_000);
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("sk-shared");
  });

  it("leaves what the user typed just before a key was put in place", async () => {
    await shared();
    stop?.();
    let first = true;
    stop = sync.startKeySync({
      get: () => settings,
      // React applies the change after another that was already waiting.
      set: (fn) => {
        if (first) type("openai", "sk-typed");
        first = false;
        change(fn);
      },
    });
    server().put(OPENAI, "sk-2", true);
    await sync.syncNow();
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("sk-typed");
    expect(server().secrets.get(OPENAI)?.value).toBe("sk-typed");
  });

  it("doesn't replace what the user typed while the others' keys were on their way", async () => {
    await shared();
    server().put(OPENAI, "sk-2", true);
    const real = server().command.bind(server());
    server().command = (cmd, args) => {
      const out = real(cmd, args);
      if (args.what === "secrets") type("openai", "sk-typed");
      return out;
    };
    await sync.syncNow();
    server().command = real;
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("sk-typed");
    expect(server().secrets.get(OPENAI)?.value).toBe("sk-typed");
  });

  it("survives a damaged note of what was shared", async () => {
    await shared();
    localStorage.setItem(`nyxs.cloud.keys.v1::${ACCOUNT}`, "{not json");
    server().remove(OPENAI);
    await open();
    expect(settings.openai.apiKey).toBe("sk-1");
  });
});

describe("only on this computer", () => {
  it("deletes it from the others and always keeps this copy", async () => {
    server().add("Casa");
    await open();
    server().me!.status = "approved";
    server().put(OPENAI, "sk-casa", true);
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("sk-casa");
    later();
    await sync.shareKey("openai", "here");
    expect(server().secrets.has(OPENAI)).toBe(false);
    expect(server().deletions.has(OPENAI)).toBe(true);
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("sk-casa");
    expect(inKeychain("openai")).toBe("sk-casa");
  });

  it("keeps this copy when the answer to the deletion is lost", async () => {
    await open();
    type("openai", "sk-1");
    await sync.shareKey("openai", "devices");
    later();
    server().loseAnswer = /^DELETE/;
    await sync.shareKey("openai", "here");
    expect(server().secrets.has(OPENAI)).toBe(false);
    await open();
    expect(settings.openai.apiKey).toBe("sk-1");
    expect(ledger().pending).toEqual({});
    expect(ledger().entries).toEqual({});
  });

  it("gives way to a later change elsewhere", async () => {
    await open();
    type("openai", "sk-1");
    await sync.shareKey("openai", "devices");
    server().down = true;
    later();
    await sync.shareKey("openai", "here");
    later();
    server().put(OPENAI, "sk-2", true);
    later();
    server().down = false;
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("sk-2");
    expect(sync.keyPlace(sync.cloudSyncState(), OPENAI)).toBe("devices");
  });

  it("names the computers left with an old copy when it goes back to the cloud only", async () => {
    await open();
    type("openai", "sk-1");
    await sync.shareKey("openai", "devices");
    later();
    server().add("Casa", "approved", { syncedAt: new Date().toISOString() });
    await sync.syncNow();
    later();
    await sync.shareKey("openai", "cloud");
    expect(ledger().entries[OPENAI]).toMatchObject({ follows: "cloud", keptIn: ["Casa"] });
  });
});

describe("taking a shared provider off this computer", () => {
  it("leaves the others theirs, and it doesn't come back on its own", async () => {
    server().put(OPENAI, "sk-shared", true);
    await open();
    expect(settings.openai.apiKey).toBe("sk-shared");
    type("openai", "");
    await sync.syncNow();
    later();
    server().put(OPENAI, "sk-shared-2", true);
    await open();
    expect(settings.openai.apiKey).toBe("");
    expect(server().secrets.get(OPENAI)?.value).toBe("sk-shared-2");
    await sync.takeKeyHere(OPENAI);
    expect(settings.openai.apiKey).toBe("sk-shared-2");
  });
});

describe("a computer that was removed", () => {
  const withKeys = async () => {
    server().put(OPENAI, "sk-shared", true);
    await open();
    type("groq", "gk-own");
    await sync.syncNow();
  };

  it("deletes what it shared and keeps the rest", async () => {
    await withKeys();
    server().me!.status = "revoked";
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("");
    expect(inKeychain("openai")).toBeUndefined();
    expect(settings.groq.apiKey).toBe("gk-own");
    expect(sync.cloudSyncState().device?.status).toBe("revoked");
  });

  it("can be added again as a new one", async () => {
    await withKeys();
    server().add("Casa");
    server().me!.status = "revoked";
    await sync.syncNow();
    await sync.addDeviceAgain();
    expect(sync.cloudSyncState().device?.status).toBe("pending");
    expect(settings.openai.apiKey).toBe("");
  });

  it("asks when its session ends, and deletes only with a yes", async () => {
    await withKeys();
    world.session = false;
    await sync.syncNow();
    expect(server().requests.at(-1)).toMatch(/\/removed$/);
    expect(settings.openai.apiKey).toBe("sk-shared");
    server().everything = { status: 404, error: "not_found" };
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("sk-shared");
    server().everything = null;
    server().me!.status = "revoked";
    await sync.syncNow();
    expect(settings.openai.apiKey).toBe("");
    expect(settings.groq.apiKey).toBe("gk-own");
  });

  it("deletes them from the sign-in screen too, where there are no settings", async () => {
    await withKeys();
    stop?.();
    sync.resetKeySync();
    server().me!.status = "revoked";
    world.locked = true;
    await sync.checkRemoved();
    expect(inKeychain("openai")).toBe("sk-shared");
    world.locked = false;
    await sync.checkRemoved();
    expect(inKeychain("openai")).toBeUndefined();
    expect(inKeychain("groq")).toBe("gk-own");
    server().requests = [];
    await sync.checkRemoved();
    expect(server().requests).toEqual([]);
  });
});

it("notes nothing of keys that were never shared", async () => {
  // The session host saves the account's keys as settings too, and they must not leave its memory.
  await hydrateProviderKeys();
  settings = loadSettings();
  const before = localStorage.length;
  type("openai", "sk-1");
  type("openai", "");
  expect(Object.keys(localStorage).filter((k) => k.startsWith("nyxs.cloud"))).toEqual([]);
  expect(localStorage.length).toBeLessThanOrEqual(before + 1);
});

it("keeps no key where it keeps its notes", async () => {
  await open();
  type("openai", "sk-very-secret");
  await sync.shareKey("openai", "devices");
  expect(JSON.stringify({ ...localStorage })).not.toContain("sk-very-secret");
});

describe("the tokens kept in Rust", () => {
  const GITHUB = "GITHUB_TOKEN";
  const CLAUDE = "CLAUDE_CODE_OAUTH_TOKEN";
  const connect = (token: string, id = "gh") => {
    github.connector = id;
    server().kept.set(id, token);
  };

  it("stay here until the user says otherwise", async () => {
    connect("gho_1");
    server().kept.set("claude", "sk-ant-oat01-1");
    await open();
    await sync.syncNow();
    expect(server().puts).toEqual([]);
    expect(sync.cloudHasGithub()).toBe(false);
    expect(sync.keyPlace(sync.cloudSyncState(), GITHUB)).toBe("here");
  });

  it("go where the user chooses, and come back", async () => {
    connect("gho_1");
    await open();
    await sync.shareCloudKey(GITHUB, "cloud");
    expect(server().secrets.get(GITHUB)).toMatchObject({ value: "gho_1", devices: false });
    expect(sync.cloudHasGithub()).toBe(true);
    expect(ledger().entries[GITHUB]).toMatchObject({ follows: "cloud", connector: "gh" });
    later();
    await sync.shareCloudKey(GITHUB, "devices");
    expect(server().secrets.get(GITHUB)).toMatchObject({ devices: true });
    later();
    await sync.shareCloudKey(GITHUB, "here");
    expect(server().secrets.has(GITHUB)).toBe(false);
    expect(sync.cloudHasGithub()).toBe(false);
    expect(server().kept.get("gh")).toBe("gho_1");
  });

  it("have the digest Rust gives them", async () => {
    // `the_digest_is_the_interfaces` in cloud_keys.rs has the same one.
    expect(await keyDigest("gho_abc")).toBe("0079591528a587653078b9ea4c1e8a3c");
  });

  it("never show their value: not in the ledger, the state nor what the page asked", async () => {
    server().put(CLAUDE, "sk-ant-oat01-secret", true);
    connect("gho_secret");
    await open();
    await sync.shareCloudKey(GITHUB, "devices");
    const seen = JSON.stringify([Object.entries({ ...localStorage }), sync.cloudSyncState()]);
    expect(seen).not.toMatch(/gho_secret|oat01/);
    expect(server().kept.get("claude")).toBe("sk-ant-oat01-secret");
  });

  it("ask for another pass when the server no longer takes this one", async () => {
    connect("gho_1");
    await open();
    await sync.shareCloudKey(GITHUB, "devices");
    server().passes++;
    later();
    connect("gho_2");
    await sync.syncNow();
    expect(server().secrets.get(GITHUB)?.value).toBe("gho_2");
  });

  it("connect GitHub on a computer that didn't have it, and follow its changes", async () => {
    server().put(GITHUB, "gho_casa", true);
    await open();
    expect(github.connector).toBe("arrived");
    expect(server().kept.get("arrived")).toBe("gho_casa");
    later();
    server().put(GITHUB, "gho_casa_2", true);
    await sync.syncNow();
    expect(server().kept.get("arrived")).toBe("gho_casa_2");
    later();
    server().remove(GITHUB);
    await sync.syncNow();
    expect(github.connector).toBeNull();
    expect(server().puts).toEqual([]);
  });

  it("leave alone a computer connected on its own, or with the connector off", async () => {
    server().put(GITHUB, "gho_casa", true);
    connect("gho_own");
    await open();
    expect(server().kept.get("gh")).toBe("gho_own");
    expect(sync.cloudSyncState().different).toEqual([GITHUB]);
    later();
    server().remove(GITHUB);
    await sync.syncNow();
    expect(server().kept.get("gh")).toBe("gho_own");
    github.off = true;
    server().put(GITHUB, "gho_casa", true);
    await sync.syncNow();
    expect(server().kept.get("gh")).toBe("gho_own");
  });

  it("send the new one after connecting again, and don't come back after disconnecting", async () => {
    connect("gho_1");
    await open();
    await sync.shareCloudKey(GITHUB, "devices");
    later();
    connect("gho_2", "gh2");
    await sync.syncNow();
    expect(server().secrets.get(GITHUB)).toMatchObject({ value: "gho_2", devices: true });
    github.connector = null;
    await sync.syncNow();
    await sync.syncNow();
    expect(github.connector).toBeNull();
    expect(server().secrets.get(GITHUB)?.value).toBe("gho_2");
    expect(ledger().declined).toEqual([GITHUB]);
    await sync.takeKeyHere(GITHUB);
    expect(server().kept.get("arrived")).toBe("gho_2");
  });

  it("with no connection, wait and go once", async () => {
    connect("gho_1");
    await open();
    server().down = true;
    await sync.shareCloudKey(GITHUB, "cloud");
    await sync.syncNow();
    expect(server().secrets.has(GITHUB)).toBe(false);
    server().down = false;
    await sync.syncNow();
    await sync.syncNow();
    expect(server().puts.filter((p) => p.key === GITHUB)).toHaveLength(1);
  });

  it("a pasted one that was in the cloud stays, and isn't taken for this computer's", async () => {
    server().put(GITHUB, "ghp_pasted", false);
    connect("gho_1");
    await open();
    expect(server().secrets.get(GITHUB)?.value).toBe("ghp_pasted");
    expect(sync.isAnothers(sync.cloudSyncState(), GITHUB)).toBe(true);
    expect(sync.cloudHasGithub()).toBe(true);
    await sync.shareCloudKey(GITHUB, "cloud");
    expect(server().secrets.get(GITHUB)?.value).toBe("gho_1");
    expect(sync.isAnothers(sync.cloudSyncState(), GITHUB)).toBe(false);
  });

  it("a token pasted in place of the one sent from here is the cloud's alone", async () => {
    connect("gho_1");
    await open();
    await sync.shareCloudKey(GITHUB, "cloud");
    later();
    await sync.pasteToCloud(GITHUB, " github_pat_1 ");
    await sync.syncNow();
    expect(server().secrets.get(GITHUB)).toMatchObject({ value: "github_pat_1", devices: false });
    expect(sync.isAnothers(sync.cloudSyncState(), GITHUB)).toBe(true);
    expect(server().kept.get("gh")).toBe("gho_1");
  });

  it("a sign-in that renews itself is neither sent nor replaced", async () => {
    server().put(GITHUB, "gho_casa", true);
    connect("ghu_1");
    server().renews = true;
    await open();
    expect(sync.cloudSyncState().kept[GITHUB]).toMatchObject({ digest: "", renews: true });
    expect(server().kept.get("gh")).toBe("ghu_1");
    expect(server().puts).toEqual([]);
  });

  it("a removed computer loses the ones it shared", async () => {
    connect("gho_1");
    server().put(CLAUDE, "sk-ant-oat01-1", true);
    await open();
    await sync.shareCloudKey(GITHUB, "devices");
    server().me!.status = "revoked";
    await sync.syncNow();
    expect(server().kept.size).toBe(0);
    expect(github.connector).toBeNull();
  });
});
