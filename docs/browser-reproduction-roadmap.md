# Browser reproduction and project checks

Lascoria should let a developer show a browser problem once and follow the evidence from reproduction to delivery. The owning task is the entry point. Show the next useful action there and keep recording details, run history and setup available on demand.

Both milestones are included in the v0.9.0 candidate. Check a capability when its normal entry point works and it has focused regression coverage. Record native and live acceptance separately, with platform, revision, and actual result. Use synthetic data in committed evidence.

## Show Muse

- [x] **Show an interaction.** Open a dedicated local preview from a task, start recording explicitly and capture a short series of named button presses. Show the recording state and stop immediately on cancel, invalid navigation or expiry.
- [x] **Review what Muse will see.** Present the steps and let the developer remove irrelevant ones, describe the problem and confirm the expected visible result. Carry only those confirmed steps and text into the work. Skip typing, clipboard, screenshots and incidental browser activity in recording.
- [x] **Confirm the bug before changing it.** Replay the confirmed steps on the original revision in a fresh browser. Show the difference between an observed defect, an already passing check and a blocked run.
- [x] **Send the reproduction to Muse.** Use the existing task and isolated worktree flow, with the confirmed reproduction as context. Keep action approvals and the selected session's access mode intact.
- [x] **Verify the fix and compare.** Run the same check after the fix and show both outcomes beside the task, with the first failed step, observed revision and a clear rerun action.

## Project checks

- [x] **Save a working check for the project.** Promote a confirmed journey into a named, reusable check scoped to a project folder.
- [x] **Run one check across alternatives.** Choose proposals in Explore alternatives and compare the same check on each eligible revision without changing the active workspace.
- [x] **Find the first difference.** Open results from each attempt at the earliest step where outcomes differ, with stopped steps and assertion failures clearly distinguished.
- [x] **See which results need another run.** Keep a passing result attached to the revision it covered. Show which checks may be affected by a new change and why. Uncertain dependencies require a fresh check.
- [x] **Check the integrated result.** Run selected project checks in the integration worktree after combining changes. Show whether the result is ready for review in Project Mission and keep the individual receipts available.
- [x] **Hand a regression to its owner.** Create a reviewable handoff from a failure, with the owning task, relevant step, revision and reproduction attached.
- [x] **Export a portable test.** Preview and export a Playwright test from a compatible check, with stable selectors or actionable warnings when a step needs editing. Keep generated files outside the working tree until the user chooses a destination.
- [x] **Run checks again from later sessions.** Keep results and check versions accessible from the project even after the creating session ends. Preserve prior outcomes when the check definition changes.

## Implementation log

- 10 December 2026 · The first v0.8.1 implementation records named button presses, lets the developer remove them before replay, and saves a failed local observation when the developer prepares an isolated Muse session. The fix session can replay the saved check and retain its latest observation. A separate comparison mode reads the original and fix commits' static sites directly from Git, with one private browser per revision. Committed-site comparison is limited to folders that contain a committed index.html and fit the file and byte budgets. Running application servers still produce unverified observations.
- Focused development checks passed for the browser companion, recording and replay logic, the narrow-window recording-to-session path, persisted check identity, and Git snapshot reads. A real Chromium worker distinguished two synthetic immutable previews. A macOS QA build showed live preview, recording and expiry. Full native recording-to-Muse acceptance and Antigravity's completed review remain open.
- The narrow-window UI test found that resizing or scrolling the inspector discarded the reviewed recording. Recording now retains the link while its inspector is mounted. Closing the card or hiding the window still revokes it.
- The first full local run at `0e09e87` passed Rust static checks, 121 Node tests and 68 of 70 UI tests. The Linux-only full-disk test was skipped on macOS. The large-map and parallel-delivery failures were in existing paths. Focused reruns and final candidate CI are tracked separately.
- An isolated Chromium replay was also able to exercise the committed static fixture without reaching the extra loopback origin opened by the test. Static verification disables popups and workers for this scope. Dynamic test servers remain available as local observations.
- v0.9.0 implementation now includes a project-owned library, revision comparisons in Explore alternatives, direct integration rehearsal checks, current/changed preview status, reviewed handoff drafts, portable Playwright export and earlier-version receipts. The supervisor tests pin committed inputs, reject another project's session and distinguish uncommitted changes, changed previews and changed definitions. A focused React workflow exercises worktree selection, stale results and the preview-before-save export.

- Rust review found that the fix comparison could change while resolving the source and project Git directories. The supervisor now checks that proof again before saving. Five focused supervisor tests and strict Clippy passed after the fix.

- 11 December 2026 · Antigravity completed its first v0.9.0 review. Fixes preserve checks after unrelated project edits, validate repository roots and current fix proof, keep alternative receipts visible when an approach is dirty, and route integration handoffs only to contributing tasks. The review also led to bounded concurrent run state, one browser admission lock per desktop, one Git blob read for a snapshot, explicit status refresh, saved-check removal and stricter export checks.
- Focused Rust tests and strict Clippy passed. The focused browser UI workflow passed through replay, stale status, export and routing a failed integration check to the owning draft. The reviewed revisions still need exact-head native and full CI acceptance.

- Native macOS QA at `ae33477` saved the check from an isolated, live Muse repair. A third worktree reproduced the failure. Applying the repair made the old result stale, and a native rerun passed. The test exported through the native save dialog also passed against the repaired preview.
- Antigravity's follow-up identified failed-run slot retention, Git refresh overhead, hidden check polling and narrow-layout issues. Failed replay tickets now clear on error, Git resolves and checks folder objects in one read-only batch, the collapsed library defers refresh, and the result cards and controls allow narrower layouts. Promotion no longer requires the original session to exist if the retained fix and comparison can still prove the source.

- Debian arm64 QA on the Lima guest passed the native Chromium companion smoke and the clean replay smoke. This covered linking, thumbnail, focus, an approved click, delayed readiness and isolation from a second local origin. Native Linux workspace layout and live model use are separate checks.

- On macOS at `4cdd99c`, the native comparison ran the same checkout check against two independent committed worktrees, showed the missing result versus a pass, and identified the expected result as the first difference. Both results fit at normal and narrow widths in dark mode. QA also found and corrected keyboard focus return when dismissing Project Mission.
- Full local CI passed at the v0.8.1 candidate `8e668e6` with 121 Node passes, one Linux-only skip and 70 UI passes.

- On the Windows laptop at `4cdd99c`, the native app and loopback Muse echo session built and ran. Show Muse focused the linked Chrome window, captured one real press, displayed the selected step, reproduced the missing confirmation in a clean browser and opened the fix prompt. The replay isolation smoke also passed on that laptop.
- Follow-up hardening checks the verified fix worktree’s Git identity against the saved project folder and avoids reusing reaped Unix process IDs during cleanup. The project browser Rust regressions and strict Clippy passed.

- The v0.8.1 draft passed local CI at `8a5abdc` with 121 Node and 70 UI passes. Its native Mac trial at `202a254` used a check seeded from a real Chromium replay. The Windows trial separately verified direct recording. [Draft evidence](https://github.com/kabudu/lascoria/pull/51)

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

## Project Mission acceptance detail

- The isolated macOS build at `4cdd99c` assembled a committed checkout repair after live Muse ran both approach sessions. The saved browser check passed on the integration revision. A new synthetic integration commit made the receipt stale and the fresh failure produced a draft for the contributing task. The browser receipt complements the workspace test required for independent review.
- The Windows native app saved the passing comparison as a reusable project check. The native comparison and promotion controls were observed in dark mode, with the before and after cards also checked in light mode.
- The v0.9.0 local suite completed with 71 UI passes during the final hardening pass. It exercised the keyboard focus regression, integration handoff routing and revision freshness. Final-head validation is tracked separately.
- Antigravity's completed v0.8.1 follow-up found a default-port isolation gap, cancelled-request handling and two UI accessibility issues. Both candidates now include fixes and focused coverage. Retained manual replay receipts remain visible when previews are off.
