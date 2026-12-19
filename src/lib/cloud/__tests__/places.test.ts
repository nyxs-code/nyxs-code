// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import type { ProviderId } from "@/lib/models";
import { loadSettings } from "@/lib/settings";
import { emptyLedger } from "../keyLedger";
import type { CloudSyncState } from "../keySync";
import { claudeEnds, keepOnlyHere, lacksCredential, notePlaces, placeNotes, reachOf, type PlaceNotes } from "../places";

const settings = loadSettings();
const CLAUDE = "CLAUDE_CODE_OAUTH_TOKEN";
const NOTES: PlaceNotes = { onlyHere: [], codex: null, claude: null };
const DAY = 86_400_000;

/** The sync's state of an account with the cloud, which has these keys. */
const sync = (keys: string[] | null, more: Partial<CloudSyncState> = {}) =>
  ({ available: true, items: keys?.map((key) => ({ key, updatedAt: "2026-12-18T00:00:00Z", devices: false })) ?? null, ledger: emptyLedger(), different: [], kept: {}, ...more }) as CloudSyncState;
const reach = (id: ProviderId, on: boolean, keys: string[] | null, notes: Partial<PlaceNotes> = {}) => reachOf(id, on, settings, sync(keys), { ...NOTES, ...notes });

beforeEach(() => localStorage.clear());

describe("where a provider works", () => {
  it("says nothing without the cloud, or before it answers", () => {
    expect(reachOf("openai", true, settings, sync(["OPENAI_API_KEY"], { available: false }), NOTES)).toBeNull();
    expect(reach("openai", true, null)).toBeNull();
    expect(reach("nyxs", true, [])).toBeNull();
  });

  it("with an API key", () => {
    expect(reach("openai", true, ["OPENAI_API_KEY"])).toBe("all");
    expect(reach("openai", true, [])).toBe("here");
    expect(reach("openai", false, ["OPENAI_API_KEY"])).toBe("cloudOnly");
    expect(reach("openai", false, [])).toBeNull();
  });

  it("with Claude Code, whose cloud is missing unless the user keeps it here", () => {
    expect(reach("claude-code", true, [])).toBe("missing");
    expect(reach("claude-code", true, [], { onlyHere: ["claude-code"] })).toBe("here");
    expect(reach("claude-code", true, [CLAUDE])).toBe("all");
    expect(reach("claude-code", false, [CLAUDE])).toBe("cloudOnly");
  });

  it("with Codex, on its plan or on the OpenAI key", () => {
    expect(reach("codex-cli", true, [], { codex: "in" })).toBe("cloud");
    expect(reach("codex-cli", true, ["OPENAI_API_KEY"])).toBe("all");
    expect(reach("codex-cli", true, [], { codex: "out" })).toBe("missing");
    // Never seen: it may be signed in there, from another computer.
    expect(reach("codex-cli", true, [])).toBeNull();
  });

  it("with what the cloud can't run", () => {
    expect(reach("ollama", true, [])).toBe("here");
    expect(reach("grok-cli", true, [])).toBe("here");
    expect(reach("grok-cli", false, [])).toBeNull();
  });
});

describe("the end of Claude Code's access", () => {
  const entries = { [CLAUDE]: { version: "", digest: "d1", follows: "cloud" as const, received: false } };
  const at = (days: number): PlaceNotes => ({ ...NOTES, claude: { digest: "d1", at: Date.now() - days * DAY } });

  it("is a year after it was made, and is pointed out in its last month", () => {
    const state = sync([CLAUDE], { ledger: { ...emptyLedger(), entries } });
    expect(claudeEnds(state, at(0))! - Date.now()).toBeGreaterThan(364 * DAY);
    expect(reachOf("claude-code", true, settings, state, at(300))).toBe("all");
    expect(reachOf("claude-code", true, settings, state, at(340))).toBe("expiring");
  });

  it("isn't known of a token made somewhere else", () => {
    expect(claudeEnds(sync([CLAUDE]), at(340))).toBeNull();
    expect(claudeEnds(sync([CLAUDE], { ledger: { ...emptyLedger(), entries: { [CLAUDE]: { ...entries[CLAUDE], digest: "d2" } } } }), at(340))).toBeNull();
  });
});

describe("what the cloud lacks to run a model", () => {
  const lacks = (id: ProviderId, keys: string[] | null, notes: Partial<PlaceNotes> = {}, thread = false) => lacksCredential(id, settings, sync(keys), { ...NOTES, ...notes }, thread);

  it("is its key, unless the cloud hasn't said", () => {
    expect(lacks("openai", [])).toBe(true);
    expect(lacks("openai", ["OPENAI_API_KEY"])).toBe(false);
    expect(lacks("openai", null)).toBe(false);
  });

  it("is Codex's sign-in for a session, and the key for a project's thread", () => {
    expect(lacks("codex-cli", [], { codex: "in" })).toBe(false);
    expect(lacks("codex-cli", [], { codex: "out" })).toBe(true);
    expect(lacks("codex-cli", [], { codex: "in" }, true)).toBe(true);
    expect(lacks("codex-cli", ["OPENAI_API_KEY"], {}, true)).toBe(false);
  });

  it("isn't Claude Code's for a thread that has the Anthropic key", () => {
    expect(lacks("claude-code", ["ANTHROPIC_API_KEY"], {}, true)).toBe(false);
    expect(lacks("claude-code", ["ANTHROPIC_API_KEY"])).toBe(true);
  });
});

describe("what this computer remembers", () => {
  it("lasts, and a damaged note counts as none", () => {
    keepOnlyHere("claude-code", true);
    notePlaces({ codex: "in" });
    expect(placeNotes()).toEqual({ onlyHere: ["claude-code"], codex: "in", claude: null });
    keepOnlyHere("claude-code", false);
    expect(placeNotes().onlyHere).toEqual([]);
    for (const key of Object.keys(localStorage)) localStorage.setItem(key, "{");
    expect(placeNotes()).toEqual(NOTES);
  });
});
