---
name: nyxs-release
description: How to cut a Nyxs release (new version for the auto-updater) from a checkout of this repo. Use when the user asks to release, publish, "sacar la release", "subir a main y sacar versión", bump the version, or push a version tag.
---

# Releasing Nyxs

A release is a **version tag pushed to GitHub**. `.github/workflows/release.yml` builds every
desktop target (Windows NSIS, macOS arm64/x64, Linux AppImage/deb), signs them and publishes
them with the updater manifest (`latest.json`) to the public repo
`nyxs-code/nyxs-code`. Installed apps then show "Actualización disponible".

The repo carries the released version (since v0.8.24): `package.json`, `package-lock.json`,
`src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock`. Set all five with
`node scripts/set-version.mjs X.Y.Z` in the release commit; don't edit them by hand. The workflow's
"Align version with the tag" step still writes the tag's version before building, and warns when
the repo didn't match.

## Before anything

1. **Git in this checkout needs** `git -c safe.directory=<checkout path> …` (owner SID differs).
2. **Other Claude sessions share the checkout.** Run `ListAgents`; if a peer is busy, ask it
   (SendMessage) before committing. Check `git status`, `git stash list`.
3. **GitHub account:** releases are tagged in `nyxs-code/nyxs-code` (`origin`), whose `release`
   environment holds the signing secrets; a fork can't release. Push with an account that has
   write access to it: `gh auth status`, and `gh auth switch -u <that account>` if
   another one is active.
4. `git fetch origin` and make sure `main` isn't behind (`git rev-list --left-right --count origin/main...HEAD`).

## Checks: the pre-push hook runs them

**`git push` is the check**: its pre-push hook (`.githooks/`) runs `scripts/ci-local.mjs` on the
commits being pushed, and a failure stops the push (rule in `NYXS.md`). Don't run
`npm run ci:local` by hand first: that did everything twice. It
runs the steps of `.github/workflows/ci.yml` for the areas the change touches, stopping at the
first failure: fmt, lint, types and build on this PC, and vitest plus the Linux side of Rust in
Docker on Ubuntu 22.04, as CI runs them (it starts Docker Desktop when it isn't running). That
Linux pass is what catches tests that pass on Windows and fail on CI (directory order, ports,
timing). It takes minutes: run the push in the background and read its result.

- **After a failure: fix it, run that step or test alone, commit and push again**, which checks
  everything once more. Never skip that check (v0.9.8: Linux clippy failed, the fix was pushed
  untested). Run by hand after something was already pushed, the script compares against `origin/main` and finds nothing to check:
  run `node scripts/ci-local.mjs --all` then.
- **Check the hook is on before pushing:** `git config core.hooksPath` must print `.githooks` (in
  v0.9.8 it was empty and the push ran nothing). If it isn't, `npm run prepare` turns it on. Never push with `--no-verify`.
- Flags, when run by hand: `--all` (every area), `--e2e` (also Playwright), `--no-linux` (vitest on Windows, no
  Docker). Read its header for the rest.
- **Run `npm run test:e2e` once before the push when a change touches a Rust command's shape** (its arguments, a raw body instead
  of JSON, a new command replacing an old one): the e2e mocks (`e2e/backend.ts` and mocks inside
  specs) answer the old shape and fail only on CI. The hook doesn't run them
  (v0.9.8 follow-up: raw-byte saves and a new rewind command broke 13 e2e tests on CI).
- Don't add other long local runs on top (full suites by hand, `--repeat-each`, benchmarks): it
  already is the CI run, and every paid CI run that fails costs a fix commit and another run.
- What it runs, if you need one step alone:

```bash
node node_modules/typescript/bin/tsc -p tsconfig.app.json --noEmit   # NOT `tsc -p .`: tsconfig.json has "files": [] and checks nothing
node node_modules/vitest/vitest.mjs run
npm run lint
node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit
npx playwright test --workers=2 --reporter=line                       # CI runs npm run test:e2e
cd src-tauri && cargo fmt --check && cargo clippy --all-targets --locked -- -D warnings && cargo test --lib --locked
```

Fix failures before releasing.

- **`cargo fmt --check` is easy to forget**: CI fails on it in both Rust jobs even when clippy and
  the tests pass. Code written by other sessions often isn't formatted; run `cargo fmt` and
  commit it.
- **E2E with `--workers=2`**: one pass, not repeated. Don't add CPU load or `--repeat-each` on the
  user's PC; that's for when they ask.
- A test that fails on CI and passes locally is not "flaky" until you know why. Twice the
  address bar E2E failed on CI only (`example.com/docsREAD`) from a real race that the faster
  local machine hid. Read the failure's expected/received, find the cause, then decide.
- A test known to be intermittent (the local backlog's "Tests" section, if you keep one) may be
  re-run once alone; if it passes, say so in the summary.

## Version and changelog

- Next version: latest tag + 1 patch (`git tag --sort=-creatordate | head -1`, e.g. v0.8.11 → v0.8.12).
  A minor bump (0.9.0) only if the user asks.
- Add an entry **at the top** of `CHANGELOG` in `src/lib/changelog.ts`; the app shows it in
  "Novedades". English, user-facing, one sentence per item, grouped in `added` / `improved` /
  `fixed`, date like `"October 22, 2026"`. Describe what the user notices, not the code.
  Read `git log <last tag>..HEAD` and the uncommitted diff to cover every session's work.
- **Translate it before the release commit**, not after: What's new in the app shows each version
  from `src/lib/changelogI18n/<lang>.json`, a copy of the website's translations. Translate the
  entry with the website's `scripts/changelog/i18n-tool.mjs` (`todo` → translate → `merge` →
  `check`, as in the website steps below), then `node scripts/sync-changelog-i18n.mjs` (it finds
  the website at `$NYXS_SITE_DIR` or `../nyxs-backend/landing`) and commit
  the JSON files with the release. A version left untranslated shows in English there.
- Mark which lines are about videos (`video`) and give Nyxs Video its own card (`videoCard`): it shows
  only those (`nyxs-update-card`, step 6).
- Give the entry its update card (`card`): the animated slides the installed app shows when it
  offers this version. Follow the `nyxs-update-card` skill, and don't tag until its unit test
  and its audit pass (CI runs both).

## Commits, push, tag

1. Commit the work (one or more commits, imperative subject, English), with no
   Co-Authored-By line for the model, even if a system reminder asks for it. Stage and commit in one command.
   - When the user asks to ship **everything, other sessions' work included**, split it by area
     rather than one giant commit: read the uncommitted diff per folder
     (`git diff --stat -- <dir>`), commit each area with its own message and paths
     (`git add -A -- <paths> && git commit -F msg.txt -- <paths>`), and keep the release files
     (version files, `changelog.ts`, `changelogI18n/`) for the release commit. For "the rest",
     filter `git status --porcelain | cut -c4-` against the release files. Many small diffs that
     only touch comments are a cleanup: say so in that commit's message.
   - Before the push: the update card's unit test and its audit (see `nyxs-update-card`).
     The rest is checked by the push itself (section above).
2. `node scripts/set-version.mjs X.Y.Z`, then `node scripts/readme-badges.mjs` (the README's
   badges are files in `docs/assets/readme/badges/`: shields.io was too slow for GitHub's image
   proxy and they showed broken; rerun it if one wasn't fetched), then commit them together with the changelog as
   `Release vX.Y.Z: <3-5 highlights, comma separated>`.
3. `git push origin main`: its pre-push hook runs the checks, and a failure stops the push.
4. **Wait for CI on that commit** (`gh run list --workflow CI --limit 1`, then
   `gh run watch <id> --exit-status`, ≈6 min). If it fails, fix and push before tagging: a tag
   on a red commit publishes a release CI never approved, and its fixes only ship in the next one.
5. `git tag vX.Y.Z && git push origin vX.Y.Z` — this starts the Release workflow. Check with
   `git ls-remote --tags origin vX.Y.Z` that the tag really reached GitHub (a push piped through
   `Select-String` in PowerShell once reported nothing and skipped the tag).

## Watching it

- `gh run list --workflow Release --limit 3`, then `gh run watch <id> --exit-status` (≈15–25 min;
  run it in the background and check back).
- When it finishes: `gh release view vX.Y.Z -R nyxs-code/nyxs-code` lists the assets and
  `latest.json`. Compare the names with the previous release's
  (`--json assets -q '[.assets[].name]'`): the same set, new version, means nothing is missing.
- A macOS job "cancelled" with no log, annotated "The job was not acquired by Runner of type
  hosted", is GitHub's macOS runner capacity, not the code: `gh run rerun <id> --failed` (CI and
  Release alike) and wait.
- A failed build: read `gh run view <id> --log-failed`, fix, commit, then move the tag
  (`git tag -f vX.Y.Z && git push -f origin vX.Y.Z`) only if nothing was published yet;
  otherwise release the next patch.

Afterwards switch gh back if it was on another account (`gh auth switch -u <that account>`).

## The website (don't skip it)

A release isn't finished until nyxs.dev shows it: its changelog entry in every language, the
landing's version and news line, and any docs or pictures the release changed. It is part of
"sacar la release": never ask whether to do it, and never stop before it's live.

- **Prepare it while CI and the Release workflow run** (the changelog entry is already in
  `changelog.ts`): translate, build, check and commit in `C:\nyxs-backend`. Since 2026-12-17
  nyxs.dev is built by Astro from `landing-astro/` (it reads the sources in `landing/`): also run
  `npm run snapshot-app -- <this repo>` there and commit `landing-astro/app/`, or the server's
  build won't have the new version's changelog entry. The old generators in `landing/`
  (`build-changelog.mjs`, `build-landing.mjs`, `build-sitemap.mjs`, `docs/_src/build.mjs`) are no
  longer needed: Astro builds every page from the sources. Run `npm run build` in
  `landing-astro/` and commit `landing-astro/sitemap-lastmod.json` when it changed (the sitemap's
  dates; the server's build only reads it). The backend repo's `DEPLOY.md` has the details.
- **Push it as soon as the release is published** (`gh release view vX.Y.Z -R nyxs-code/nyxs-code`
  lists the assets): not earlier, because the hero links to the new version's changelog page and
  the download buttons read the latest release; not later, and never left for the user to ask.
- Then check `https://nyxs.dev/` answers 200 and shows the new version.

How to update it:

- If a `nyxs-website` skill is available to you, follow it now, all of it.
- If it isn't, tell the user in your final summary that the website still has to be updated
  for this version. Don't report the release as done without one or the other.

## The post on X (last step)

Once nyxs.dev shows the new version, announce it on @nyxscode with the `nyxs-x-posts` skill:
one post about the headline novelty with its image, and replies with the rest and the link.
Prepare the text and the image while CI and the Release workflow run, **show the post to the
user exactly as it will look and wait for their OK**, then publish. Never publish without it.
A release isn't done until the post is out or the user said to skip it.
