/** The agent's guide to the editor, 90 KB: it loads when it is read (the `guide` tool), not with the app. */
export function loadVideoGuide(): Promise<string> {
  return import("./skill/video.md?raw").then((m) => m.default.trim());
}
