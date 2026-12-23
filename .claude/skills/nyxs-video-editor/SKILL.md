---
name: nyxs-video-editor
description: How Nyxs Video's editor is built (timeline, inspector, library tabs, player page, Remotion engine, command registry, agent tools) and the traps met building it. Use whenever changing src/components/video/, src/lib/video/, src/lib/videoTools.ts, src-tauri/src/video/ or src-tauri/resources/video-template/nyxs/, adding an editor feature, a library card or a player behaviour, or testing the editor live.
---

# The video editor

The shorts side (3D kit, voice, sfx, publishing, channel memory) has its own skill, `nyxs-shorts`.
The agent's guide to the editor is `src/lib/video/skill/video.md` (`guide` tool): when a feature,
tool or default changes, change the guide in the same commit.

## Where things are

- **An app of its own** (since December 2026): Nyxs Video shares with Nyxs Code the installer, the program and this code, and nothing
  while they run. `app.exe --video` is a second process with its own identifier (`….video`: its data folder, WebView2 profile and
  secret store), account, settings, theme, folder, sessions and agent, in `~/.nyxs-video`. It works with Nyxs Code never opened. Which one
  a piece of code is in: `isVideoApp()` (`src/lib/appKind.ts`), `app_kind::is_video()` (Rust). Its page is `video.html` → `src/videoApp.tsx`
  → `videoApp/VideoRoot.tsx`, and its window is called `main` in its own process, like Nyxs Code's.
- **What stays in `~/.nyxs`** though only the editor uses it (`app_kind::video_store()`): the engine, the models, the libraries, the
  templates and what is derived from each project. It weighs gigabytes and holds each video's history: it isn't moved.
- **Between the two apps** there are three messages (`src-tauri/src/other_app.rs`, `src/lib/otherApp.ts`): open this, are you working?, and close for
  an update. Nyxs Code opens it from the clapperboard in its title bar and from "Edit in Video" in Files (`editInNyxsVideo`), which
  hands over the folder and the file (`useVideoAppOpen.ts`). Never share state, a window event or a file both write.
- **The Windows installer asks which app to install** (`src-tauri/windows/installer-hooks.nsh`; its texts in `installer-texts.nsh`, ten
  languages). Both are the same program, so one left out only lacks its shortcuts. The choice is `NyxsApps` in the install's registry key;
  updates keep it and never ask. `openOtherApp` offers to add the missing one (`OtherAppOffer`, `src-tauri/src/chosen_apps.rs`).
  To try the installer, build one with another `productName`, `identifier`, deep-link scheme and `NYXS_VIDEO_NAME`
  (`tauri bundle --debug --bundles nsis --no-sign --config …`): with the real names it replaces the Nyxs in use.
- **On macOS and Linux the app asks** (`AppsGate`, before the sign-in), only where neither app ever ran (`identifier::has_run`). The answer
  is `~/.nyxs/chosen-apps` ("ask" until there is one). With only Nyxs Video, the program started with no arguments opens it
  (`opens_as`); a Linux package's other entry is hidden from the menu by a copy in the user's own `applications` folder.
- **Its chat runs here**, with this app's agent (`videoApp/chat/`). What each app's agents have is decided in one place,
  `src/lib/agentFeatures.ts`: here the video tools, files, commands, WebSearch and WebFetch; no browser (in sight or not), Git, sessions,
  room, desktop control, music, artifacts or connectors. Nyxs Code's agent has no video tools. A tool here must never need a browser.
- **The chats it made before the split** stay on disk beside Nyxs Code's, which leaves them out of its lists and searches
  (`left_to_video` in `src-tauri/src/agent/video_sessions.rs`): `videoProject` alone doesn't tell them, a missing `permissionMode` does.
- **The window's pages** (`videoApp/VideoApp.tsx`: sidebar, page, or the open project): Inicio (`VideoHome.tsx`,
  `home/`), Tus vídeos (`VideosPage.tsx`) and Plantillas, Biblioteca and Canal (`pages/`). A page gets one prop, `PageHost`.
  Whatever opens a project with something ready goes through `openEditorWith` (`video/editorOpening.ts`): a tool's name or a
  function, taken once when that project's timeline is in the store. A panel that keeps its state inside (beats, silences,
  the media search) opens with `askEditorPanel` + `useAskedPanel`. **See it without the app**: `/dev/video-home.html`.
- **Document**: `src/lib/video/timelineSchema.ts` (types + `validateTimeline`), `timelineOps.ts` (pure
  edits), `timelineStore.ts` (the open document, undo, save). `src/components/video/timelineRepair.ts`
  fixes a loaded document that no longer validates (e.g. a clip reading past its file).
- **UI**: `src/components/video/` — `VideoEditor.tsx` (layout, editor-wide keys), `timeline/`, `inspector/`
  (`ClipInspector.tsx`, `SpeedCurveEditor.tsx`, `ReframeDialog.tsx`…), `library/` (one `*Panel.tsx` + `*Actions.ts`
  per tab: Captions, Color, Motion, Sounds, Texts, Transitions), `PlayerPane.tsx` (transport, compare curtain).
- **Presets and looks**: `src/lib/video/*Presets.ts`, `captionStyles.ts`, `captionLook.ts`, `textLook.ts`,
  `transitionLook.ts`, `tint.ts`.
- **Player page and engine**: `src-tauri/resources/video-template/nyxs/player.tsx` (the iframe's Remotion
  `<Player>`; messages in `src/lib/video/playerProtocol.ts`), `nyxs/engine/` (what the player AND the render
  draw), and `nyxs/*.mjs` scripts the app runs with the runtime's Node (`render`, `reframe`, `review`…).
- **Rust**: `src-tauri/src/video/` (media, pan WAVs, reframe model download, renders, loudness).
- **Agent**: `src/lib/videoTools.ts` (the registry, its order, `editor` and `batch`) with the tools in
  `src/lib/video/tools/` (one file per theme: `overview`, `review`, `media`, `projects`, `view`, `clips`, `scenes`, `footage`,
  `output`; what they share in `toolDef`, `shared`, `jobs`, `describe` and `capture`), `src/lib/video/agentEdits.ts` (edits the tools and the UI share),
  `src/lib/video/commands.ts` (the command registry the `editor` tool lists and runs).
  None of it loads with the app: `src/lib/videoToolCatalog.ts` has what the app needs before (each
  tool's name and whether it only reads, the CLI agents' prompt), and a turn awaits
  `loadVideoTools()` before it builds its tools. A new tool also gets its line in
  `VIDEO_TOOL_CATALOG` (a test in `videoTools.test.ts` compares them). The app's start talks to the
  tools only through `videoChats.ts` (chat on screen, plan mode, Stop), never `videoControl.ts`,
  and `video.md` loads when the agent reads it (`loadVideoGuide`).

- **Keys of services** (voices, Sketchfab): Settings › Audio and voice, on `settings/ServiceKeysGroup.tsx`. Rust checks, keeps and uses each one
  (`voice_keys.rs`, `sketchfab_key.rs`); it never comes back to the page.
- **Settings** (Nyxs Video's own, from the account button at the right of its title bar, or Ctrl+,): `videoApp/settings/`
  on `settings/SettingsShell.tsx`, the same dialog as Nyxs' Settings. Its pages keep their values in `lib/video/videoSettings.ts`
  (per account, `nyxs.video.settings`); the editor, the export dialog, the recorder, the Subtitles tab and the agent read them
  (`settingsCommands.ts`: `editor settings.read`/`settings.set`). The export dialog starts from them, and a change there counts
  for that export only. The pages Nyxs Code has too are the same components, but each app keeps its own values (providers through
  `windowSettings.ts`). A new setting goes in the store, its page, the search index (`videoSettingsNav.tsx`) and `settings.set`.
- **Free up space** (`video/storage.rs`): deletes only files in a light project's `media/` whose name no file of the project
  (but `media/`, `out/`, `drafts/`) nor its history (steps, versions, unpacked) mentions, and older than an hour.

## The editor's look ("Estudio", December 2026)

- Chosen by the user from mockups: cards (`--studio-card`) on a darker canvas (`--studio-canvas`), with wells cut into
  the cards (`--studio-well`, `--studio-fill`); the variables live in `.video-studio` (`src/index.css`), so every theme
  gets them. Controls that also appear in a dialog read them with a fallback: `var(--studio-well,var(--bg-0))`.
- **It fits any screen** (the user's rule). `layoutBounds.ts` decides everything from the editor's own size: an area
  nobody dragged takes a share of it (`autoSizes`), tools lose their names before they need scrolling (`railRow`), and a
  side column without room beside the player opens over it (`drawer` in `VideoEditor.tsx`), never disappears. A fitted
  timeline stays fitted when the width changes (`zoomFitted`). Inside a card use container queries, not the window's.
- **Plain words**: Export (not render), seconds (not frames) and names on the tools. Frames stay where precision needs
  them: the player's `f 367`, the timecode, the ruler up close.
- `SliderField` (name, slider and value in one control) is the inspector's number; `SecondsField` for a time;
  `AnimRow` adds the keyframes. `NumberInput` only beside another control. The inspector's tabs depend on the clip's type
  (`clipTabs` in `inspectorFocus.ts`); a jump to a part of a clip goes through `revealClipSection`, which picks the tab.
- **The user often has `tauri dev` open** (look for `target\debug\app.exe` and who serves :1420 before starting one or
  saving a file): each save in `src/` reloads their window, each one in `src-tauri/` restarts it, and a full test run beside
  it stutters. Batch the edits, then run tests with `--maxWorkers=3` and cargo at idle priority.
- **See it without the app**: `npx vite --port 1437`, then `/dev/video-editor.html?theme=cherry|dark|light&lang=&doc=trip|sounds|subtitles|empty&tab=captions&select=v-lago`
  draws the real editor with a sample project and a stand-in for the player's page. Check it at 480, 640, 900, 1296, 1920
  and 2560 px wide, and in German. With `deviceScaleFactor` over 1, headless Edge draws the player's iframe too small:
  that is the capture, not the editor. Restart Vite with `--force` if it answers "Outdated Optimize Dep".
- A press on a slider gives the focus to the editor (`[data-video-keys]`), or Ctrl+Z wouldn't undo the drag; a menu
  takes Escape in the capture phase, or the timeline would clear the selection with it.

## Light footage (December 2026)

Numbers from a montage of 12 cuts of 4K at 60 fps in the real player; "weak" is without hardware decoding.

- **Light copies** (`src-tauri/src/video/light_copy.rs`, `src/lib/video/lightCopies.ts`): 720p H.264 (540p with four
  cores or fewer) with a keyframe every half second, made only for footage that needs it (`heavy`, `far_keys`), one at
  a time below normal priority. On a weak computer playback went from 0.71x to 1.00x, a jump from 2.3 s to 0.17 and the
  CPU from 91 % to 44 %. Same frames at the same times as the original (`copies_real_footage`, `--ignored`). Only
  `player.tsx` gets them; a render must never. The player takes them only while paused: a swap turns the picture black.
- **The project on screen makes its copies first** (`Lane` and `show` in `light_copy.rs`, `Rank::Shown`): each project has its own
  row, and the copy of another one is held where it is, not thrown away (the 8K's picture came out the same after 48 s held).
  In the row goes first what plays in the composition (`videoAssetIds`).
- **The same file in two projects has its copy made once**: `content_key` is the size and 16 pieces of 64 KB, never the name, kept
  beside the copy in a `.same` file. Another project's copy is hard-linked, or copied on another disk, so deleting a project
  takes nothing from the rest. Copies from before get their `.same` when their project opens.
- **A heavy original can stop for seconds** (8K AV1 at 60 fps without the graphics card: 8-9 s): only the copy solves it, so
  `LoadingNotice` says it's loading and how far the copy is.
- **Also for the sound and the kind of file.** Tried one by one in WebView2: AC-3, E-AC-3, DTS, TrueHD, MP2, ALAC and AMR play in
  silence with no error, and an AVI, an MPEG-TS or an FLV doesn't open. When the picture already plays, `Way::Sound` copies it
  and converts only the sound (0.2 s); from an AVI it's made again, since a copied picture with B-frames loses its order there.
  The runtime's ffmpeg only reads AC-3 of those: with the others the copy has the picture alone, if it needed one.
- **What that ffmpeg can't read goes out in silence, and is said** (`sound_format.rs`, `soundFormat.ts`): asked to it, an export failed
  whole. Only "no decoder found" counts; a damaged or missing file still stops the export. A render gets those assets marked
  among its `sounds` (`silent`, `isSilent` in `engine/assets.ts`), so every way of rendering has it. Nothing is written in the
  document: a runtime that learns a format gives its sound back by itself.
- **A new project takes the usual rate beside its first video's** (`usual_rate`, 2 %): a phone's average of 23.85 gave a project,
  and an export, at 23.85. The asset keeps its own rate, which is what its frames are counted at.
- **ffmpeg and ffprobe run straight from Remotion's package** (`Toolchain::bundled` in `env.rs`), never through its CLI:
  0.07 s against 1.6. The strip's 24 pictures of one video took about 38 s of Node start-up.
- **The timeline's pictures are asked for by moment, only the ones on screen** (`timeline/tileStrip.ts` says which,
  `pictures.ts` asks four at a time, `strip.rs` makes and keeps them). A fixed number per file showed the interview
  over the orchestra in a short cut from it. Never a picture from outside what the clip plays. Only footage over
  300 million pixels a second shows keyframes until its copy is ready: 8.5 s a picture in 8K at 60 fps; in 4K at
  24 fps a keyframe takes the same 0.7 s and is of another moment. `onLightCopySettled` asks for the exact ones.
- **A dropped file goes in 8 MB pieces** (`stageFile`), a big one on the same disk is hard-linked into the project
  (`bring`), and a frame that is only footage gets its poster from ffmpeg, not from Chrome (`plain_footage`).
- **An unreadable video is refused before anything is made** (`check_readable`). Files already in `media/` aren't: they may
  still be being written.
- **Deleting a project another program watches** (a dev server watches each folder inside) fails as a whole on Windows
  and works piece by piece (`trash_pieces`).
- How others do it: light copies made by themselves for what is heavy, hardware decoding, and drawing only what shows.

## Captions, subtitle files and two languages (December 2026)

- **Where**: `wordAlign.ts` (words on the sound), `subtitleFile.ts` (SRT and VTT, encodings), `captionLanguages.ts` (words ↔
  phrases, the second language, the finished video's times), `subtitleTranslate.ts` (prompt, blocks, what is missing),
  `subtitleActions.ts` (what the tab and the `subtitles` tool share), `clipTime.ts` (speed). UI in `library/CaptionLanguages.tsx`.
- **Two shapes of the same text**: the clip keeps words, which the styles light; files, translations and `second` are
  phrases. `phrasesOf` is the only place that decides where one ends. `phraseEnd` marks one that came whole from a file: it
  never shares the screen and leaves at its own time, not when the next one comes.
- **Captions are a track, not a clip**: a cut leaves several, so every language action goes through `updateTrackCaptions`.
  Anything that changes caption times must change both languages (`mapCaptions`, `captionsFollowSpeed`).
- **Word times**: the service (Whisper) says when each phrase starts and ends (`segments`); `alignWords` fits the text to the
  pauses by punctuation and length, near those times. On its answers to 18.7 minutes with known times (`medir-frases/`
  beside the other measurements) half the words land within 68 ms and 99 in 100 within 480; by the pauses alone, 70 and
  1,098; spread over the voice, 403 and 2,456. It leaves the phrases aside when following them fits the sound over 1.2
  times worse (right ones, 1.13 at most; all of them wrong, 1.6 and up). When nothing fits, `spreadPhrases`, then `spreadWords`.
- **`tightPhrases`**: the service stretches a phrase over the music beside it, which has no pauses (a title sequence: 9 s for
  eight words). One over twice as slow as the rest goes to their pace, by its end when nothing goes before it.
- **Screens of captions read line by line** are chosen as they're made (`withPageEnds`, `pageEnd` on a word): after a sentence,
  a comma or a pause, never after a short word. Captions without marks still change by time (2.4 s), as they always did.
- **`ends`** on a word marks where a phrase ended: `sentencesOf` cuts there when the text has no punctuation. It's kept in the
  transcript and never goes into a captions clip.
- **Paging is ours** (`captionPages` in `captionLook.ts`), equal to `createTikTokStyleCaptions` on the 5,883 pages of the
  channel's videos; that one can't page a language without spaces. `lib/audit.mjs` has its own copy of the rule.
- **Nothing may add spaces to Chinese, Japanese or Thai**: join words with `captionsText` or `needsSpace`, split with
  `splitWords`, never `split(/\s+/)`.
- **Work that ends later** (a translation) goes in with `editProject`, which finds its project even when another one is open.

## Undo that survives closing, and versions (December 2026)

- **Where**: `~/.nyxs/projects/<project>/video-history/<slug>/` (`src-tauri/src/video/history/`): `steps.jsonl` (the undo journal,
  a line a save), `versions.json` and `objects/<hash>.gz` (each document, scene file and list kept once). It goes with a renamed
  project, waits 30 days aside when it's deleted (back with it if its document matches), and never stops a video from opening.
- **Steps** (`historySteps.ts`, `timelinePatch.ts`): in memory a step is a whole document; on disk, what changed from its
  neighbour. Each save compares the stacks with what the journal has (`delta`) and sends the difference in `video_write_timeline`,
  so nothing records steps one by one. The journal is named by the document it leads to: another document on disk is a step
  "changed outside", and another writer answers `stale` and the next delta tells everything.
- The store (`timelineStore.ts`) and the agent's out-of-sight document (`HeadlessDoc`) use the same class and the same journal; a
  `HeadlessDoc` that finds the file changed reads its steps again instead of adding its own.
- **Opening doesn't wait for it**: the document shows first; the steps and the `open` version (what closing had no time to keep)
  are read behind, and the first save waits for them up to 3 s. Closing never waits for its version.
- **Versions**: reasons `auto` (10 minutes of work, checked after a save; and an agent's turn starting), `agent` (before its first
  edit of a turn, `keepBeforeAgent`), `close`, `restore`, `named`. One is only made when something changed. All for a day, one an
  hour for a week, one a day to 60 days, 100 MB; a named one is never deleted by itself.
- **Looking at an old one** (`viewVersion`): the interface's hooks read `getShownState()`; `getTimelineState()` and every edit go on
  with the project's document, so no path can write to a version. New code that draws or limits by what is on screen (the player,
  the playhead) reads the shown one; anything that edits, the other.
- **Restoring** (`restoreVersion`, inside `inProjectTurn`, which waits for the agent's step) is a step with `files`: its undo puts the
  scenes' files back too, except those that changed since, which are told (`filesLeft`).
- Measured on crop-circles (146 clips, 339 KB) with 370 versions and 200 steps, debug build: listing 40 ms, opening 16 ms, a save's
  steps 8 ms in Rust and 0.03 in the page, a version 98 ms (1.4 s the first one), restoring 57 ms, 13.7 MB. Again with
  `a_big_history_is_quick` (`--ignored`, `NYXS_HISTORY_PROJECT=<a video's folder>`).

## A clip's own sound (December 2026)

- `sound: { clean, gainDb }` and `pan` never touch the file: `video/sound.rs` + `nyxs/sound.mjs` make an `.m4a` with the
  file's own times and the player and a render play it instead (`soundUrl` in `engine/assets.ts`). `soundKey` names it, the
  same in TypeScript and Rust (`src-tauri/tests/fixtures/clip_sound.json` tests both).
- **Kept by source file** (`<cache>/sound/<asset>-<file>/`), not by clip. The network runs once over each 30 s a clip plays
  (`clean/<n>.voice`); moving the amount only mixes again. Two minutes of voice: about 11 s the first time, 2 s after.
- **Many frames per call**: DeepFilterNet3 took 2.8x real time frame by frame and about 20x in stretches of 30 s, with one
  thread. Each stretch hears 2 s before it, so the joins can't be heard.
- **Read it with `readArgs`** (`lib/pcm.mjs`): `aresample=async=1:first_pts=0` keeps the place of a sound that starts later than its
  picture (phones), and only a video is jumped into, since a jump in an MP3 lands off. `libfdk_aac` writes six times faster
  than ffmpeg's own `aac`.
- **The common volume** (-16 LUFS, `gainThatArrives`): the gain is tried through the limiter on pieces of the clip, and what the
  limiter takes is made up for. It holds up to 12 dB of a peak: with 6, a voice with knocks on the table stayed 7 dB short.
  Judge it on the voice alone: cleaned at 85 %, the noise left in the pauses lowers the whole file's reading, not the voice.
- **A render waits for the sounds** (`soundsForRender` with progress, and `sound::for_render` again in Rust, also for proxies and
  standalone copies) and fails if one can't be made. Panned clips used to go out unpanned without a word.
- **One channel** (`lib/monoLevel.mjs`): ffmpeg's `-ac 2` takes 3 dB off a mono sound and the player doesn't, so an export was
  lower. Use `TO_STEREO` in a new ffmpeg call, never `-ac 2`; Remotion's own get it by `keepMonoLevel` (`loadPackage`), which
  adds it to the filter file it writes. Stereo and 5.1 come out sample for sample as before. A copy of the project that runs on
  its own (`export_standalone`) uses the user's Remotion and still lowers them.
- **Beats** (`video/beats.rs`, `nyxs/beats.mjs`, `beats.ts`, `beatCut.ts`): found once per file, in seconds of it, by Beat This!
  (small0; 10 to 20 s for a song) or by the app's own ear (`beatsByEar`, 1 s, worse without drums). The clip only keeps how to
  count them (`beats: { tempo, strong }`); their frames come from `clipTime`, so a move, a trim or a speed need nothing.
  Against 12 songs of a known tempo: 11 exact and one at half; speech and noise came out without a clear rhythm.
- **`toolJob`** (`toolJob.ts`) runs a backend job with its progress and a signal that stops it: use it for the next one.
- **A download is asked for first**, with its size: the backend refuses without `download` and says the megabytes
  (`SoundNeedsDownload`), also for a project opened on another computer.
- **Models** are downloaded by `video/models.rs` (size and SHA-256, one ONNX Runtime for all): add a `Model`, don't write another
  download.

## Transcripts of whole files and shorts (December 2026)

- **`assetTranscript.ts` is the only one that transcribes a whole file** (shorts, the search in videos): pieces of 5 minutes
  of sound, chunks of 55 s at most (up to 85 s the service left out whole sentences), two at once and 24 a minute
  (`transcribeTurn.ts`, shared with `captions`; the service allows 30 per account, and the dictation needs the rest), kept in `<cache>/transcripts/` by the file's path, size and date. Two callers share the work; stopping it
  stops it for both. Up to 3 hours: more costs the service, and it was the user's decision.
- **Layers**: `shorts.ts` (sentences, prompt, answer, the composition; pure), `shortsJob.ts` (transcribe, ask, faces, the one
  edit), then the dialog (`shorts/shortsActions.ts` keeps its state by file, so closing it stops nothing) and the `shorts` tool.
- **Moments are sentences**, so a short never starts or ends inside one; its ends go in the pauses (`momentTimes`).
- **`trackOf` points the camera as an operator would**: each shot on its own (`cuts`, from `lookForFaces`), still while the
  face is comfortable in the crop whatever gesture it makes, and one eased move when it goes away. Three or more small
  faces are a crowd, framed by its middle: the largest one of an orchestra is whoever sits at the edge. In a 4:53
  interview it went from a keyframe every 0.4 s to stops of 5 to 24 s.
- **`followFaces` stays with one person** inside a shot: the largest face of each sample jumped between two people. Someone
  else takes the picture after 1.5 s clearly bigger, or when who had it is gone for 1 s, and then it cuts (`shot`).
- **`reframe.mjs` drops the first two pictures**: at 4 a second ffmpeg gives each one two turns early, and the camera was
  half a second behind the face.
- **Compositions**: `compositions.ts` renames (what had the old name follows) and removes; `CompositionMenu.tsx` in the header.
  A short is told by its id (`Short-…`). Undoing a removal shows it again through a listener, not through the store.

## Searching the footage and its shots (December 2026)

- **Layers**: `footageSearch.ts` (folding, matching, excerpts, where a moment is in the composition; pure), `shots.ts`,
  `pictureSearch.ts`, then `components/video/search/` (`searchJobs.ts` keeps the slow work by project, so another tab of the
  library doesn't stop it) and the `search_footage` and `split_shots` tools. `video/footage.rs` runs `nyxs/footage.mjs`.
- **Nothing is transcribed, downloaded or looked at by itself** (the user's decision): each card says what it takes first. When
  the transcription service doesn't answer, its button goes away for 5 minutes (`QUIET_MS`).
- **Kept by the source file** in `<cache>/footage/`: the shots by stretches, and 512 bytes for each moment looked at. A stopped
  look goes on from where it was. Results keep each asset's `src`, so a deleted or replaced file has none.
- **Cuts** (`lib/shotCuts.mjs`): a change 2.2 times any other within 6 frames. Nine joins of nine real clips, on the exact
  frame. A fade is a mix of its ends that don't look alike: without that last test every zoom was a fade (7 false in 80 s).
- **A cut goes on the first frame that shows the new shot** (`Math.ceil`): one before leaves a flash of the last one.
- **Pictures**: CLIP ViT-B/32 with its multilingual text network (228 MB, in `models.rs`). 22 minutes of footage in 2, 605 MB at
  its peak, 1 s for a search; a process for each job, none left behind. What is there scores 0.27 to 0.31, noise up to 0.26.
- **Times of what ffmpeg gives**: the bundled one has no `select`, `fps` or `framestep`. A file with a whole picture every 3 s is
  read by them alone with their own times (`-skip_frame nokey`); for the rest, `-r 2` gives each picture two turns early.
- `wordpiece.mjs` is our own reading of the words: it was checked against Hugging Face's on 14 sentences in nine languages.

## Replacing a clip's file (December 2026)

- `src/lib/video/replaceClip.ts` (pure) is the one way in: the clip's menu, R, the inspector's row, a drop on the middle of
  a clip and the agent's `replace_media` (`replaceMedia.ts`). The interface is `src/components/video/replace/`; the panel
  and the notice are drawn by `ReplaceHost`, and `replaceActions.ts` opens them.
- What it decides: same length as the old file (a new version of it) keeps the cut, anything else starts at 0; shorter
  shortens the clip and moves nothing; a speed curve is cut like a trim, never stretched. Each `ReplaceNote` says what is
  left to decide, and a new field of a clip that a picture can't have has to be dropped there (`withAsset`).
- **What a drop will do is decided once** (`dropPlan.ts`), for the hint while dragging and for the drop. While dragging,
  the browser hides the data: the asset is remembered in `dnd.ts`, and a file from the system only tells its MIME type. A
  clip under 48 px has no middle: the drop adds.
- A button that goes away when it's pressed leaves the focus on `body`, and Ctrl+Z dead: call `focusTimeline`.
- A clip that turns from video into image gets its `fit` written: left out, one shows whole and the other fills the frame.

## Templates (December 2026)

- **What and where**: `~/.nyxs/video-templates/<id>/` (`templates.rs`): `template.json`, `timeline.json`, `project/` (the media
  that stays and the code its scenes import, nothing else of the project), `examples/` and `cover.*`. Written whole in
  `.saving-…` beside it and then renamed; `list` clears what a closed app left and brings back one that was being replaced.
- **Templates are only local**: their scenes are the user's own code, from this computer. If they are ever shared or
  imported from somewhere, a scene runs code of somebody else: ask before using one, as with any foreign project.
- `templates.ts` is pure: what changes (`templateDraft`), what is kept (`templateContent`) and the document of a new video
  (`fillTemplate`, over `replaceClips`). The dialog runs `fillTemplate` with the chosen files to say how each one fits, so
  what it says is what is made. A slot is a file, wherever it plays; a short one goes slower, down to 0.5x, and then its
  last picture stays (`holdEnd`).
- `templateCreate.ts` makes the video, for the view and for `create_project`: it exists from the first step, each file is
  brought in on its own, and what couldn't be is told (`MadeNotice`), never a reason to stop.

## Crop, masks and covered areas (December 2026)

- **Who does what**: `frameLook.ts` (geometry and CSS, two byte-identical copies), `frameFields.ts` (the fields and their
  keyframe paths; `contentFields` says which depend on what the file shows), `frameEdits.ts` (every edit: the inspector,
  the handles and the agent's `frame`), `engine/pictureFrame.tsx` (draws), `nyxs/frameOverlay.tsx` (handles).
- **Shares of the picture, never composition pixels**: a mask over a face stays on it with another format, fit or light copy.
- **Every video, image and scene is always inside the same elements**, masked or not: one more wrapper when a mask goes on
  would mount a new `<video>`, black until it decodes.
- **What hides an area is part of the picture's own filter, not an element over it** (a face left uncovered for one
  frame is a serious failure). Both other ways leaked: `backdrop-filter` sees only what a transition lets through, so
  in a small opening it hardly blurs, and any element on top lets the picture show along the cut. An `feImage` of
  an element of the page is right over an `<img>` (a render) and out of place over a `<video>` (the player).
- **Testing it**: a video with a plate of 8 px green and blue stripes, covered, through the 28 transitions, with and
  without the graphics card, and in the live player: the stripes must appear in no frame. Keep an uncovered control,
  or the detector proves nothing, and look at some frames: an empty picture also passes.
- A drag in the player writes through `dragFrame`/`dragTransform`: on an animated value it sets the keyframe at the
  playhead. It used to replace the whole animation with one number.
- A video without `fit` is drawn `contain` and an image `cover` (`clipFit`).

## People without their background (December 2026)

- **Who does what**: `cutoutEdits.ts` (every edit: the inspector and the agent's `cutout`), `cutoutJobs.ts` (what is
  lacking, the work in the background, the trial, what an export waits for), `video/cutout.rs` (queue, files, download),
  `nyxs/cutout.mjs` (the network, PP-MattingV2 on ONNX in WebAssembly), `engine/cutout.tsx` and `engine/cutoutPainter.ts`.
- **One video per file, the picture above and its matte below in the same frame**: two files drift apart in the player.
  The export takes the colors from the original and only the matte from it, by `onVideoFrame`.
- **The file's own times, always**: the bundled ffmpeg has no raw format with times, so pictures are piped as raw Matroska
  (`rawVideo.mjs`), with `-enc_time_base -1`, or two frames of a phone's video fall together and one is lost. Test with
  variable rate, B-frames, a file that doesn't start at 0 and a still that lasts seconds.
- **In blocks of 4 s kept on their own**, by file: a trim, a split or stopping halfway costs nothing already done.
- **No halo**: the background is blurred with the people's pixels left out (their place is filled from around them), and
  the old background's color is taken out of soft hair. Blurring the whole picture leaves a glow of the person.
- **A text behind is drawn, then the people of the clip under it again on top**, from the frame the base just drew
  (`drawnOf`), never from a second `<video>`. A shadow or a vignette must not be drawn twice there.
- **A render without a cutout it needs throws** (`cutoutsOf`); stills and reviews may lack it, and their tool says so.
  A new way out of the editor has to call `cutoutsForRender` first.
- **The network looks at every other frame and guesses between two that are alike** (3 % of the person changed at most,
  measured: someone talking takes 47 % of the looks, a dance all of them). 78-154 ms a frame on an i5-12400, 560 MB.
- **What it does badly**: night and backlight, people far away, crowds, and the arm of a chair they sit on. The trial
  says nobody under 0.4 % of the picture and warns under 2 %.
- **The time it promises** comes from the trial: a look's time, how much it moves in three places, and how the last jobs went
  here (`learnPace`). When others use over 30 % of the computer it says two times, with it free and as it is. Saying "at
  most", as if every frame had to be looked at, said far more than it took and put people off.
- **A picture with transparency goes to a model over grey checks** (`tools/picture.ts`): a model is shown the colors a PNG
  keeps under what is transparent, so a cut out person came with the background. Use `readPicture`, not `agent_read_image`.
- A photo's colors come from its own file in the player too: phones' photos have a color profile the copy loses.

## Movement: ways in and out, loops, text by parts, motion blur (December 2026)

- **Who does what**: `motionLook.ts` (what a clip's movement adds at a frame, the music's table, the blur) and `textParts.ts`
  (how a text is cut and where each part is), both two byte-identical copies, pure; `engine/Clip.tsx` adds the first to the
  transform, `engine/textPartsView.tsx` draws the second, `engine/motionBlur.tsx` the blur. `motionEdits.ts` has every edit: the
  controls call `setMotion`, `setTextSide`, `setTextMotion`, `setMotionBlur` and `setKeyEasing`, and the agent's `effect`
  `animate` and `keyframe` `ease` the same ones. `textMotions.ts` has the named styles.
- **It's added as it's drawn, never written as keyframes**, so a trim or a stretch breaks nothing: two sides that don't fit are
  shortened there. A cut leaves the way in on the first part and the way out on the last, and the loop goes on by its `offset`
  (and its `seed`, a shake: the part that is cut off has another id). A new way to cut a clip goes through `splitClipParts`.
- **Each frame pays little**: what doesn't change is worked out once by clip (`prepareMotion`, `prepareText`, `musicTable`, the user's own
  curves) and the rest writes in objects that are used again. A clip without movement keeps the CSS it had. A text by letters is
  drawn once by React; each frame writes `transform` and `opacity` on the letters that move, in a layout effect, so a render sees it whole.
  Over 120 letters it goes by words, and over 40 parts none is blurred. `motionCost.test.ts` measures it when asked.
- **Letters**: `Intl.Segmenter`, never `split("")`; scripts that join them, and those read from the right, go by words (each letter in a
  box of its own would come out unjoined, or in the other order). A gradient is painted on each part with its place in the whole.
- **An exit plays its easing backwards**, so the same one is right on both sides. Slides are named by where they go.
- **Motion blur is a filter of the clip itself** (its picture over itself along the path, folded up to 5 times), not a wrapper, which would load
  the video again. The shorter half of the frame's movement counts: a jump leaves no trail. Growing and turning give the same blur all
  over. While it plays the player lowers it and then drops it before losing frames (`SmearBudget`); a render never does.
- **The music's level** is worked out in Rust (`video/level.rs`: ffmpeg decodes, Rust measures as it comes) in 50 bytes a second kept by source
  file, and goes to the player (`setLevels`, `soundLevels.ts`) and to every script that draws (`levels` in its options). A render waits for
  it, a picture to look at may lack it. Which sounds it follows is said twice, `followedSounds` and `followed` in Rust, with one fixture.
- The handles over the player stay where the clip was laid, not where its movement has it.
- **The controls**: `inspector/AnimateTab.tsx` (a section for each side, the loop, the keyframes, the blur; `PickCards` is their row of four),
  `CurveMenu.tsx` over `keyCurve.ts` (which stretch the playhead is in, the drawings, the handles), and in `library/` the Motion and Text tabs,
  each with two views (`setLibraryViews`; `openLibrary(tab, views)` goes to one). `moveCards.ts` has the cards and their names (the four slides are
  one card), `moveActions.ts` what one does, the same for a click, a drop on the timeline (`VIDEO_MOVE_MIME`, `VIDEO_TEXT_MOTION_MIME`) and the Library page.
- **A text comes in, or leaves, one way**: its own animation or the clip's movement. Putting one takes the other off that side, in `motionEdits`.
- **A text's length on screen is one part's** and its spacing is in seconds; the document keeps the whole length and `stagger`
  (`textPace`, `atPace`). Changing the unit, the order or the strength doesn't make it another style (`textAnimationOf`).
- **A card draws nothing until it's pointed at**: at rest it is still CSS, and `useCardClock` runs only while it plays.

## Drawing to point, and undoing a whole reply (December 2026)

- **Marks are the message's, never the project's**: `marks.ts` (how a stroke is read), `marksStore.ts` (what is drawn and not sent, light),
  `marksSend.ts` (what is under each, the pictures), `drawing.ts` (what the model reads; Nyxs' window loads it too). They go in
  `VideoSelection.drawing`, so every kind of agent gets them the way it gets a picture: text in the message, JPEGs beside it.
- **Everything is in pixels of the composition.** Where it is on screen comes from the player's page (`stage`, sent only when it
  changes; `stage.ts`), at any zoom. Nothing else in the app knows it.
- **What is under a mark is asked of the page as it's drawn** (`lookUnder`, `nyxs/underMark.ts`): it puts three empty elements in
  each clip's box and reads where they are, so transitions, animations and turns are in, whoever made them. A scene is as big as
  the frame: only the page can say where it has nothing. The rest (fit, crop, mask, the part in shares) is `marksUnder.ts`, pure.
- **The picture is made in Rust** (`video/marks.rs`): capture, shrink, strokes, numbers (drawn, no font), JPEG. It captures the
  window, so what is drawn over the player has to go while `useMarksHidden()`, or it would be there twice. `MARK_LOOK` and its
  numbers are the same on both sides, and so is the arrow (`src/lib/arrowShape.ts`, `arrow_of` in Rust).
- **On screen it's one canvas** (`marksSurface.ts`, mounted by `MarksLayer` in `marks/MarksCanvas.tsx`): painted once for each frame of the screen at most, and only when
  something in it changed. A stroke never renders React nor reaches the player; each mark shows on its own frame.
- **The interface** (`components/video/marks/`): `useDrawing` (on or off, tool, color, Escape and undo), `DrawBar` (the browser's
  `AnnotationBar` with `inSight`: shapes and colors in the bar), and the chip, `VideoSelectionChip` with `DrawingThumb`, the same in
  the message box (`PendingDrawing`, through the composer's `extra`) and in the sent message. A press stops a playing video. The
  bar steps aside (`barAside`) during a stroke and for the small picture of the frame, taken once after its first mark.
- **Measures**: `nyxs:marks-draw` (a stroke: its paints, average and worst), `nyxs:marks-under`, `nyxs:marks-pictures` and `nyxs:marks-picture` (`performance.getEntriesByType("measure")`), and
  `video::marks::tests::how_long` (`--ignored`) for a 4K window.
- **Undoing a reply**: each step says who made it (`by` in `historySteps.ts`, `b` in the journal): the chat and the reply's first
  message (`currentReply`). `state.replies` says for each one how many steps back and
  forward, and how many edits of others would go along; `undoReply`/`redoReply` do it, also after closing, and `undo {turn: true}` for the
  agent. A reply cut in two keeps its first id (`partOf`; `lastParts` says where the button goes).
  The button is `ReplyChanges`, which the chat gives to every `Message` through the `ReplyFooter` context.
- **An edit of the editor's own passes `by: BY_EDITOR`**, or it counts as the user's and the warning lies. A new way an agent edits that
  doesn't go through `runEdit` has to pass `by: currentReply(ctx.chat)`.

## The window's pages: templates, library and channel (December 2026)

- `src/components/videoApp/pages/`, each with one prop, `PageHost` (`pageHost.ts`): it opens or makes a project and can leave
  something to do in it (`openEditorWith` in `editorOpening.ts`), which runs once, with the timeline in the store.
- **A card looks and does the same in the editor's tab and on the page**: the drawing is `library/*Picture.tsx` and what it does
  outside a drag is `applyLibraryCard` (`libraryCards.ts`), which picks the clip (selected, under the playhead, the first). A new
  kind of card goes in both, in `libraryCatalog.ts` and in the agent's `library` tool.
- A look, a move, a transition or captions need a clip, so in a new video the page asks for the footage first (`needsFootage`).
- **Sounds only play from their button there**; hovering plays them only in the editor. A mood's sample is made in a project's
  cache, so without any project it has no button.
- A 3D model goes in as a scene of its own (`modelScene.ts`, also `add_scene {model}`); one already in `scenes/` is never written over.
- The cards use `content-visibility`, which keeps a `fixed` child inside: draw their menus on the body.
- YouTube's numbers are shown as they come, nothing calculated (`channelPolicy.ts`); uploading is only the publish dialog's.
- **See them**: `npx vite --port 1437`, `/dev/video-home.html?channel=1|0&templates=0&theme=none&lang=`.

## Rules

- **The agent can do everything the editor and its window do, with the same result** (the user's rule, for every
  function there is and every one to come). How: "What the agent can do" below.
- **One look, drawn three times alike.** Cards in the panel, the player and the render use the same look file.
  The engine can't import from `src/`, so `captionLook.ts`, `textLook.ts`, `transitionLook.ts`, `tint.ts` and
  `timelineSchema.ts` (↔ `engine/schema.ts`, below its header) are copies, and tests fail unless they are
  byte-identical. Edit one, copy it over (`cp`), run the tests.
- **Schema change** = type + `validateTimeline` check + both copies + a test; old documents must still load.
- **Fonts on cards**: the CSP blocks Google Fonts. Cards use `@fontsource` packages imported by the panel;
  Inter is bundled as `'Inter Variable'` (plain `'Inter'` falls back to a serif).
- **The reframe moves the picture inside its box, never the box** (`focus` on a clip that covers, `pictureBox`): the box is as big
  as the frame and cuts the picture, so moving it with `transform` left black beside it, or the whole frame black. It went
  out like that from v0.8.82 to v0.9.19 because the test looked at the numbers: `e2e/tests/reframePicture.spec.ts` looks at
  the drawn picture. Documents reframed before are put right when they open (`repairOldReframes`).
- **Anything that moves a clip with `focus` moves the picture inside it** (`insideFrame` in `frameOverlay.tsx`, `dragFrame(…, "focus")`):
  it stops at the edge, and a size handle changes `zoom` until the picture just fills. From the inspector and the agent's `frame`
  (`center`), a camera that stands still changes for the whole still stretch, cut to cut (`stillAt`); while it moves, one keyframe.
- **Positions are composition pixels.** Anything that changes the composition's size (reframe) must move the
  other clips with it (`applyReframe` scales x/y of every clip it doesn't reframe).
- **Heavy jobs take turns on the whole computer**: `render.mjs` (videos, not stills) and every `review.mjs` task
  that draws a composition call `heavyTurn` (`nyxs/lib/heavyLock.mjs`) before opening tabs: a lock file beside
  every runtime version (`~/.nyxs/video-runtime/heavy.lock`), then memory for one tab. While waiting they emit
  `progress` with a stage starting "waiting"; `tools.rs` restarts its timeout on those, `render.rs` shows
  "queued". A new script that opens Remotion tabs on a composition takes its turn the same way.
- **What moves a network or encodes behind the editor shares one turn in the app** (`video/turns.rs`): taking out a
  background, cleaning a voice, beats, looking at footage, light copies. Something new of that kind asks for it with
  `turns::run` and reports through `turns::Steps`; its process goes through `tools::run_task` (or `turns::started`).
  `Rank` says who waits less: a trial or a search (`Now`), an export, then short work, light copies and long work. The one
  that is working is suspended, never left running beside; held over 45 s it is ended if it `resumes`, which needs what it
  finishes kept in blocks. `place` is the folder two of them could write to. While it waits its stage is `waiting in
  line` (`IN_LINE`), and every screen says "In the queue…".
- **That turn and `heavy.lock` never block each other**: nobody asks for a turn holding the lock, and nobody with a turn waits
  for the lock. A render only says it's there (`turns::rendering`), and all but light copies, exports and trials stop.
  Prepare what a render needs before it takes the lock.
- **Trying it for real**: `several_real_jobs_at_once` in `turns_tests.rs` (`--ignored`) runs the scripts with a list of jobs.
- **The player goes first**: while it plays, the window says so every 4 s (`usePlayingSignal` → `video/playing.rs`,
  a `playing-*.json` beside `heavy.lock`), and what draws behind awaits `turn.between()` before its next frame
  (`nyxs/lib/playerPriority.mjs`). The brake is `renderFrames`' `onFrameBuffer`, which Remotion awaits before the tab
  gets another frame; `renderMedia` has no such point. Reviews go on at one frame a second after 45 s of playback;
  a render never waits. Work nobody is waiting for runs in `inBackground` (`heavyLock.mjs`): it gives its turn up to
  any other job and is called again from the top. Only files in that folder, never folders: an update deletes them.
  What hurts most is a review's start (its page loads and builds its shaders): agloe played with 195 late frames in
  30 s over three starts, and 45 with them waiting (December 2026).
- **How many tabs a render opens counts the GPU process too** (`renderConcurrency` in `encoder.mjs`): all the tabs share
  one, and with 3D it took 4 to 17 GB, up and down at each change of scene. 240 frames of fake-toll at full size:
  58 s with two tabs (8.6 GB left free), 147 s with four (0 GB left, swapping). More tabs isn't faster. Drawing a
  half-size draft at its own size saved nothing (48.6 s against 50.9 s) and showed jagged edges: don't.
- **The player's page goes after 5 min out of sight** (`SLEEP_AFTER_MS` in `usePlayer.ts`) and comes back when the view
  does, when the document changes or when a tool asks for the live player.
- **The runtime's ffmpeg is cut down**: no `fps`, `pad`, `tile`, `volumedetect` filters, no `rawvideo` muxer
  (`ffmpeg -filters` lists what exists). `pan` wants `c0=0.5*c0`. Try a new command with
  `~/.nyxs/video-runtime/<hash>/node_modules/@remotion/compositor-win32-x64-msvc/ffmpeg.exe` before shipping it.

## What the agent can do (December 2026)

- **A new button, menu entry, key, drag or panel**: write the action once, as a shared function (`agentEdits`, a `*Edits.ts`, a
  `*Actions.ts`), and call it from both sides. Best of all a command of the registry (`commands.ts`; the window's and the tools'
  panels in `appCommands.ts`): the button calls `runVideoCommandHere("id", …)` and there is nothing else to do. Widen a tool that
  exists before adding one: each tool is in the model's context on every turn (93 of them, some 23,700 tokens on 2026-12-20), and
  a command isn't until it's listed.
- **The check that can't be forgotten** is `src/lib/video/__tests__/agentParity.test.ts`. It reads the code of `components/video` and
  `components/videoApp` and fails on anything that changes, starts or opens something and isn't in `agentParity.ts` with the agent's
  way: every `timelineActions.…`, `updateGesture` and `editProject` (the anonymous ones by file and in order: one more needs
  one more line), every function imported from `src/lib/video` whose name is a verb, the player's `actions.…` and each `invoke`. It also
  checks that the way exists (tool, action or field, command), and that pages, tabs, tools' panels and settings are all reachable.
  Never quiet it with `PLUMBING` for something a person does.
- **The check sees that a way exists, not that it does the same.** Two got past it and only showed live: `apply` saved
  `"motion.loop"` as a field nothing read and answered "set" (`withPaths` now puts paths in their object or refuses them), and the
  composition's `width`/`height` left every clip where the old frame had it, unlike the format menu (both are `changeFormat` now).
  So: a tool never keeps a field it doesn't know quietly, and two ways to one result go through one function. Ask a small model
  for it in the app in plain words and look at the document, not at its answer.
- **Only the user** (`USER_ONLY`): starting a recording, uploading, connecting accounts. The agent leaves them open. What deletes for
  good asks in the editor's dialog (`askVideoConfirm`). Another exception is the user's to decide.
- **What is on screen, the agent reads** (`tools/screen.ts`, in `snapshot` and `app.state`). State by its store's getter; words from
  the page itself: any visible `role="status"`, `"alert"` or `"dialog"` outside the chat. So **a notice or an error without its
  role doesn't exist for the agent**, nor for a screen reader, and the same test fails. `data-agent-knows` leaves one out that `snapshot`
  says already.
- **The window** registers itself in `windowShell.ts` (page, folder, Settings), as the editor in `registerEditorShell`: `lib/video`
  never imports `videoApp`.
- **Two copies drift.** Freezing a frame had three (one painted the captions into the picture) and detaching the sound two, until
  they were compared: now `holdFrame.ts` with `timelineOps.freezeFrame`, and `timelineOps.detachAudio`.

## Player traps (all met in December 2026)

- **A `<video>` that changes size must be drawn with the page** (`will-change: filter` in
  `player.tsx`). Windows' browser gives it a surface of its own on the graphics card and makes it
  again every 2 px: a slow zoom made 4 to 6 a second (0 with the rule), and each one stops the
  whole window until the card is done. A 4K project froze for 1 to 14 s, the editor and the
  player at once with no long task: the graphics process hung and its watchdog killed it, most
  likely for this, though it couldn't be made to hang on demand (`GpuWatchdogThread::DeliberatelyTerminateToRecoverFromHang` in the WebView2 folder's
  `Crashpad/reports`). The hang comes and goes, so count `ReallocateSwapChain` in a trace of the
  `gpu` category instead of waiting for it. `opacity: .999` doesn't help, and a real `filter`
  doubles the graphics process' work.
- **The play button shows what was asked, not what the page last said** (`wantPlaying` in `usePlayer.ts`): the page takes up to 2 s to
  confirm with a heavy video, and its `frame` with `playing: false` meanwhile isn't a pause. A press before `<Player>` mounts is kept.
- **A notice over the player goes in `PictureNotices`**, which is as big as the picture in every zoom: placed on the stage, it
  stuck out of a vertical video.
- A message sent right after the first `load` arrives before `<Player>` mounts: `player.tsx` keeps a pending
  seek/play and applies it when the handle comes (the compare curtain opened on frame 0 without it).
- A `<Sequence>` that leaves the frame unmounts; coming back mounts a new `<video>`, black until it decodes.
  Premount (1 s) covers playing forward; the In/Out loop passes `keepMounted` so clips inside the span stay.
- `CurveVideo` (speed curves in the player) is one `<video>` that changes `playbackRate` and seeks only on drift.
  Never start a seek while one is running during playback: on a long-GOP file each new seek cancelled the last
  and the clip stayed black.
- Long-GOP files (a keyframe every 8 s) take seconds to show after any jump back. Test with `-g 30` files.
- SVG `url(#…)` filters (tints) work on playing video in WebView2; soft-light doesn't change pure primaries.

## The smooth preview of the scenes (December 2026: fake-toll 7 pictures a second live, 30 with it)

- **Who does what**: Rust draws a scene clip as short MP4s (`scene_preview.rs`, `nyxs/scenePreview.mjs`); the contract is
  `src/lib/video/scenePreview.ts`. `scenePreviewFeed.ts` (app) asks 2.5 s after the last change, never while playing, and
  sends the player only what shows the scenes as they are now (`setScenePreviews`). A field that changes what a scene
  draws must be in its `signature`, or the player shows an old version until the next question.
- **What is drawn again after an edit** (`nyxs/lib/sceneCode.mjs`, `sceneStretches.mjs`): while a stretch is drawn,
  Chrome's coverage says which functions ran and the network which files it read. A stretch of an earlier version
  stays only if the code reachable from the scene, without the functions that never ran, has the same hash, and those
  files the same size and time. fake-toll: one shot changed, 1 to 3 stretches of 24; a light three shots share, 2; a
  comment, none; the word times or the shot list, all. What isn't known counts as changed: never loosen that.
  Each stretch has new tabs on purpose: in a tab that had drawn another, a cached function wouldn't show as run.
- **Traps met making them**: Remotion's `client.send` answers `{ value }`; webpack's export getters have the name of
  what they export and always run (`withoutGetters`); `-color_primaries` is lost unless `zscale` sets it on the frames;
  `cargo test --lib video::scene_preview_e2e -- --ignored` (with `NYXS_VIDEO_TOOLS_RUNTIME`) draws for real.
- **What it costs** (fake-toll, 54 s at 1440x2560, one tab, busy PC): first stretch ready in 40 s, all of it in 8 min
  46 s, 25 MB. After changing one shot, the rest was ready in 0.4 s.
- **In the player** (`engine/scenePreview.ts`, `previewVideo.ts`, `scenePreviewClip.tsx`): pictures are decoded by number
  with WebCodecs and drawn in the commit of Remotion's frame. Not a `<video>`: it has its own clock, so it drifts, and
  can't go backwards or jump exactly. Only `player.tsx` calls `startScenePreviews`; a test keeps renders without it.
- **Under the preview the scene stands still, mounted**: unmounting it freed 0.2 GB of 2.6 and coming back took 1.5 s
  instead of 0.2. Except one that hadn't finished loading when playback starts: that one goes, or it stutters for a second.
  It has its own `<Freeze>` clock already while paused, so pressing play doesn't render the whole scene again (200 ms).
- `data-nyxs-still` (engine → World: draw nothing) and `data-nyxs-drawing` (World → engine: this frame isn't drawn yet).
- **Remotion's `seekTo` pauses and plays again a frame later** while playing: `player.tsx` waits 100 ms before it takes
  a pause for one, or each jump woke the 3D scene (600 ms).
- `sceneDrawn` tells the app a paused scene has drawn its frame; the agent's capture waits for it, with the previews
  taken away (`realScenes`).

## 3D scenes in the player (December 2026, agloe: shots black for their whole 4 s, 20 fps)

- **One WebGL context for every `<World>`** (`kit3d/World.tsx` `previewRenderer`): each draws with the shared
  renderer and copies its picture to its own canvas. A renderer per world rebuilt every program, texture and sky
  at each cut. A render (`isRendering`) keeps a renderer per world.
- **A world on screen always draws**; only a premounted one (hidden, 2 s before its cut, `engine/Clip.tsx`) waits
  for its warm-up, and draws once, hidden, so the cut shows it at once.
- **Pictures from files stay on the card** in the editor (`keepPicturesInEditor`): R3F frees a material's
  textures on unmount. Copy a texture with `copyMap` (`kit3d/maps.ts`), never `clone()` + `needsUpdate`: three
  marks the shared picture as changed and sends it again.
- **Heavy shapes that come out the same are built once**: `builtOnce(key, build)` (`kit3d/built.ts`). Never use
  a function prop as an effect or memo dependency (scenes pass them inline: `RealGrass` `clear` laid out every
  blade at every frame); depend on what it means (`String(fn)`) and read the newest through a ref.
- **The kit, three, R3F and `@remotion/three` live in the prebuilt core** (`prebuild.mjs` `SHARED`), not in the
  scenes bundle: a scene edit swaps the scenes in place (`reloadScenes`, `rebuilt` with `scenesOnly`) and the page,
  its renderer and what it loaded stay. A page reload threw all of it away.
- **Measuring it**: the built-in browser draws nothing while the user looks at another chat. Serve the project
  with a copy of the runtime (`serve.mjs --project … --outdir <temp>`) and drive Edge with Playwright, always with
  `--mute-audio` and the player muted. Count draws, shader links and `texSubImage2D` per 250 ms and rAF stalls;
  a CDP CPU profile names the rest. Another session rendering (`review.mjs`) skews every number: wait for it.

## Shader transitions (December 2026)

- **A transition can be a program**: `transitionIn: { kind: "shader", program: "<id>" }`, its file at the project's
  `transitions/<id>.json` (pictures in `transitions/<id>/`). Plain data: GLSL passes, inputs (`from`, `to`, an
  earlier pass, a picture) and values on bezier curves. `engine/shaderTransition/program.ts` validates it and is
  byte-identical to `src/lib/video/transitionProgram.ts`.
- **Both clips hand their frames to one canvas** (`pair.ts`, by the id of the clip coming in), with
  `DrawnElsewhere.keepShown`: the clip still shows outside the transition. The clip coming in draws it. Wrap the
  clip for its whole life, never only during the transition, or the video mounts again and flashes.
- Only video and image clips have a picture to hand over; a text, a scene or a cutout crossfades (`cssOf`), and so
  does a program that can't load or compile.
- `transitions/` is published like `media/`: a junction in the render bundle (`bundle.mjs` `linkMedia`) and
  `/transitions/` in `serve.mjs`. Seen frame-exact in stills and in the served player.

## Putting a clip between others (December 2026)

- **`reorder.ts` (`insertClips`) is the only place that does it**: the drag over other clips and the agent's `move_clips`
  with `before`/`after` both come there, and a test compares what each leaves. A move to a free place is still
  `constrainMove` and carries nothing.
- **Nothing gets out of step without a word.** Texts and pictures go with the clip under them, detached sound and captions
  are cut where their clips part ways, and captions follow whoever speaks (under a voice-over they stay with it). What can't
  follow (it lies over the cut, its track is locked, there's no room) stays and is named in `ReorderNotice` and in the tool's
  answer. Music, and a text, picture or voice over 90 % of the track, stays without a word: it was never tied to one
  clip. Captions and a clip's own sound are always named, however long: one clip of captions for the whole video is usual.
- **The gap closes only on the clips' own track order**: coming from another track, the place they left stays empty, or
  everything tied to that track would move too.
- **A transition stays while some clip still touches before it**, shortened to what that one has; otherwise it goes, and it's said.
- **While it's held the document already has the new order** (one gesture, one undo, Escape leaves the same object): the
  others slide there (150 ms), and the held ones are drawn off their place with `--held-x`/`--held-y`, written on the lanes
  so that each pointer move draws no component.
- jsdom has no `scrollBy`, and the drag scrolls at the edges: stub it or nothing moves, with no error in the test itself.

## Keys

`src/lib/video/shortcuts.ts` is the one list: the panel draws it and handlers ask `shortcutAction`. The
timeline handles its own keys first; `VideoEditor.tsx` handles transport plus in/out/marker anywhere in the
editor. Symbols (`?`) ignore Shift, whatever the layout.

## Recording the user (December 2026)

- **Only a press of the user's starts it**; the agent's `record.open` opens the panel. `recorder.ts` is the one state (outside the
  panel, so it goes on in another tab), `recordCapture.ts` the browser's side, `video/recording.rs` the disk, `record/` the interface.
- **A microphone or a camera is only open while something on screen says so**: `RecordHost` keeps the red dot in sight (over the
  app when the editor isn't) and, when the editor goes, stops and saves. The level before recording needs the permission given.
- **One use of the microphone at a time**: everything opens it with `openMic` (`micAccess.ts`); the recorder with `yields`. When
  dictation or a call wants it, the recording is saved and lets go; while they have it, it doesn't start.
- **Where a voice goes** (`recordClock.ts`): the microphone opens before the video plays, and the place is worked out afterwards
  from three clocks: the samples' (the device says 10 ms, a real one took 17 to 24), the player's frames and how far behind them its
  videos really are (`nyxs/mediaLag.ts`, with `requestVideoFrameCallback`: `currentTime` runs ahead of the picture). Against the
  real player it falls -9 to +19 ms from what was seen; without the last one, up to 81.
- **The disk**: a piece a second in `video-recordings/<slug>/<id>/` (PCM for a voice, fragmented MP4 for a picture, readable even
  cut halfway); `finish` makes the project's file. It stops before the disk fills. They can't be made again, so they aren't in the
  cache: `kept.rs` takes them and the history along when the video is renamed, and keeps them 30 days when it's deleted.
- The Record button asks `isUserPress`: a script's press records nothing.
- The audio worklet is a file of its own (`?url&no-inline`): the CSP refuses a `data:` one, which is what Vite makes of a small file.
- **See it**: the harness with a fake microphone (`--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`), `&left=1`, `&space=low`.

**Pressed inside the player's page**, a key never reaches the window: the page sends it and `runPlayerKey`
(`playerKeys.ts`) runs the same functions, through `usePlayerKeys`. A handler of keys in the editor registers there
too. That page runs the project's code: only the keys of the list, only with the focus in it and after a real press
(`navigator.userActivation`), and never as a DOM event, which would reach the rest of the app.

## Testing

- The app's types: `npx tsc --noEmit -p tsconfig.app.json`. `-p .` checks nothing (the root config only has references).
- Logic: vitest next to the file (`src/lib/video/__tests__`). Engine and kit: `tsc -p tsconfig.json` in a folder
  that has the template and the runtime's `node_modules` (the template itself has none, so every package is
  "not found" there). It must report no errors at all: fix any you meet, old ones too.
- Live: skill `nyxs-live-testing`. A change under `src-tauri/` (resources included) restarts the dev app; a change in `src/lib/video` may reload the editor and empty undo and In/Out.
- Things that cost money (ElevenLabs "Record", voice, Opus behind "Ask Nyxs…"): open them, don't send.
- When a visible label or panel changes, update nyxs.dev's pictures (skill `nyxs-site-pictures`).
