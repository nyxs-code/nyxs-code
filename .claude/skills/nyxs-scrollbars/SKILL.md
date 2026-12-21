---
name: nyxs-scrollbars
description: How scrollbars look in every window of Nyxs (Nyxs Code, Nyxs Video, Design, the quick window) and why one sometimes comes out as the system's, wide and with arrows. Use whenever adding or changing anything that scrolls (`overflow-auto`, a list, a menu, a panel, a timeline, a dialog), a dropdown, a textarea, a `scrollbar-*` property or a `::-webkit-scrollbar` rule, and when the user says a scrollbar looks foreign.
---

# One scrollbar for the whole app

Thin (6 px), round, with no track and no arrows, in the theme's `--bg-300`, and `--text-400` under the
pointer. It is defined once, in `src/index.css` (`@layer base`, `::-webkit-scrollbar`), for **everything
that scrolls, in every window that loads that file**. The user asked for it on 2026-12-20, after the
system's bar showed in the video editor's lists and timeline.

## To make something scroll

Write `overflow-y-auto` (or `-x-auto`, `-auto`) and nothing else. No class, no component, no CSS.
`custom-scrollbar`, on many elements, is from when the look had to be asked for: it does nothing now.
Don't add it to new ones; take it off when you are editing that line anyway.

## What brings the system's bar back

| Cause | Instead |
|---|---|
| `scrollbar-width: thin` (`[scrollbar-width:thin]`) or `scrollbar-color`: Chromium then ignores `::-webkit-scrollbar` and draws the system's, with arrows | remove it |
| A native `<select>`: its list is drawn by the system, bar and colors too | `SettingSelect` (skill `nyxs-setting-select`) |
| A page that doesn't load `index.css` (a new entry, a harness, an iframe's document) | import `@/index.css`; in a document of another origin, copy the rules |

`src/components/ui/__tests__/ownControls.test.ts` fails on the first two.

## Allowed differences

- **None at all**, in a strip that scrolls sideways with its own buttons or a fade (quick actions, news,
  tabs): `[scrollbar-width:none] [&::-webkit-scrollbar]:hidden`.
- **The terminal** (xterm) and the code editor draw their own; the terminal's is rounded in `index.css`.
- **Web pages** in the browser panel and the user's documents keep theirs: never style them.

Another width or color for one place isn't one: if the look has to change, change it in `index.css`, for
everybody.

## Checking

In the app, with more content than fits: no arrows at the ends, the same width as the chat's, and it
darkens under the pointer. Look at vertical and horizontal, and in a theme with a picture. On macOS the
system may hide idle bars; that is its setting.
