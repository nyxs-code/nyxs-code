// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SessionRepo } from "@/lib/chatStore";
import type { SessionPrLink } from "@/lib/sessionPrLinks";

const link = (repo: string, number: number): SessionPrLink => ({ host: "github.com", repo, number, url: `https://github.com/${repo}/pull/${number}`, linkedAt: number }) as SessionPrLink;
const back = vi.hoisted(() => ({ states: {} as Record<string, object | null>, prs: [] as unknown[], read: [] as string[] }));
vi.mock("@/lib/gitState", () => ({ loadGitState: async (cwd: string) => back.states[cwd] ?? null }));
vi.mock("@/lib/sessionStorage", async (load) => ({ ...(await load<object>()), sessionPrState: async () => ({ prs: back.prs, createdAt: 0 }) }));
vi.mock("@/lib/fsWatch", async (load) => ({ ...(await load<object>()), subscribeSourceChange: () => () => {}, subscribeGitChange: () => () => {} }));
vi.mock("@/lib/prArchive", async (load) => ({
  ...(await load<object>()),
  prLookup: async () => ({ repos: [], fork: false }),
  fetchBranchPrDetails: async () => null,
  readPrLink: async (cwd: string, l: SessionPrLink) => {
    back.read.push(`${cwd} ${l.repo}#${l.number}`);
    return { link: l, pr: null, problem: null };
  },
}));

const { SessionGitBars } = await import("@/components/SessionGitBars");
const { useDiffRepo } = await import("@/lib/diffRepo");
const { repoOfFile } = await import("@/lib/app/useVisualPrompts");
const { getTranslations } = await import("@/lib/i18n");
const t = getTranslations("en-US").gitBar;

const APP = "cloud://home/nyxs/wt/app/s1";
const API: SessionRepo = { url: "https://github.com/acme/api.git", workspace: "cloud://home/nyxs/projects/api", path: "cloud://home/nyxs/wt/api/s1", branch: "nyxs/s1" };
const changed = (added: number) => ({ branch: "nyxs/s1", defaultBranch: "main", added, removed: 0, dirty: true, ahead: 0, pushed: "" });
const bars = async (repos: SessionRepo[]) => {
  const [openReview, createPr] = [vi.fn(), vi.fn()];
  await act(async () => void render(<SessionGitBars sessionId="s1" dir={APP} sessionWorkspace={null} name="app" repos={repos} working={false} openReview={openReview} createPr={createPr} />));
  return { openReview, createPr };
};
afterEach(() => {
  cleanup();
  back.prs = [];
  back.read = [];
});

describe("the Git bars of a session with several repositories", () => {
  it("are one for each with changes, and each one's buttons are for its own", async () => {
    back.states = { [APP]: changed(3), [API.path]: changed(7) };
    const { openReview, createPr } = await bars([API]);
    expect(await screen.findByText("app")).toBeTruthy();
    expect(screen.getByText("api")).toBeTruthy();
    const { result } = renderHook(() => useDiffRepo(APP));
    const [own, other] = screen.getAllByRole("button", { name: t.viewChanges });
    await userEvent.click(other);
    expect(result.current).toEqual({ dir: API.path, name: "api" });
    await userEvent.click(own);
    expect(result.current).toBeNull();
    expect(openReview).toHaveBeenCalledTimes(2);
    for (const b of screen.getAllByRole("button", { name: t.createPr })) await userEvent.click(b);
    // The folder as its computer names it.
    expect(createPr.mock.calls).toEqual([[], ["/home/nyxs/wt/api/s1"]]);
  });

  it("isn't there for one without changes", async () => {
    back.states = { [APP]: changed(3), [API.path]: { ...changed(0), dirty: false } };
    await bars([API]);
    expect(await screen.findByText("app")).toBeTruthy();
    expect(screen.queryByText("api")).toBeNull();
  });

  it("each looks at the session's pull requests of its own repository", async () => {
    back.states = { [APP]: changed(1), [API.path]: changed(1) };
    back.prs = [link("acme/app", 1), link("acme/api", 2)];
    await bars([API]);
    await vi.waitFor(() => expect(new Set(back.read)).toEqual(new Set([`${APP} acme/app#1`, `${API.path} acme/api#2`])));
  });
});

it("a file is in the changes of the repository it belongs to", () => {
  expect(repoOfFile("/home/nyxs/wt/api/s1/src/a.ts", [API])).toBe(API);
  expect(repoOfFile("/home/nyxs/wt/api/s10/a.ts", [API])).toBeUndefined();
  expect(repoOfFile("src/a.ts", [API])).toBeUndefined();
  expect(repoOfFile("C:\\wt\\api\\a.ts", [{ ...API, path: "C:/wt/api" }])).toBeTruthy();
});
