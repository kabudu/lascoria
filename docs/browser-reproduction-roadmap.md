# Browser reproduction and project checks

Lascoria should let a developer show a browser problem once and follow the evidence from reproduction to delivery. The owning task is the entry point. Show the next useful action there and keep recording details, run history and setup available on demand.

Target versions are planned. Check a capability when its normal entry point works and it has focused regression coverage. Record native and live acceptance separately, with platform, revision, and actual result. Use synthetic data in committed evidence.

## v0.8.1 · Show Muse

- [x] **Show an interaction.** Open a dedicated local preview from a task, start recording explicitly and capture a short series of named button presses. Show the recording state and stop immediately on cancel, invalid navigation or expiry.
- [x] **Review what Muse will see.** Present the steps and let the developer remove irrelevant ones, describe the problem and confirm the expected visible result. Carry only those confirmed steps and text into the work. Skip typing, clipboard, screenshots and incidental browser activity in recording.
- [x] **Confirm the bug before changing it.** Replay the confirmed steps on the original revision in a fresh browser. Show the difference between an observed defect, an already passing check and a blocked run.
- [x] **Send the reproduction to Muse.** Use the existing task and isolated worktree flow, with the confirmed reproduction as context. Keep action approvals and the selected session's access mode intact.
- [x] **Verify the fix and compare.** Run the same check after the fix and show both outcomes beside the task, with the first failed step, observed revision and a clear rerun action.

## v0.9.0 · Project checks

- [ ] **Save a working check for the project.** Promote a confirmed journey into a named, reusable check scoped to a project folder.
- [ ] **Run one check across alternatives.** Choose proposals in Explore alternatives and compare the same check on each eligible revision without changing the active workspace.
- [ ] **Find the first difference.** Open results from each attempt at the earliest step where outcomes differ, with stopped steps and assertion failures clearly distinguished.
- [ ] **See which results need another run.** Keep a passing result attached to the revision it covered. Show which checks may be affected by a new change and why. Uncertain dependencies require a fresh check.
- [ ] **Check the integrated result.** Run selected project checks in the integration worktree after combining changes. Show whether the result is ready for review in Project Mission and keep the individual receipts available.
- [ ] **Hand a regression to its owner.** Create a reviewable handoff from a failure, with the owning task, relevant step, revision and reproduction attached.
- [ ] **Export a portable test.** Preview and export a Playwright test from a compatible check, with stable selectors or actionable warnings when a step needs editing. Keep generated files outside the working tree until the user chooses a destination.
- [ ] **Run checks again from later sessions.** Keep results and check versions accessible from the project even after the creating session ends. Preserve prior outcomes when the check definition changes.

## Implementation log

- 10 December 2026 · The first v0.8.1 implementation records named button presses, lets the developer remove them before replay, and saves a failed local observation when the developer prepares an isolated Muse session. The fix session can replay the saved check and retain its latest observation. A separate comparison mode reads the original and fix commits' static sites directly from Git, with one private browser per revision. Committed-site comparison is limited to folders that contain a committed index.html and fit the file and byte budgets. Running application servers still produce unverified observations.
- Focused development checks passed for the browser companion, recording and replay logic, the narrow-window recording-to-session path, persisted check identity, and Git snapshot reads. A real Chromium worker distinguished two synthetic immutable previews. A macOS QA build showed live preview, recording and expiry; full native recording-to-Muse acceptance and Antigravity's completed review remain open.
- The narrow-window UI test found that resizing or scrolling the inspector discarded the reviewed recording. Recording now retains the link while its inspector is mounted. Closing the card or hiding the window still revokes it.
- The first full local run at `0e09e87` passed Rust static checks, 121 Node tests and 68 of 70 UI tests. The Linux-only full-disk test was skipped on macOS. The large-map and parallel-delivery failures were in existing paths; focused reruns and final candidate CI are tracked separately.
- An isolated Chromium replay was also able to exercise the committed static fixture without reaching the extra loopback origin opened by the test. Static verification disables popups and workers for this scope. Dynamic test servers remain available as local observations.

- 11 December 2026 · In the exact v0.8.1 macOS QA candidate at `202a254`, Muse Wonder repaired a synthetic checkout in an isolated task worktree. Native staging and commit succeeded. Lascoria replayed the saved check against both Git commits, reproduced the missing confirmation on the original and observed it on the fix. The check was seeded from an actual clean Chromium replay for this trial. The native capture of a user press is a separate acceptance step.
- The subsequent local run at `202a254` reproduced a stall in the existing long-running Muse saturation fixture. A separately run exact-head UI suite passed Show Muse and the large-map test. Parallel delivery reached a later existing wait while the native bridge was still checking the base.

- Antigravity identified leaks in browser-origin isolation, premature replay, failure on a burst of assets, and cleanup of a linked source session. The patch uses an explicit browser-wide origin boundary, waits for document readiness, dispatches resource decisions within a small queue and retains a reproduction while a fix session references it. Regression coverage includes a cold document, 48 concurrent asset requests, an unavailable button and blocked traffic to a second loopback server. The clean-browser smoke and the five availability tests passed on macOS using the pinned Muse executable.

- The native Windows v0.9.0 QA build at `4cdd99c` includes the v0.8.1 recording flow. A real button press in the linked Chrome window produced one recorded step. Clean replay reported the missing confirmation, and the review dialog showed the isolated fix prompt. This run used the local echo provider.
- Full local CI passed at `8e668e6` with 121 Node passes, one Linux-only skip, and 70 UI passes. The preview process and proxy shutdown follow-up passed strict desktop Clippy and both macOS Chromium worker smokes.

## Implementation boundaries

1. Extend the existing local preview worker, desktop companion and task inspector. Keep record and replay grants separate. Scope both to one tab and one local origin. Use typed records and small fixed limits across the Node and Rust boundary. A fresh page starts with a clean profile, and ambiguous targets stop replay without guessing.
2. Reuse the existing isolation and revision snapshot controls. Managed fixtures must have a user-approved launch configuration and a way to attest which build served the preview. Use an isolated directory and a per-run endpoint with a bounded lifetime. Report manually supplied servers as observations with an unverified build. Reject stale snapshots. No command is derived from a recorded step or model output.
3. Give recipes a versioned format and deterministic identity before persisting run receipts. Keep run status separate from the expected result and from model commentary. A cancelled run cannot later publish success. Keep a bounded history, preserve the selected evidence, and ensure retries cannot duplicate actions or receipts.
4. Introduce the comparison and integration views in the existing task and mission surfaces. Use the same recipe revision for all competing paths. Scope invalidation only where supported by declared paths and verified inputs, with a conservative outcome when dependencies are unknown.

## Acceptance checklist for each branch

- [ ] Browser fixtures cover a successful journey, intentionally broken result, ambiguous target, origin change, expiry, cancellation and a retry after failure. Verify retirement does not leave a browser, writer or build running.
- [ ] Rust formatting, Clippy and focused tests pass. Apply rust-best-practices to implementation and rust-review against the final diff and wire consumers.
- [ ] Native macOS and Windows visual sweep in light and dark mode, at normal and narrow widths. Exercise keyboard-only navigation, focus return, actionable errors and high-density task states. Run Linux acceptance where native coverage is available and record its scope explicitly.
- [ ] Live Muse acceptance in isolated state covers showing a bug, fixing it and comparing before and after. For v0.9.0 also cover competing fixes, integrated validation and invalidation after another change.
- [ ] Antigravity reviews correctness, security, performance, UI and UX. Resolve actionable findings and rerun the affected checks.
- [ ] Run repository CI and privacy checks on the reviewed head, record evidence in the draft PR, and verify the remote diff. Clean owned disposable artifacts after the run and preserve QA evidence.
