// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/components/UpdateAlert", () => ({ UpdateAlert: () => null }));
vi.mock("@/lib/ipc", () => ({ invoke: vi.fn(async () => null) }));

import { getTranslations } from "@/lib/i18n";
import { SIDEBAR_MAX } from "@/lib/sidebarWidth";
import { editorCommand } from "@/lib/video/commands";
import { VIDEO_SIDEBAR_DEFAULT } from "@/lib/video/videoSidebarWidth";
import { VideoSidebar } from "../VideoSidebar";

const label = getTranslations("en-US").sidebar.resizeSidebar;
const draw = () =>
  render(<VideoSidebar page="home" onPage={vi.fn()} onNew={vi.fn()} projects={[]} onOpen={vi.fn()} workspace={null} onFolder={vi.fn()} onPickFolder={vi.fn()} version={null} onWhatsNew={vi.fn()} />);
const edge = () => screen.getByRole("separator", { name: label });
const width = () => document.body.style.getPropertyValue("--sidebar-width");
function drag(by: number) {
  fireEvent.mouseDown(edge(), { clientX: 100 });
  fireEvent.mouseMove(document, { clientX: 100 + by });
  fireEvent.mouseUp(document);
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

it("is resized by its edge, keeps the width and goes back with a double click", () => {
  // Nyxs Code's own width, copied on the first start, isn't this one's.
  localStorage.setItem("nyxs.sidebarWidth", "400");
  const first = draw();
  expect(width()).toBe(`${VIDEO_SIDEBAR_DEFAULT}px`);
  drag(60);
  expect(width()).toBe(`${VIDEO_SIDEBAR_DEFAULT + 60}px`);
  first.unmount();
  expect(width()).toBe("");

  draw();
  expect(width()).toBe(`${VIDEO_SIDEBAR_DEFAULT + 60}px`);
  drag(900);
  expect(width()).toBe(`${SIDEBAR_MAX}px`);
  // A press alone isn't a drag: nothing gets between the two clicks and the edge.
  fireEvent.mouseDown(edge(), { clientX: 480 });
  expect(document.querySelector("[data-drag-shield]")).toBeNull();
  fireEvent.mouseUp(document);
  fireEvent.doubleClick(edge());
  expect(width()).toBe(`${VIDEO_SIDEBAR_DEFAULT}px`);
  expect(localStorage.getItem("nyxs.sidebarWidth")).toBe("400");
});

it("is resized by the agent too", async () => {
  draw();
  await act(async () => void (await editorCommand("app.sidebar")!.run!({ input: { width: 320 } } as never)));
  expect(width()).toBe("320px");
});
