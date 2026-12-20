// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { getTranslations } from "@/lib/i18n";
import { resetTimelineStoreForTests, setPlayhead } from "@/lib/video/timelineStore";
import type { Clip, ClipFocus, Composition } from "@/lib/video/timelineSchema";
import { FocusRows } from "../inspector/FocusRows";

const t = getTranslations("en-US").videoPanel;
const focus: ClipFocus = { x: { keyframes: [0, 49].map((frame) => ({ frame, value: 0.3 })).concat([50, 99].map((frame) => ({ frame, value: 0.6 }))) }, y: 0.5 };
const clip = { id: "a", type: "video", assetId: "f", from: 0, durationInFrames: 100, trimStart: 0, fit: "cover", focus } as Clip;

afterEach(() => {
  cleanup();
  resetTimelineStoreForTests();
});

it("a typed number goes to the whole shot under the playhead, and the keyframe button to its frame", () => {
  const edit = vi.fn();
  render(<FocusRows ed={{ clip, comp: {} as Composition, edit }} focus={focus} t={t} />);
  act(() => setPlayhead(20));
  const field = screen.getAllByRole("textbox").find((e) => e.getAttribute("aria-label")?.startsWith(t.focusX)) ?? screen.getAllByRole("textbox")[0];
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: "10" } });
  fireEvent.keyDown(field, { key: "Enter" });
  fireEvent.blur(field);
  expect(edit.mock.calls[0][0].focus.x.keyframes.map((k: { value: number }) => k.value)).toEqual([0.1, 0.1, 0.6, 0.6]);
  edit.mockClear();
  fireEvent.click(screen.getAllByRole("button", { name: t.addKeyframe })[0]);
  expect(edit.mock.calls[0][0].focus.x.keyframes.map((k: { frame: number }) => k.frame)).toEqual([0, 20, 49, 50, 99]);
});
