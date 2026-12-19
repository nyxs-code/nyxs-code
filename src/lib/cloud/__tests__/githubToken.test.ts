import { describe, expect, it } from "vitest";
import { newTokenUrl, repoOf } from "../githubToken";

describe("the cloud's GitHub token", () => {
  it("is made for the repository's owner", () => {
    expect(repoOf("https://github.com/nyxs-code/nyxs-code.git")).toEqual({ owner: "nyxs-code", name: "nyxs-code" });
    expect(repoOf("https://gitlab.com/a/b")).toBeNull();
    const url = new URL(newTokenUrl("https://github.com/nyxs-code/nyxs-code"));
    expect(Object.fromEntries(url.searchParams)).toEqual({ name: "Nyxs Cloud", target_name: "nyxs-code", contents: "write", pull_requests: "write" });
    expect(new URL(newTokenUrl()).searchParams.has("target_name")).toBe(false);
  });
});
