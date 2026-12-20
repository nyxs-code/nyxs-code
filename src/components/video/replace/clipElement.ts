const clipElement = (clipId: string): HTMLElement | null => [...document.querySelectorAll<HTMLElement>("[data-clip-id]")].find((el) => el.dataset.clipId === clipId) ?? null;

/** The box of a clip on the timeline, while it's drawn: what opens or points at it goes beside it. */
export const clipBox = (clipId: string): DOMRect | null => clipElement(clipId)?.getBoundingClientRect() ?? null;

/** Gives the keyboard to the timeline the clip is on. A button that goes away when it's pressed
 *  leaves the focus nowhere, and then Ctrl+Z and the rest of the editor's keys do nothing. */
export function focusTimeline(clipId: string): void {
  const el = clipElement(clipId)?.closest<HTMLElement>('[tabindex="0"]') ?? document.querySelector<HTMLElement>("[data-video-keys]");
  el?.focus({ preventScroll: true });
}
