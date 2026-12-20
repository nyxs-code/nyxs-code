// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getTranslations } from "@/lib/i18n";
import { ChatColumn } from "../ChatColumn";

const label = getTranslations("en-US").videoApp.resizeChat;
const handle = () => screen.getByRole("separator", { name: label });
const shown = () => Number(handle().getAttribute("aria-valuenow"));
const saved = () => localStorage.getItem("nyxs.videoChatWidth");

/** A drag of the handle by `dx`, frame by frame as the browser paints. */
async function drag(dx: number) {
  fireEvent.mouseDown(handle(), { button: 0, clientX: 500 });
  fireEvent.mouseMove(document, { clientX: 500 + dx / 2 });
  fireEvent.mouseMove(document, { clientX: 500 + dx });
  await act(() => new Promise((r) => requestAnimationFrame(() => r(undefined))));
  fireEvent.mouseUp(document);
}

const setWindow = (w: number) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: w });
  act(() => void window.dispatchEvent(new Event("resize")));
};

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1408 });
});
afterEach(cleanup);

describe("the chat column's width", () => {
  it("starts at 400 px and follows a drag, kept for the next time", async () => {
    render(<ChatColumn>chat</ChatColumn>);
    expect(shown()).toBe(400);
    await drag(120);
    expect(shown()).toBe(520);
    expect(saved()).toBe("520");
    cleanup();
    render(<ChatColumn>chat</ChatColumn>);
    expect(shown()).toBe(520);
  });

  it("stays readable and leaves the editor its minimum", async () => {
    render(<ChatColumn>chat</ChatColumn>);
    await drag(-300);
    expect(shown()).toBe(320);
    await drag(5000);
    expect(shown()).toBe(1408 - 600);
    expect(handle().getAttribute("aria-valuemax")).toBe("808");
  });

  it("moves with the arrow keys and goes back to its default on a double click", () => {
    render(<ChatColumn>chat</ChatColumn>);
    fireEvent.keyDown(handle(), { key: "ArrowRight" });
    expect(shown()).toBe(416);
    fireEvent.keyDown(handle(), { key: "ArrowLeft", shiftKey: true });
    expect(shown()).toBe(352);
    fireEvent.doubleClick(handle());
    expect(shown()).toBe(400);
    expect(saved()).toBe("400");
  });

  it("shrinks in a narrow window without forgetting the width chosen", () => {
    localStorage.setItem("nyxs.videoChatWidth", "700");
    render(<ChatColumn>chat</ChatColumn>);
    expect(shown()).toBe(700);
    setWindow(1000);
    expect(shown()).toBe(400);
    setWindow(1600);
    expect(shown()).toBe(700);
  });

  it("covers the editor while dragging, so the player doesn't take the mouse", () => {
    render(<ChatColumn>chat</ChatColumn>);
    fireEvent.mouseDown(handle(), { button: 0, clientX: 500 });
    expect(document.querySelector("[data-drag-shield]")).toBeNull();
    fireEvent.mouseMove(document, { clientX: 520 });
    expect(document.querySelector("[data-drag-shield]")).not.toBeNull();
    fireEvent.mouseUp(document);
    expect(document.querySelector("[data-drag-shield]")).toBeNull();
  });
});
