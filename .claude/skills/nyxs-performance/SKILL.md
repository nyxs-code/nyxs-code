---
name: nyxs-performance
description: What has already been made faster in Nyxs or moved to Rust, what was tried and didn't help, and what is still untouched. Read it BEFORE looking for performance work, moving something from TypeScript to Rust, or cutting IPC calls or processes, so the same areas aren't gone over again; add to it when a change lands.
---

# Nyxs performance: what is done and what isn't

The user works on this from two computers and several sessions, and passes kept returning to the
same files. This list is in the repo so all of them see it. **Start from "Not touched yet"**. Go
back to a "Done" area only with a new measurement that says it is slow again.

## Rules

- **Measure first, with the real data, and again after.** A change without both numbers doesn't go in.
- **Moving code to Rust is not the goal.** It helps when the page is blocked, when many IPC calls or
  processes become one, or when big texts cross to the page only to be compared or counted. While a
  reply is written, Nyxs' own JavaScript is under 3 % of a core (2026-12-14): the rest is drawing.
- Count processes: one `git` run costs about 30-40 ms on Windows, whatever it does.
- When a change lands, update this file in the same commit.

## Done

| Area | What it does now | Where |
|---|---|---|
| Turn start | Everything a request waits for starts at once; the rewind point and hooks don't hold it | `turnRequest.ts`, `assistantTurn.ts` |
| Prompt cache and context | Breakpoints, sub-agents, pruning, skills listing capped | `modelClient.ts`, `turnContext.ts` |
| Sessions | Meta saved without its history, listing sends only its fields, transcripts save their tail | `agent/sessions.rs`, `sessionStorage.ts` |
| Chats | Loaded and saved as raw bytes, not a JSON argument. Only the end that changed is sent (`x-keep`): a 31 MB chat went over whole every 15 s of a reply, and with the PC short of memory that held the window up to two minutes | `chatStore.ts`, `save_chat_end` in `agent/account.rs` |
| Saves during a reply | The session every 5 s (it was every second, writing the whole transcript to disk), the chat's own copy every 60 s while the session is being saved; what the user sends, at once | `useSessionAutosave.ts`, `useChatStore.ts` |
| A message's saved JSON | Held weakly a minute after its last use: it doubled the memory of each loaded chat | `messageLine.ts` |
| Opening a chat | As many messages as 25,000 characters (4 at least), more if they leave nothing to scroll: 13,000 elements to 4,000 with long replies. What it took to fill the screen is never let go again (`fillFloorRef`): v0.9.26 let it go every 2 s and drew it back, and the chat blinked (`e2e/tests/chatStaysPut.spec.ts`) | `messagesToDraw` in `useChatScroll.ts` |
| Start with a chat open | No empty screen drawn (and its WebGL) for the moment before the chat; the minimap measures in the next frame; `Intl` formatters made once. CPU at 1/14: 16.2 to 13.3 s of blocking | `App.tsx`, `message-scroller.tsx`, `intl.ts` |
| The native main thread | Above WebView2's queue for the CPU: with a full core it waited over 1.5 s for its turn, now under 6 ms (dashboard #85) | `main_priority.rs` |
| Commands on the main thread | The log, path permissions, the MCP bridge and preview sites left it | `logs_export.rs`, `agent/scope.rs`, `agent/mcp_bridge.rs` |
| A page that can't keep up | The animations and a reply's text come half or a quarter as often, looking the same | `pace.ts` |
| Startup and bundle | Agent, video tools, languages, motion and changelog load apart; secrets in one read | `main.tsx`, `startupImports.test.ts` |
| The window's first paint | The app's stylesheet comes after the splash, not in the head, where it held the paper back 1.5 s when slow | `splashFirstPlugin` (`vite.config.ts`), `splashFirst.test.ts` |
| Dialogs and views | Open with a click without React's 300 ms wait | `lazyRetry.ts` |
| Git bar, branches, archive, push | Fewer git runs; `.git` read directly where its files tell | `git_refs.rs`, `gitState.ts` |
| Diffs | Bounded line diff; edit cards and rewind counts compared in Rust | `lineDiff.ts`, `agent/line_diff.rs` |
| Rewind points | One call per message for every edited file | `agent_fh_snapshot` |
| Snapshots around commands | Nothing changed: one git run instead of three (110 -> 40 ms each, two per command) | `agent/shadow_git.rs` |
| Rewind preview | One git run per 100 files, compared in Rust (200 files: 5,431 -> 344 ms) | `agent_shadow_compare` |
| Projects at start | Two calls, instead of one plus four per project | `nyxs_project_hubs_contents` |
| Reading and editing a file | The file's time comes with the read or the write, not in a call of its own (and nobody's change fits in between) | `agent/files.rs` (`Written`, `known_mtime`) |
| Checks and formatters after an edit | `node` runs the project's own ESLint, tsc, Prettier or Biome; `npx` took 0.4-0.6 s to find the same file. Rust answers only when npx would run that very copy (one version, no `workspaces` above it, no `.npmrc` that changes how it runs), and what fails is run again through npx. Edits of one step share one `tsc` (2026-12-23) | `local_tool.rs`, `projectTool.ts`, `checkTogether` in `diagnostics.ts` |
| The new session's background | Gives its WebGL context back when it leaves the page: after 5 to 15 visits the GPU process held 80-130 MB more, now 25-80 | `backgrounds-glyph.tsx` |
| Images of the chats | The ones nobody shows are kept up to 64 MB; every one seen stayed until Nyxs closed | `useImageSource.ts` |
| Cloud: an open session | Its pictures are asked for once (over 60 MB of them it downloaded them in a loop), its copy saved every 60 s while it works, the list every 15 s, and a row or its summary is made again only when it changes | `cloudSessions.ts`, `useCloudApp.ts` |
| Cloud: the computer's side | The tools that are done of a reply being written are cleaned of secrets once: 80 with 30 KB each took 26 ms of every 50, now 0.2. All of it is cleaned again when the reply ends or the secrets change | `sessionEvents.ts` |
| Mods | App listens to the look and the commands, not to every notice; a mod at work in another session doesn't draw this one; a mod or a shader that fails lets go of its thread or the graphics card | `useMods.ts`, `mods/host.ts`, `ShaderLayer.tsx` |
| The room | A step of any session doesn't look for the mentions of all its messages again | `RoomText.tsx`, `RoomView.tsx` |
| Paths named in a reply | All of a reply's asked for in one call | `filePaths.ts`, `agent_path_kinds` |
| Where a branch's PR is | One git run for the settings, not six or seven (189 -> 31 ms of process time) | `prLookup` in `prArchive.ts` |
| Each folder's `origin` | Read from `.git/config` in one call; git only for an address it doesn't recognise | `gitRemotes.ts`, `git_remote_urls` |
| Several small texts | `nyxs_read_texts` takes a list: use it rather than a loop of `nyxs_read_text` | `skills.rs` |
| Plugins, agents, rules, instructions, usage | One call each | `plugin_files.rs`, `project_files.rs` |
| Web pages, search results, captions | Read in Rust in linear time | `page_text.rs`, `search_results.rs` |
| CLIs' output | Lines reach the page parsed once, in batches | `claude_code/sink.rs`, `agent_cli.rs` |
| Semantic index | Embedded in Rust, vectors in 8 bits | `rag.rs` |
| File panel search, file watching | Index in Rust; the page gets few paths | `file_index.rs`, `fswatch.rs` |
| Window out of use | Polling, themes, mascot and hidden webviews rest | `windowInFront.ts`, `webview_idle.rs` |
| Opening a browser page, music, a voice call | WebView2 loads the cookie profile off the main thread first. The thread is held about half as long (127 -> 86 ms; with the CPU capped at 1.5 %, 2.6 -> 1.4 s) | `preview_webview/warm.rs` |
| The quick window made ahead | Only where its shortcut has been used, and once the CPU is under 50 %. It was made at every start, and held the main thread 1 to 16 s on slow PCs (dashboard #206) | `quick_window.rs` |
| Themes, terminal, highlighting | Canvas and shadow root, WebGL, cached highlights | `src/themes/`, `TerminalView` |
| Video | Timeline read only when it changed, render progress throttled | `render.rs`, `useNewMedia.ts` |
| Generated sound effects | In Rust; envelopes and oscillators by recurrence instead of an exponential and a sine a sample, the room and the loudness in one pass without big copies. 100 steps with the room, optimized build, busy PC: 200-320 ms to 70-135 ms (2026-12-21; the room 46 to 13 ms, the loudness 48 to 28). `a_hundred_steps_are_made_in_under_two_hundred_ms` keeps the limit (2 s in debug) | `video/foley.rs` |

- **The video editor with heavy footage** (2026-12-19): light copies for the player, ffmpeg without Remotion's CLI (1.6 s
  to 0.07 each call), dropped files in pieces, posters without Chrome. Numbers in `nyxs-video-editor`, "Light footage".
- **One turn for the editor's work in the background** (2026-12-20, `video/turns.rs`): with a background, a voice and the
  footage search at once on 4 threads, from 3 networks working at once to 1, 1,580 MB at most to 1,137, and 721 on average
  to 563. All of it takes longer (227 s to 298), what was asked for first is there sooner (the voice: 38 s to 26). The
  player hardly changed, even with 2 threads (four runs each way, 0 to 3 frames lost): those jobs already run below normal
  priority, so the gain is memory and processor.
- **The chat stopping to scroll after hours** (2026-12-20, `frameClock.ts`, `LiveStatus.tsx`, `NyxsMascot.tsx`). The
  renderer's "Compositor" thread sat at 99 % of a core, walking a list of 224,000 of Chromium's frame-measuring sequences
  (`cc::FrameSequenceTrackerCollection::DestroyTrackers`, every frame at 240 Hz); a reload empties it. Each frame asked
  for after a pause opens one (rAF, canvas, inline-style kinds), and once the page has been hidden and shown again
  (`SetIsVisible`, minimizing or the tray) some never close. The clock asked for a frame on every beat: 59 opened a
  second with a turn running, 6.4 at rest. It now beats on a timer alone, and the turn's time and Bandi change on its
  beat: 8.4 and 0.4. Rule: nothing that runs on and on calls `requestAnimationFrame` or a timer of its own; it goes
  through `onFrame`, and changes the page inside its callback (direct DOM, or `flushSync`). How it was measured
  (stack samples with the public symbols, the list read from memory, a hook that counts the sequences):
  the maintainer's notes outside the repo. What is left: `docs/mejoras-pendientes.md`.

## Tried: don't try again as it was

- **`git ls-files --modified` to see whether anything changed** (2026-12-18): as slow as the whole
  snapshot (117 of 125 ms), since it looks at the files one by one. `git status` does it in parallel.
- **`git add` of only what `status` listed**, for the snapshot after a command that changed files (2026-12-23): the same tree, but
  43 to 25 ms with 3,800 files and 57 to 32 with 40,000. Too little for the code a revert depends on.
- **Joining the start-up's calls in one** (2026-12-23): a call takes about 1 ms and most go at once. The app with clean data is ready to
  type in 0.55-0.75 s; the user's took 2.4 s once and about 1 s on a reload. The `[startup] before drawing` line of the log now says what
  was waited for: read it before touching anything.
- **Comparing shared artifacts in Rust:** 0.24 ms in the page with 200 artboards.
- **`git status` over the files left out as too large:** git would read them whole each time, as
  the index only has a placeholder. They are excluded by path.
- **Truncate and append to save a transcript's tail:** a power cut in between loses messages.
- **Shrinking photos in Rust to make it faster:** it takes longer than the canvas (1.04 s against
  0.86 s for 12 MP). It stays in Rust only because it doesn't block the window.
- **A minimum working set for `app.exe`** (`SetProcessWorkingSetSizeEx`, 2026-12-23): Windows trims it all the same.
- **`msWebView2CodeCache`:** no measurable change at startup.
- **Giving a new window the main one's WebView2 environment** (`with_environment`, 2026-12-22): no change,
  69 against 70 ms, nor with the CPU capped. The wait is for the page's process.
- **An opacity-only fade for streaming words**, or a still picture of a site while the panel is
  dragged: the user turned them down (`NYXS.md`).
- **`lto = "fat"` or `strip`:** `strip` leaves freeze reports without function names.

- **The read-first check before an edit** (`guardStaleEdit`) keeps its own call: leaving it to the
  write would back the file up first, and a rewind would then count it as edited by the agent.
- **`src/lib/review/`** looks slow (it keeps and rewrites whole files) but nothing calls it: the
  review by hunks has no UI yet.

## Not touched yet

Found by reading the code on 2026-12-18. Not measured unless a number is given.

- **Opening a browser page still holds the main thread** while wry waits for WebView2's controller and
  for each start-up script. Giving the page the controller already made off the thread
  (`SetParentWindow`) leaves 39 ms, or 0.7 s with the CPU capped (2026-12-19), but wry has no way in
  for it: it needs a patched copy.
- **The window's memory isn't a leak** (2026-12-23, six long replies, sessions, scrolling and four terminals in the native app): the
  pages go from 166 to 739 MB and the GPU process to 354; at rest and with the rubbish collected, 271 and 205. The browser collects
  late. Minimized or in the tray it's asked for little memory already (`webview_idle.rs`). In the user's window the GPU process went
  from 1,077 to 884 MB on its own. Don't measure with `timeout` in Git Bash: ending the test kills WebView2 and looks like a crash.
- **Hooks run one after another** (`hooks.ts`, `runHooks`), each a process of 9 to 28 ms. At once would save tens of ms, but a user
  may rely on the order (format, then lint): ask before changing it.
- **The first save of a chat just opened** still sends it whole (30 ms for 8 MB, more on a slow PC).
- **`validatePlugin` and `modsIn` (`mods/io.ts`) read file by file:** `nyxs_read_texts` fits. They
  run when a plugin is installed or mods are in development, so little is gained.
- **The message list isn't virtualized** while reading far up.
- **A theme's particles** still cost the compositor (126-148 % of a core in the GPU process).
- **Areas no pass has looked at:** the Design editor, the plugin catalogue, connectors and MCP calls, `acpProcesses.ts`, music.
  `room.rs`, `keySync.ts` and `crossings.ts` were read and are fine.

## How to measure

- **Rust:** a temporary `#[ignore]` test that times the old and the new way in turns, on a real
  project and with `NYXS_PROJECTS_ROOT` in the temp folder. Take it out before committing.
- **Freezes users meet:** `[ui-block]` lines in `Nyxs.log` (`%LOCALAPPDATA%\com.nyxs.desktop\logs`).
- **A position in a report** (`main-Bqri9w4W.js:2234669`): `git archive v<version>` into a folder in temp, a
  junction to `node_modules`, `vite build --sourcemap`, and look the offset up with
  `@jridgewell/trace-mapping`. The hash differs (the release has its OAuth keys) but the position is within
  some 30 characters. Take the junction out before deleting the folder.
- **`the page ran N% of it`** in a report: under 25 it was waiting (for memory from the disk, or a core), and
  the code named is only where it was. Those are grouped as `page-waiting`.
- **`startup:first-paint`** in a report: the frame before the page had painted anything, not a freeze in use. Its line says
  when the page, the JS and the CSS had loaded and how long after signing in to the PC Nyxs opened.
- **A slow PC:** CDP's `Emulation.setCPUThrottlingRate` at 14 on the e2e build gives the freezes of a two-core
  one. Don't wait with Playwright's locators while measuring: they take more than the app.
- **Startup:** the `[startup] … ready to type N ms` line of the same log.
- One heavy build or test at a time: the user is working on the same PC.
