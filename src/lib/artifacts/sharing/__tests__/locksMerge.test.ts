// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Artifact } from "../../types";
import { blockingLock, lockFor, markRegion, regionHtml } from "../locks";
import { reapplyJson, reapplyText } from "../merge";
import type { ShareLock } from "../types";

const shared = (role: "owner" | "editor" = "editor"): Artifact => ({
  id: "shared-r1",
  name: "Plan",
  type: "document",
  createdAt: 1,
  updatedAt: 1,
  openedAt: 1,
  version: 1,
  share: { remoteId: "r1", role, owner: { id: 1, email: "o@x.dev" }, versions: {} },
});

describe("lockFor", () => {
  const locks: ShareLock[] = [
    { target: "part:board:b1", everyone: true, userIds: [] },
    { target: "region:page#intro", everyone: false, userIds: [5] },
  ];

  it("finds the lock that holds for the user, never for the owner", () => {
    expect(lockFor(shared(), locks, "part:board:b1", 5)?.target).toBe("part:board:b1");
    expect(lockFor(shared(), locks, "region:page#intro", 5)?.target).toBe("region:page#intro");
    expect(lockFor(shared(), locks, "region:page#intro", 6)).toBeNull();
    expect(lockFor(shared(), locks, "region:board:b1#x", 6)?.target).toBe("part:board:b1");
    expect(lockFor(shared(), [{ target: "artifact", everyone: true, userIds: [] }], "part:page", 6)?.target).toBe("artifact");
    expect(lockFor(shared("owner"), locks, "part:board:b1", 1)).toBeNull();
    expect(lockFor(shared(), locks, "part:board:b1", 1)).toBeNull();
  });
});

describe("blockingLock", () => {
  const page = '<body><h1>T</h1><section data-nyxs-part="intro">\n  <p>Hi</p>\n</section><p>rest</p></body>';
  const region: ShareLock[] = [{ target: "region:page#intro", everyone: true, userIds: [] }];

  it("lets the rest change, not the region (white space aside), and not its removal", () => {
    expect(blockingLock(shared(), region, "page", page, page.replace("rest", "more"), 5)).toBeNull();
    expect(blockingLock(shared(), region, "page", page, page.replace("\n  <p>Hi</p>\n", " <p>Hi</p> "), 5)).toBeNull();
    expect(blockingLock(shared(), region, "page", page, page.replace("Hi", "Bye"), 5)?.target).toBe("region:page#intro");
    expect(blockingLock(shared(), region, "page", page, "<p>gone</p>", 5)?.target).toBe("region:page#intro");
  });

  it("keeps a locked artboard on the canvas", () => {
    const doc = (ids: string[]) => JSON.stringify({ pages: [{ id: "p", items: ids.map((id) => ({ kind: "artboard", id })) }] });
    const locks: ShareLock[] = [{ target: "part:board:b1", everyone: true, userIds: [] }];
    expect(blockingLock(shared(), locks, "design", doc(["b1", "b2"]), doc(["b1"]), 5)).toBeNull();
    expect(blockingLock(shared(), locks, "design", doc(["b1", "b2"]), doc(["b2"]), 5)?.target).toBe("part:board:b1");
  });
});

describe("markRegion", () => {
  const html = "<!doctype html>\n<html><head><style>p { color: red }</style><script>var s = '<p>x</p>';</script></head>\n<body>\n  <p class=\"a\">one</p>\n  <p class=\"a\">two</p>\n</body></html>";

  it("adds the attribute in the page's own text and nowhere else", () => {
    const out = markRegion(html, { selector: "p.a", path: "p.a", text: "two", html: '<p class="a">two</p>' })!;
    expect(out.html).toBe(html.replace('<p class="a">two', `<p data-nyxs-part="${out.regionId}" class="a">two`));
    expect(regionHtml(out.html, out.regionId)).toBe(`<p data-nyxs-part="${out.regionId}" class="a">two</p>`);
  });

  it("keeps an element's own id, and is null for one that isn't there", () => {
    const marked = '<body><div data-nyxs-part="hero">x</div></body>';
    expect(markRegion(marked, { selector: "div", path: "div", text: "x", html: '<div data-nyxs-part="hero">x</div>' })).toEqual({ html: marked, regionId: "hero" });
    expect(markRegion(html, { selector: "table", path: "table", text: "", html: "<table></table>" })).toBeNull();
  });
});

describe("reapplying a change on someone else's", () => {
  const base = ["a", "b", "c", "d", "e", "f", "g"].join("\n");

  it("merges changes to different lines, and refuses the same line", () => {
    const mine = base.replace("f", "F");
    const theirs = base.replace("a", "A");
    expect(reapplyText(base, mine, theirs)).toBe(base.replace("a", "A").replace("f", "F"));
    expect(reapplyText(base, base.replace("d", "mine"), base.replace("d", "theirs"))).toBeNull();
  });

  it("keeps both changes to neighbouring lines (two people on consecutive paragraphs)", () => {
    expect(reapplyText(base, base.replace("c", "C"), base.replace("b", "B"))).toBe(base.replace("b", "B").replace("c", "C"));
    expect(reapplyText(base, base.replace("d", "D"), base.replace("c", "C"))).toBe(base.replace("c", "C").replace("d", "D"));
    // The same change on both sides is one change.
    expect(reapplyText(base, base.replace("c", "C").replace("f", "F"), base.replace("c", "C"))).toBe(base.replace("c", "C").replace("f", "F"));
  });

  it("merges lines added and removed apart, and refuses two additions at the same place", () => {
    const added = (after: string, line: string, text = base) => text.replace(`${after}\n`, `${after}\n${line}\n`);
    expect(reapplyText(base, added("b", "new mine"), base.replace("e\n", ""))).toBe(added("b", "new mine", base.replace("e\n", "")));
    expect(reapplyText(base, added("c", "x"), added("c", "y"))).toBeNull();
    // Added inside what the other replaced: there's no telling where it goes.
    expect(reapplyText(base, added("c", "x"), base.replace("c\nd", "CD"))).toBeNull();
    // An addition next to a replacement keeps both.
    expect(reapplyText(base, added("c", "x"), base.replace("d", "D"))).toBe(added("c", "x", base.replace("d", "D")));
  });

  it("gives the text back exactly, with or without a last line break and with CRLF", () => {
    const crlf = "a\r\nb\r\nc\r\n";
    expect(reapplyText(crlf, crlf.replace("a", "A"), crlf.replace("c", "C"))).toBe("A\r\nb\r\nC\r\n");
    expect(reapplyText("a\nb", "A\nb", "a\nB")).toBe("A\nB");
  });

  it("merges a design by page, item and comment ids", () => {
    const doc = (items: object[], comments: object[] = []) => JSON.stringify({ pages: [{ id: "p1", name: "Page", items }], comments });
    const b1 = { kind: "artboard", id: "b1", x: 0 };
    const b2 = { kind: "artboard", id: "b2", x: 900 };
    const baseDoc = doc([b1, b2]);
    const mine = doc([{ ...b1, x: 10 }, b2, { kind: "note", id: "n1" }]);
    const theirs = doc([b1, { ...b2, x: 950 }], [{ id: "c1", text: "hi" }]);
    expect(JSON.parse(reapplyJson(baseDoc, mine, theirs)!)).toEqual(JSON.parse(doc([{ ...b1, x: 10 }, { ...b2, x: 950 }, { kind: "note", id: "n1" }], [{ id: "c1", text: "hi" }])));
    expect(reapplyJson(baseDoc, doc([{ ...b1, x: 10 }, b2]), doc([{ ...b1, x: 20 }, b2]))).toBeNull();
  });
});
