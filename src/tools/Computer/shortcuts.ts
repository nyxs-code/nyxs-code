import { desktopOs, type DesktopOs } from "@/lib/desktopOs";

/** What a key combination of the Computer tool does to the computer rather than to an app:
 *  `microphone` starts listening to the user, `system` locks the session, records or shares the
 *  screen, or opens the box that runs commands. */
export type SystemShortcut = "microphone" | "system";

const ALIASES: Record<string, string> = {
  control: "ctrl", ctl: "ctrl", control_l: "ctrl", ctrl_l: "ctrl", control_r: "ctrl", ctrl_r: "ctrl",
  shift_l: "shift", shift_r: "shift",
  option: "alt", opt: "alt", alt_l: "alt", alt_r: "alt", altgr: "alt", option_r: "alt",
  win: "os", windows: "os", super: "os", super_l: "os", super_r: "os", meta: "os", meta_l: "os", meta_r: "os",
  cmd: "os", command: "os", cmd_r: "os", command_r: "os",
  esc: "escape", del: "delete",
};

/** "Win+Shift+S" and "super_l+shift_r+s" to the same text: its keys, sorted. */
const canonical = (combo: string) =>
  [...new Set(combo.toLowerCase().split("+").map((k) => k.trim()).filter(Boolean).map((k) => ALIASES[k] ?? k))].sort().join("+");

const setOf = (...combos: string[]) => new Set(combos.map(canonical));

const SHORTCUTS: Record<DesktopOs, Record<SystemShortcut, Set<string>>> = {
  windows: {
    // Voice typing, speech recognition and voice access.
    microphone: setOf("win+h", "win+alt+h", "win+ctrl+s", "win+ctrl+l"),
    system: setOf(
      // Lock, Run, the power user menu, cast, second screen, Quick Assist.
      "win+l", "win+r", "win+x", "win+k", "win+p", "win+ctrl+q",
      // Pictures and recordings of the screen, the Game Bar.
      "win+shift+s", "win+shift+r", "win+printscreen", "win+g", "win+alt+r", "win+alt+g", "win+alt+printscreen",
    ),
  },
  macos: {
    microphone: setOf(),
    // Lock, log out, force quit; pictures and recordings of the screen.
    system: setOf("cmd+ctrl+q", "cmd+shift+q", "cmd+shift+alt+q", "cmd+alt+escape", "cmd+shift+3", "cmd+shift+4", "cmd+shift+5"),
  },
  linux: { microphone: setOf(), system: setOf() },
};

/** What the keys of a `key` or `hold_key` call ("ctrl+a win+r") set off on the computer itself, or
 *  null. The microphone counts over the rest. */
export function systemShortcut(keys: string, os: DesktopOs = desktopOs()): SystemShortcut | null {
  const combos = keys.trim().split(/\s+/).map(canonical);
  const { microphone, system } = SHORTCUTS[os];
  if (combos.some((c) => microphone.has(c))) return "microphone";
  return combos.some((c) => system.has(c)) ? "system" : null;
}
