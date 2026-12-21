// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTranslations, setLanguage } from "@/lib/i18n";
import { revealClipSection, setInspectorTab } from "@/lib/video/inspectorFocus";
import { setMotion, setTextMotion } from "@/lib/video/motionEdits";
import { emptyTimeline, type Clip, type TextClip, type Timeline } from "@/lib/video/timelineSchema";
import { getTimelineState, openTimeline, resetTimelineStoreForTests, setPlayhead, setTimelineIo, timelineActions } from "@/lib/video/timelineStore";
import { Inspector } from "../inspector/Inspector";

const { videoPanel: t, videoLibrary: tl } = getTranslations("en-US");

function doc(): Timeline {
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 });
  tl.assets = [{ id: "pic", kind: "image", src: "media/p.png", name: "p.png" }];
  tl.compositions[0].tracks[0].clips.push({ id: "photo", type: "image", assetId: "pic", from: 0, durationInFrames: 120, opacity: { keyframes: [{ frame: 0, value: 0 }, { frame: 30, value: 1 }] } });
  tl.compositions[0].tracks[1].clips.push({ id: "title", type: "text", text: "Travel", from: 0, durationInFrames: 120, style: { fontFamily: "Inter", fontSize: 60, fontWeight: 700, color: "#fff", align: "center" } });
  return tl;
}
const clip = (id: string) => getTimelineState().timeline!.compositions[0].tracks.flatMap((tr) => tr.clips).find((c) => c.id === id) as Clip;
const group = (name: string) => within(screen.getByRole("radiogroup", { name }));
const pick = (section: string, name: string) => fireEvent.click(group(section).getByRole("radio", { name }));

/** The app's own dropdown: its button, not a section with the same name. */
const dropdown = (name: string) => screen.queryAllByRole("button", { name }).find((b) => b.getAttribute("aria-haspopup") === "menu");
function choose(name: string, option: string) {
  fireEvent.click(dropdown(name)!);
  fireEvent.click(screen.getByRole("menuitemradio", { name: option }));
}

async function show(id: string) {
  await act(async () => {
    timelineActions.select([id]);
    setInspectorTab("animate");
    render(<Inspector workspace="ws" slug="p" />);
  });
}

beforeEach(async () => {
  await setLanguage("en-US");
  Element.prototype.scrollIntoView = vi.fn();
  let json = JSON.stringify(doc());
  setTimelineIo({ read: async () => json, write: async (_w, _s, next) => void (json = next), watch: () => () => undefined });
  await openTimeline("ws", "p");
  setPlayhead(0);
});
afterEach(() => {
  cleanup();
  resetTimelineStoreForTests();
  setTimelineIo();
});

describe("the Animate tab", () => {
  it("a card does the same as the agent, and its settings show under it", async () => {
    await show("photo");
    const before = getTimelineState().timeline!;
    pick(t.animationIn, tl.moveSlide);
    expect(getTimelineState().timeline).toEqual(setMotion(before, "Main", ["photo"], { in: { kind: "slide-left" } }));
    choose(t.direction, t.directions.fromBottom);
    expect(clip("photo").motion?.in).toMatchObject({ kind: "slide-up", durationInFrames: 18 });
    pick(t.animationIn, t.maskNone);
    expect(clip("photo").motion).toBeUndefined();
    act(() => void timelineActions.undo());
    expect(clip("photo").motion?.in?.kind).toBe("slide-up");
  });

  it("following the music takes the place of the speed", async () => {
    await show("photo");
    pick(t.motionLoop, tl.motionLoops.pulse);
    expect(screen.getByRole("textbox", { name: t.speed })).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: t.followMusic }));
    expect(clip("photo").motion?.loop).toMatchObject({ kind: "pulse", sync: "music" });
    expect(screen.queryByRole("textbox", { name: t.speed })).toBeNull();
    // Nothing to hear in this video.
    expect(screen.getByText(t.followMusicQuiet)).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: t.followMusic }));
    expect(clip("photo").motion?.loop).not.toHaveProperty("sync");
  });

  it("a text comes in by letters, and its pace is read and set in seconds", async () => {
    await show("title");
    const before = getTimelineState().timeline!;
    pick(t.animationIn, tl.textMotions.ripple);
    expect(getTimelineState().timeline).toEqual(setTextMotion(before, "Main", ["title"], "ripple", "in"));
    fireEvent.click(screen.getByRole("radio", { name: t.byWord }));
    choose(t.textOrder, t.textOrders.end);
    expect((clip("title") as TextClip).animation?.in).toMatchObject({ unit: "word", order: "end" });
    // It goes on being the same one, and one word has nothing to wait for.
    expect(group(t.animationIn).getByRole("radio", { name: tl.textMotions.ripple }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("textbox", { name: t.textSpread })).toBeNull();
    // To leave, the plain ones: one of them doesn't touch how it comes in.
    pick(t.animationOut, tl.motionMoves.shrink);
    expect(clip("title")).toMatchObject({ animation: { in: { unit: "word" } }, motion: { out: { kind: "shrink" } } });
  });

  it("shapes the curve to the next keyframe, also from the keyboard", async () => {
    await show("photo");
    fireEvent.click(screen.getByRole("button", { name: `${t.curve}: ${t.curves.linear}` }));
    const menu = within(screen.getByRole("dialog", { name: t.curveTitle }));
    fireEvent.click(menu.getByRole("radio", { name: t.curves.bounce }));
    const easing = () => (clip("photo").opacity as { keyframes: { easing?: unknown }[] }).keyframes.map((k) => k.easing);
    expect(easing()).toEqual(["bounce", undefined]);
    fireEvent.click(menu.getByRole("radio", { name: t.curveOwn }));
    fireEvent.keyDown(menu.getByRole("slider", { name: t.curveHandleStart }), { key: "ArrowUp", shiftKey: true });
    expect(easing()[0]).toEqual({ bezier: [0.4, 0.1, 0.2, 1] });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("turns the blur off on a clip when the whole video has it", async () => {
    timelineActions.updateComposition({ motionBlur: 0.5 });
    await show("photo");
    const toggle = screen.getByRole("switch", { name: t.motionBlur });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(clip("photo").motionBlur).toBe(0);
    fireEvent.click(toggle);
    expect(clip("photo")).not.toHaveProperty("motionBlur");
  });

  it("opens the transition when something points at it", async () => {
    await show("photo");
    expect(dropdown(t.transitionIn)).toBeUndefined();
    act(() => revealClipSection("photo", "transition"));
    expect(dropdown(t.transitionIn)).toBeTruthy();
  });

  it("nothing plays until a card is pointed at", async () => {
    const frames = vi.spyOn(globalThis, "requestAnimationFrame");
    await show("photo");
    expect(frames).not.toHaveBeenCalled();
    fireEvent.mouseEnter(group(t.motionLoop).getByRole("radio", { name: tl.motionLoops.float }));
    expect(frames).toHaveBeenCalled();
    frames.mockRestore();
  });
});

it("with nothing selected, the whole video's blur", async () => {
  await act(async () => {
    timelineActions.select([]);
    render(<Inspector workspace="ws" slug="p" />);
  });
  fireEvent.click(screen.getByRole("switch", { name: t.motionBlur }));
  expect(getTimelineState().timeline!.compositions[0].motionBlur).toBe(0.5);
});
