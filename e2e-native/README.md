# Native end-to-end tests

`e2e/` runs the frontend in a browser against a simulated Tauri backend. These tests drive the
**real app** instead (the Rust commands, the capabilities ACL, the PowerShell host, the
window's WebView2) over WebDriver, so they catch what the simulated suite can't: a command whose
signature changed, a capability that blocks a call, a shell host that doesn't answer.

```sh
npm run test:e2e-native              # builds the test app, then runs
npm run test:e2e-native -- --no-build
```

Windows and Linux only (tauri-driver has no macOS support).

## What it needs

- `tauri-driver`: `cargo install tauri-driver --locked`.
- Windows: `msedgedriver` for the installed WebView2 runtime's exact version. `drivers.mjs`
  downloads it into `e2e-native/.drivers/` the first time.
- Linux: `WebKitWebDriver` (package `webkit2gtk-driver`) and a display (`xvfb-run`).

## How it stays away from your data

- `build.mjs` builds a separate app: the frontend into `dist-e2e/` with the backend pointed at
  the local test server (`VITE_NYXS_API_BASE`), and a debug `app.exe` in `src-tauri/target-e2e/`
  with its own identifier (`com.nyxs.desktop.e2e`, a second guard) and no installer. A running
  `tauri dev` or the installed Nyxs are never touched.
- `run.ts` starts it with `NYXS_DATA_DIR` set to a fresh temp folder (`src-tauri/src/test_data_dir.rs`).
  The app then keeps `~/.nyxs`, its WebView2 profile and its secrets (a `secrets.json` instead of
  the OS keychain) in that folder, shows no OS notifications and registers no global shortcut.
  With `NYXS_DATA_DIR` set and the installed app's identifier, the app refuses to start.
- The window never covers your screen or takes focus: the test build creates it hidden, and the
  app moves it off every monitor and shows it without activating it
  (`test_data_dir::move_window_off_screen`).
- The model and the Nyxs backend routes (`/api/me`, `/api/title`) are `fakeServer.ts` on
  `127.0.0.1:47731`, answering from a script like `FakeModel` in `e2e/fixtures.ts`.
- Only the processes the run started are stopped, by handle; the temp folder is deleted
  (`NYXS_E2E_NATIVE_KEEP=1` keeps it, `NYXS_E2E_NATIVE_VERBOSE=1` shows the drivers' output).

## What it covers

1. The app starts signed in (a test session token; `/api/me` is the fake server) with a temp
   project open and the scripted model as a custom OpenAI-compatible provider.
2. A turn that runs a real command through the PowerShell host (Bash tool), reads and edits a
   file on disk, each asking first in the permission card.
3. The Files panel reading the edited file back from disk.

The edited file is a `.txt` on purpose: after editing code the agent runs formatters and asks a
language server for diagnostics, which a fresh profile would install and start on the spot (a
varying wait, over the network). Those aren't covered here.

A failed check saves `failure.png` and `failure.txt` (the window's text) next to the run's data,
which is kept. A run takes about a minute once built; the first build in `target-e2e` takes
several.

## Error reports

`node e2e-native/reports.ts [--no-build]` (Windows): stops the app's main thread from outside for 2.5 s
and checks what reaches the service (how long, where the thread was, what the app was doing), then
stops it for good, kills the app and checks that the next start tells of it. About two minutes.

## The microphone

`node e2e-native/mic.ts [--no-build]` (Windows): starts the app with the microphone already refused in
its WebView2 profile and checks that pressing dictation asks the user again. The question is WebView2's
own window, which WebDriver can't press, so answering it is checked by hand.

## The agent's browser

`node e2e-native/browser.ts [--no-build]` (Windows): opens a page with a frame of another site in the
built-in browser and uses it as the agent's tools do (read, type, click, console, requests, code, a
profile, another screen), through WebView2's DevTools protocol. Run it after a change to
`src-tauri/src/preview_*.rs`: the Rust tests only cover their logic. The same code drives the browser of
a cloud computer, which has its own test in Rust (`headless_browser`, ignored elsewhere) and in
nyxs-backend (`cloud-runner/pc/test/nyxs.test.mjs`).

## Scheduled tasks and saves

`node e2e-native/routines.ts [--no-build] [--only <text>]`: a run given to a page that reloads
before starting it, one that comes due during a reload, a folder that's gone (its notice), two
copies of the app on the same data, one of them with no model, a window closed with a save waiting
and opened again, and a run with the window hidden. Tasks run on the minute, so it takes about
fifteen. `NYXS_E2E_NATIVE_HIDDEN_MIN=6` keeps the window hidden that long before the last one (a
browser slows a hidden page's timers down after five), and `NYXS_E2E_NATIVE_SHOTS=<folder>` keeps
the picture of the notice there. `--only` runs the checks whose name has that text. The tray, the OS
notifications and waking the PC from sleep aren't covered: test runs turn the first two off.

## The cloud computer

`node e2e-native/cloud.ts [--no-build]` (Windows, Docker): the app against the real Nyxs cloud on
this PC (`cloudStack.ts`: the server, its runner, Postgres, MinIO and the computers' image). Build
the images first in nyxs-backend: `cloud-runner/pc/build.sh`, then `node cloud-runner/pc/e2e.mjs`.
It checks that only the user wakes the computer, that it sleeps with the window open and a page
reloading by itself, that a restart of the server loses no output, and that it comes back whole
from the archive. About twenty minutes, most of them waiting. It refuses to start next to another
runner's computers, and the session it signs in with is made up: the keychain isn't touched.

### To try it by hand

`node e2e-native/try-cloud.ts [--two] [--sleep <minutes>] [--build]` (Windows, Docker, the same images):
the same local cloud with the app on screen, signed in to a made-up account, in Spanish and with a
public example repository open. `--two` opens two computers of that account side by side, "Trabajo" and
"Casa". It stays until its windows are closed.

It is made to be used with real accounts (Claude Code, GitHub, a provider's key) and to leave nothing:

- Everything the app writes is in `%TEMP%\nyxs-try-cloud-*`: its data, its secrets (a `secrets.json`,
  not the keychain), the window's profile and the temporary files. The installed Nyxs, the agents'
  accounts of this PC and the keys in its environment aren't read. Git can use a GitHub sign-in this PC
  already has, and never asks for one.
- What the app starts (a terminal, an agent) ends with its window (`visibleApp.ps1`).
- A sign-in opens the user's own browser, with the accounts already signed in there: pressing "Connect"
  can give the test app a real token at once. Don't press it in an automated check.
- A process of its own cleans at the end: the folder, the containers, the volumes and the networks. It
  does it too when the run is cut or its console closed. What it couldn't (the PC turned off, Docker
  closed) is taken away by the next run, or by `--clean`.

The permissions given to Claude and GitHub go on in those accounts until they are taken away there.

## CI

Not in CI yet: the job would build the whole app (about 15–20 minutes on a runner) and depends on
the runner's WebView2 version for msedgedriver. Locally it's been run on Windows; Linux needs
`webkit2gtk-driver` and `xvfb-run` and hasn't been tried.
