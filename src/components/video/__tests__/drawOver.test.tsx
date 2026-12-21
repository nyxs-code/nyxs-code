// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ipc", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined), emitTo: vi.fn(async () => undefined) }));

import { getTranslations, setLanguage } from "@/lib/i18n";
import { getCompare, setCompare } from "@/lib/video/compare";
import type { VideoSelection } from "@/lib/video/editorSelection";
import { drawMark } from "@/lib/video/marksSend";
import { getMarks, resetMarksForTests } from "@/lib/video/marksStore";
import { setStage } from "@/lib/video/stage";
import { emptyTimeline } from "@/lib/video/timelineSchema";
import { openTimeline, resetTimelineStoreForTests, setTimelineIo, useComposition } from "@/lib/video/timelineStore";
import { PendingDrawing } from "@/components/videoApp/chat/PendingDrawing";
import { DrawBar } from "../marks/DrawBar";
import { MarksLayer } from "../marks/MarksCanvas";
import { useDrawing } from "../marks/useDrawing";
import { VideoSelectionChip } from "../VideoSelectionChip";

// jsdom has no PointerEvent: without it the events carry no coordinates.
if (typeof window.PointerEvent === "undefined") {
  class FakePointerEvent extends MouseEvent {
    pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
    }
  }
  (window as unknown as { PointerEvent: typeof FakePointerEvent }).PointerEvent = FakePointerEvent;
}

const words = getTranslations("en-US");
const tv = words.views;
const onBegin = vi.fn();

function Player() {
  const drawing = useDrawing(true);
  const comp = useComposition();
  if (!comp) return null;
  return (
    <>
      <button type="button" aria-label="pencil" aria-pressed={drawing.on} onClick={drawing.toggle} />
      <MarksLayer place={drawing.place} composition={comp} tool={drawing.on ? drawing.tool : null} color={drawing.color} onBegin={onBegin} />
      {drawing.on && <DrawBar drawing={drawing} comp={comp} zoom="fit" />}
    </>
  );
}

const button = (name: string) => screen.getByRole("button", { name });
const bar = () => screen.queryByRole("button", { name: words.videoPanel.adjustDone });
function stroke(from: [number, number], to: [number, number]) {
  const canvas = document.querySelector("canvas")!;
  canvas.setPointerCapture = () => {};
  fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: to[0], clientY: to[1] });
  return () => fireEvent.pointerUp(canvas, { pointerId: 1 });
}

beforeEach(async () => {
  setLanguage("en-US");
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 });
  setTimelineIo({ read: async () => JSON.stringify(tl), write: async () => undefined, watch: () => () => undefined });
  await openTimeline("/w", "trip");
  setStage({ left: 0, top: 0, width: 960, height: 540 });
  onBegin.mockClear();
});

afterEach(() => {
  cleanup();
  resetMarksForTests();
  resetTimelineStoreForTests();
  setTimelineIo();
  setStage(null);
  setCompare(null);
});

describe("drawing over the video", () => {
  it("opens with the arrow, has its shapes and colors in sight, and Done or Escape leave it", () => {
    render(<Player />);
    expect(bar()).toBeNull();
    fireEvent.click(button("pencil"));
    expect(button(tv.annotArrow).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getAllByRole("button", { name: new RegExp(`^${tv.annotColor} \\d$`) })).toHaveLength(4);
    // What a video has no use for isn't there.
    for (const name of [tv.annotShapes, tv.annotWidth, tv.annotClose, tv.annotRedo]) expect(screen.queryByRole("button", { name })).toBeNull();
    fireEvent.click(button(words.videoPanel.adjustDone));
    expect(bar()).toBeNull();
    fireEvent.click(button("pencil"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(bar()).toBeNull();
  });

  it("a stroke is kept with its tool and color, in pixels of the video, and stops the video as it begins", () => {
    render(<Player />);
    fireEvent.click(button("pencil"));
    fireEvent.click(button(tv.annotEllipse));
    fireEvent.click(button(`${tv.annotColor} 2`));
    const end = stroke([100, 100], [300, 200]);
    expect(onBegin).toHaveBeenCalledTimes(1);
    // Out of the way while it's drawn.
    expect(document.querySelector(".invisible")).not.toBeNull();
    act(() => void end());
    expect(getMarks()).toMatchObject([{ tool: "circle", color: "#1c7ed6", frame: 0, points: [{ x: 200, y: 200 }, { x: 600, y: 400 }] }]);
  });

  it("undo takes the marks off one by one, and the bin all of them", () => {
    render(<Player />);
    fireEvent.click(button("pencil"));
    for (let i = 0; i < 3; i++) act(() => void stroke([100, 100 + i * 50], [300, 100 + i * 50])());
    expect(getMarks()).toHaveLength(3);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(getMarks()).toHaveLength(2);
    fireEvent.click(button(tv.annotClear));
    expect(getMarks()).toHaveLength(0);
    expect((button(tv.annotUndo) as HTMLButtonElement).disabled).toBe(true);
  });

  it("the marks stay after Done, and nothing can be pressed through them by mistake", () => {
    render(<Player />);
    expect(document.querySelector("canvas")).toBeNull();
    fireEvent.click(button("pencil"));
    act(() => void stroke([100, 100], [300, 200])());
    fireEvent.click(button(words.videoPanel.adjustDone));
    expect(document.querySelector("canvas")!.style.pointerEvents).toBe("none");
  });

  it("takes the place of the before and after curtain", () => {
    render(<Player />);
    act(() => setCompare({ clipId: "c1", split: 0.5 }));
    fireEvent.click(button("pencil"));
    expect(getCompare()).toBeNull();
    expect(bar()).not.toBeNull();
    act(() => setCompare({ clipId: "c1", split: 0.5 }));
    expect(bar()).toBeNull();
  });
});

describe("what is drawn, as a chip", () => {
  const drawing = {
    width: 1920,
    height: 1080,
    marks: [1, 2].map((n) => ({ n, tool: "rect" as const, color: "#e03131", frame: 150, shape: { kind: "zone" as const, box: { x: 0, y: 0, width: 90, height: 90 }, round: false }, clips: [] })),
    pictures: [{ frame: 150, width: 10, height: 10, dataUrl: "data:image/jpeg;base64,AA", view: { x: 0, y: 0, width: 1920, height: 1080 }, marks: [1, 2] }],
  };
  const selection: VideoSelection = { slug: "trip", compositionId: "Main", fps: 30, clips: [], playhead: 150, inPoint: null, outPoint: null, drawing };

  it("says how many and when, with a thumbnail of the frame and its marks", () => {
    const { container } = render(<VideoSelectionChip selection={selection} />);
    expect(container.textContent).toBe(`${words.videoTimeline.selDrawings.replace("{n}", "2")} · 0:05`);
    expect(container.querySelector("svg image")!.getAttribute("href")).toBe("data:image/jpeg;base64,AA");
    expect(container.querySelectorAll("svg rect")).toHaveLength(2);
  });

  it("in the message box, it can be taken off with everything drawn", () => {
    act(() => void drawMark({ id: "a", tool: "arrow", color: "#e03131", frame: 0, points: [{ x: 0, y: 0 }, { x: 500, y: 500 }] }));
    render(<PendingDrawing />);
    fireEvent.mouseEnter(screen.getByText(words.videoTimeline.selOneDrawing).closest("div")!.parentElement!);
    fireEvent.click(button(words.chatInput.removeItem));
    expect(getMarks()).toHaveLength(0);
    expect(screen.queryByText(words.videoTimeline.selOneDrawing)).toBeNull();
  });
});
