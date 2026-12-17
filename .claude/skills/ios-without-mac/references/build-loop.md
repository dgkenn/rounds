# The build loop in detail

Contents: tools/ci.sh · Lanes and commit tags · Reading reports · Waiting · macOS minute budget · Branches and pull requests · When CI doesn't trigger · Working locally instead of in the cloud

## tools/ci.sh

| Command | What it does | Exit codes |
|---|---|---|
| `lint` | YAML parses; purpose strings exist for frameworks the code uses; no generated files tracked; watch bundle ID prefix | 0 ok · 1 problems listed |
| `core-test` | `swift test` for `Core/` locally (toolchain, else Docker `swift:6.2`, else skips and relies on CI) | swift's exit code |
| `status` | Workflow runs for HEAD (skipped runs hidden) | 3 none yet |
| `wait [sec]` | Polls until HEAD's runs finish (default 540 s) | 0 green · 1 red · 2 still running · 3 nothing ran after 2 min |
| `report [lane]` | Prints `summary.md` from the `ci-reports` branch. Lanes: `ci` (this branch), `testflight`, `asc/status`, `asc/crashes`, `asc/feedback`, `asc/provision` | 3 no report |
| `fetch-report [lane]` | Extracts the whole report folder to `.ci-report/<lane>/` and lists files | 3 no report |
| `annotations` | Compiler errors attached to HEAD's failed ios-ci jobs. Use it when the report job itself failed | |
| `testflight` | Starts the TestFlight lane for HEAD | |
| `asc <cmd>` | Starts an App Store Connect lane: `status`, `crashes`, `feedback`, `provision` | |

Triggering: `testflight` and `asc` first try `workflow_dispatch` through `gh api`. If the session's GitHub token isn't allowed to dispatch, they push an empty marker commit (`[testflight]`, `[asc:crashes]`) that the workflow recognizes. Marker commits are harmless; squash them when merging if you like.

## Lanes and commit tags

The `ios-ci` workflow runs on every push that touches Swift, `project.yml`, `App/`, `Watch/`, `Core/` or the CI scripts.

| Tag in head commit message | Adds | Typical extra macOS time |
|---|---|---|
| (none) | Linux Core tests + macOS build of the iPhone app with the embedded watch app (simulator, unsigned) | build: 4–8 min |
| `[test]` | iOS unit tests on a simulator | +3–5 min |
| `[shots]` | Simulator screenshots, light and dark, app launched with `--demo` | +3–4 min |
| `[shots-watch]` | `[shots]` plus a watch simulator screenshot | +2 min |
| `[skip mac]` | Linux Core tests only (no macOS minutes) | 0 |

`testflight` (signed archive and upload) takes about 10–20 min of macOS time. `asc` runs on Linux and costs almost nothing.

Only the **head** commit's message counts. When pushing several commits at once, put the tag on the last one.

## Reading reports

- `summary.md` starts with `RESULT: PASS|FAIL`, the commit, the per-job results, then sections: Core errors, build errors (file:line, relative paths), failing tests, IPA inspection, first warnings, a screenshot list, and the Xcode version. Log tails appear only when no error lines could be extracted.
- If the report's commit isn't HEAD, `report` says so. CI is probably still running or was cancelled by a newer push (concurrency cancels older runs on the same branch).
- `fetch-report` gives you the files. View screenshots with the Read tool. They're JPEGs downscaled to 1400 px, cheap to look at, and you should actually look before claiming a UI change worked. Full logs are `apple/build.log`, `apple/test.log`, `testflight/archive.log`, `testflight/signing.log` and `testflight/upload.log`.
- The report branch holds only the latest report per lane plus a 50-line `history.md`. It's one orphan commit that's replaced each time, so it never bloats the repo. `git fetch origin ci-reports` is all you need.

## Waiting

- The Bash tool's foreground limit is 2 min by default and up to 10. `wait` defaults to 540 s and returns `2` if CI is still running. Call it again.
- For TestFlight (10–20 min), run `tools/ci.sh wait 1700` in the background and check back, or poll with short waits while doing other work.
- Don't spin on `wait` without reading the report when it returns 1. The report explains the failure; re-running won't.

## macOS minute budget

GitHub-hosted macOS runners are the scarce resource:
- **Public repos**: standard runners (including `macos-26`) are free.
- **Private repos on GitHub Free**: the monthly included Actions allowance is consumed roughly 10× faster by macOS than Linux. Expect on the order of 200 macOS minutes a month: roughly 25–40 plain builds, or 10 TestFlight uploads plus 15 builds. Check usage at github.com → Settings → Billing.

Spend it well:
1. Put logic in `Core` and iterate with `tools/ci.sh core-test` (free, seconds) before touching the macOS lane.
2. Batch related fixes into one push. Fix every error in a report before pushing again.
3. Use `[skip mac]` for Core-only or docs-only commits.
4. Use `[test]` and `[shots]` only when they answer a question you have.
5. When minutes run out, CI jobs fail to start with a billing or spending-limit message. Options: wait for the monthly reset, make the repo public, add a spending limit, or move macOS builds to Codemagic's free 500 M2 minutes (see alternatives.md).

## When Macs are scarce or a fix drags on (learned the hard way, Dec 2026)

A six-hour session taught these. Set them up before you need them.

**Runner shortages.** GitHub's hosted macOS arm64 pool can drop a large share of jobs with "The job was not acquired by Runner of type hosted even after multiple attempts" (seen for weeks in late 2026). Each drop costs ~15 minutes before it is reported.
- Ask for **as few Macs per push as possible**: build and unit tests in one job, not two.
- Fall back by attempt: `runs-on: ${{ github.run_attempt >= 2 && 'macos-15-intel' || 'macos-15' }}`. Intel Macs sit in a different pool. For simulator UI tests, which are flaky on Intel, alternate arm images instead (`macos-15` and `macos-26`).
- Re-run dropped jobs automatically with a small `workflow_run` workflow:
  - Match the annotations `not acquired by Runner|runner lost communication with the server`.
  - Back off 3 minutes per attempt.
  - Skip the re-run when a newer run exists on the branch. Re-running an old run cancels the newer one through the concurrency group.
  - Treat "already running" as success.
  - It runs from the **default branch's** copy of the workflow.
- **Never sit in a wait loop for hours.** If two attempts in a row are dropped, stop and change strategy.
- Install build tools from a **pinned release download**, not Homebrew. On Intel images Homebrew may compile XcodeGen from source and fail.

**Catch Swift compile errors on Linux first.**
- Add a seconds-long Linux job that the Mac jobs `need`. For example, a script that fails when one target declares the same top-level type name in two files. Duplicate `struct`s from parallel agents were the costliest error here.
- Anything Foundation-only can also be type-checked with a Linux Swift toolchain.

**A release gate, not "everything green".** Gate a release on the build, the unit tests and a short critical UI lane (~20 min). A full UI crawl runs alongside and does not block. Then merge, and ship to TestFlight with `workflow_dispatch` (no marker commit when a push has side effects).

**Iterating on UI test failures.**
- Give the UI workflow a `workflow_dispatch` input that runs only named tests (`-only-testing`): ~15 min instead of a 2-hour lane.
- Upload the full XCTest log as an artifact (`actions/upload-artifact`, short retention). Read it with `gh api .../actions/artifacts`; check first that the session can reach the blob host.
- Read check-run annotations for the failure list, errors only.

**XCUITest traps that looked like app bugs.**
- `app.swipeUp()` starts mid-screen. If a SwiftUI `DragGesture` sits there (a dial, a timeline), it swallows the swipe and the test "can't find" the next screen. Scroll with a drag along the right margin: `coordinate(withNormalizedOffset: (0.97, 0.78)).press(forDuration: 0.05, thenDragTo: (0.97, 0.30))`.
- `executionTimeAllowance` is read before the test body runs. Set it in `setUp` from the test name.
- Wait until the screen is still (the same elements at the same positions for ~1 s) before tapping something that is animating in.
- Start each test from a known state. A test that passes alone but fails in the full lane is reading state an earlier test left behind.

## Branches and pull requests from a cloud session

- Cloud sessions work on their own branch (usually `claude/…`). Push it; CI runs on every branch except `ci-reports` and `signing`.
- `gh pr create`, `gh pr view` and `gh issue` fail because the proxy blocks GraphQL. Use the session's built-in GitHub tools to open or update pull requests, or `gh api repos/{owner}/{repo}/pulls -f title=… -f head=… -f base=main`.
- TestFlight can ship from any branch. Ship from `main` only if the user wants a release discipline.
- Never push to `ci-reports` or `signing` by hand. The workflows own them.

## When CI doesn't trigger

`wait` returns 3, or `status` shows nothing:
1. Is HEAD pushed? (`git status -sb`)
2. Did the commit touch watched paths? Docs-only commits don't trigger `ios-ci` by design.
3. Is Actions enabled for the repo (Settings → Actions)? Were the workflow files actually pushed? (`git ls-files .github`)
4. Was the push of `.github/workflows` rejected earlier? See the error catalog.
5. Out of minutes or a spending limit? `status` may show runs that completed instantly with `failure`. Their annotations or the run page say why.

## Working locally instead of in the cloud

If you're running on the user's Windows PC (Remote Control, `CLAUDE_CODE_REMOTE` not `true`):
- `gh` is authenticated with the user's own token, so `gh run view --log-failed` and `gh run download` work too. `tools/ci.sh` still works the same.
- Git Bash runs `tools/ci.sh`. Docker Desktop, if installed, makes `core-test` work.
- With an iPhone plugged in over USB and xtool set up in WSL, you can also install debug builds directly. See alternatives.md. This is optional; TestFlight remains the path that works from anywhere.
