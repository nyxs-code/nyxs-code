/** How the editor's areas share its space, from a panel beside the chat on a small laptop to a
 *  whole ultrawide screen. Pure, so the window can shrink without losing what the user chose: the
 *  saved sizes stay as they are and only what is shown gets fitted. */

/** The timeline's toolbar (42) + ruler (28) + one video track (82) + a scrollbar. */
export const TIMELINE_MIN = 164;
const TOP_BAR = 48;
/** The canvas never gets smaller than this by moving a splitter. */
const CANVAS_MIN = 120;
const PLAYER_MIN_WIDTH = 240;
const BIN_RANGE: [number, number] = [160, 480];
const INSPECTOR_RANGE: [number, number] = [220, 480];

/** The space between the editor's cards; the splitters live in it. */
export const GAP = 8;
/** The tools' column: names under the icons, or only icons in a narrow editor. */
export const RAIL_WIDTH = 76;
export const RAIL_NARROW = 44;
export const NARROW_RAIL = 1000;

/** Below these widths of the editor a side column has no room beside the player: it opens over it
 *  instead (without changing the saved layout). */
export const NARROW_BIN = 820;
export const NARROW_INSPECTOR = 600;

/** Below this height the transport and the tools' column take less. */
const SHORT = 640;

export type VideoSplit = "bin" | "inspector" | "timeline";

export interface EditorBox {
  width: number;
  height: number;
}

export interface SplitSizes {
  bin: number;
  inspector: number;
  timeline: number;
}

export interface SideColumns {
  showBin: boolean;
  showInspector: boolean;
}

/** The columns that sit beside the player. */
export function sideColumns(binOpen: boolean, inspectorOpen: boolean, box: EditorBox): SideColumns {
  return { showBin: binOpen && box.width >= NARROW_BIN, showInspector: inspectorOpen && box.width >= NARROW_INSPECTOR };
}

export const railWidth = (box: EditorBox) => (box.width < NARROW_RAIL ? RAIL_NARROW : RAIL_WIDTH);

/** The floating transport with the air over and under it. */
export const transportHeight = (box: EditorBox) => (box.height < SHORT ? 48 : 64);

/** How tall each tool of the column can be: with its name (54 or 44), or only its icon. */
export function railRow(box: EditorBox, timeline: number, tools: number): 54 | 44 | 32 {
  if (box.width < NARROW_RAIL) return 32;
  const room = (box.height - TOP_BAR - timeline - GAP * 2 - 12) / tools - 2;
  return room >= 54 ? 54 : room >= 44 ? 44 : 32;
}

/** What the cards' gaps and the tools' column take from the row's width. */
const chrome = (box: EditorBox, sides: SideColumns) => GAP * 3 + railWidth(box) + (sides.showBin ? GAP : 0) + (sides.showInspector ? GAP : 0);

const within = (v: number, [min, max]: [number, number]) => Math.round(Math.min(max, Math.max(min, v)));

/** The sizes of an area nobody has dragged: a share of this editor, so they suit its screen. */
export function autoSizes(box: EditorBox): SplitSizes {
  return {
    bin: within(box.width * 0.207, [180, 340]),
    inspector: within(box.width * 0.216, [264, 340]),
    timeline: within(box.height * 0.333, [TIMELINE_MIN, 440]),
  };
}

/** The range of one splitter now; a side column also leaves room for the other and the player. */
export function splitRange(kind: VideoSplit, box: EditorBox, sizes: SplitSizes, sides: SideColumns): [number, number] {
  if (kind === "timeline") return [TIMELINE_MIN, Math.max(TIMELINE_MIN, box.height - TOP_BAR - transportHeight(box) - CANVAS_MIN - GAP * 2)];
  const [min, max] = kind === "bin" ? BIN_RANGE : INSPECTOR_RANGE;
  const other = kind === "bin" ? (sides.showInspector ? sizes.inspector : 0) : sides.showBin ? sizes.bin : 0;
  return [min, Math.max(min, Math.min(max, box.width - chrome(box, sides) - other - PLAYER_MIN_WIDTH))];
}

/** What to show in this box for the sizes the user chose; the ones they didn't follow the box. */
export function fitSizes(chosen: Partial<SplitSizes>, box: EditorBox, sides: SideColumns): SplitSizes {
  const auto = autoSizes(box);
  const saved: SplitSizes = { bin: chosen.bin ?? auto.bin, inspector: chosen.inspector ?? auto.inspector, timeline: chosen.timeline ?? auto.timeline };
  const timeline = within(saved.timeline, splitRange("timeline", box, saved, sides));
  // The bin gives way first when the window is too narrow for both.
  const inspector = within(saved.inspector, splitRange("inspector", box, { ...saved, bin: BIN_RANGE[0] }, sides));
  const bin = within(saved.bin, splitRange("bin", box, { ...saved, inspector }, sides));
  return { bin, inspector, timeline };
}

/** The size a key on a focused splitter asks for: the arrow towards growing adds, Shift is
 *  bigger steps, Home and End go to the ends of the range. Null for any other key. */
export function keyedSize(kind: VideoSplit, key: string, shift: boolean, now: number, [min, max]: [number, number]): number | null {
  const grow = kind === "timeline" ? "ArrowUp" : kind === "bin" ? "ArrowRight" : "ArrowLeft";
  const shrink = kind === "timeline" ? "ArrowDown" : kind === "bin" ? "ArrowLeft" : "ArrowRight";
  const step = shift ? 50 : 10;
  if (key === grow) return within(now + step, [min, max]);
  if (key === shrink) return within(now - step, [min, max]);
  if (key === "Home") return min;
  if (key === "End") return max;
  return null;
}

export { within as clampToRange };
