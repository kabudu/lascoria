# Living Architecture and Continuous Intelligence

Goal: understand the effect of a change, shape a Muse request and review its outcome without leaving the constellation. Keep Work as the default. No background model calls, automatic edits or new grants.

## v0.10.0

- [ ] A1. Switch Work / Architecture, discover grouped source modules, services and imports by session folder. Navigate to editor, zoom, refresh incrementally and mark partial scans.
- [ ] A2. Select multiple components and preview a scoped, editable Muse draft. Never auto-send.
- [ ] A3. Overlay live changes, owners, related tests and invalidation using session and revision evidence.
- [ ] A4. Preview downstream impact with bounded cycle-safe traversal and evidence labels.
- [ ] A5. Detect competing work before edits, offer links to coordinate or isolate.
- [ ] A6. Pin/exclude files and decisions, estimate context, deduplicate and reuse by project.
- [ ] A7. Explicitly save, edit and remove component decisions. Keep notes local until selected.
- [ ] A8. Browse historical snapshots, owners and validation read-only. Distinguish working copy and commit.
- [ ] A9. Ask scoped questions with source references, highlight answers linked to valid files.
- [ ] A10. Inspect proposed changes and remaining risk in context, return to existing delivery gates.

## v0.11.0

- [ ] I1. Derive bounded local risk observations on revision change. Explain evidence and uncertainty.
- [ ] I2. Compare comparable check results, distinguish regression from stale or absent evidence.
- [ ] I3. Surface cross-session interference and handoff opportunities with direct navigation.
- [ ] I4. Group, dismiss and reopen on changed evidence. No idle polling while hidden. Preserve existing approval priority.

## Gates for each version

- [ ] Synthetic Git and three-session workflow, stale scope, cancellation, restart and partial results.
- [ ] Rust correctness, input trust, containment, prompt injection and retention review. Measure large repository latency, memory, idle CPU and contention.
- [ ] Inspect narrow/wide, light/dark, keyboard, long labels, loading, error, empty and populated views. Validate isolated native macOS, Windows and Linux, live Muse and review findings.
- [ ] Update release inventory, progress, changelog and compatibility. Run scripts/ci-local.sh on final head and record PR evidence. Publication separate.

### Initial implementation checkpoint

- [x] Session-scoped tracked source list, changed flags and inferred relative imports. One concurrent scan, 512 files, 8 MiB source budget. A1 still needs spatial layout, services and incremental refresh.
- [x] Cycle-safe reverse traversal, source line references, editable question and explicit append to existing draft. A2/A4 need full integration and acceptance.
- [x] Two focused supervisor tests, TypeScript and two mocked Playwright flows (640 and 1440 CSS pixels) passed locally. Native, dark mode, large repositories, genuine Muse and cross-session checks remain open.

### Map and memory checkpoint

- [x] Focus a file and follow incoming or outgoing inferred links, page through crowded neighbourhoods, zoom on desktop, browse package folders and preserve selection on refresh.
- [x] Reuse parsed references when source bytes, path and tracked inventory match. Retain only one bounded generation of hashes and resolved links. The scan still reads files to detect changes. JS/TS relative imports and Rust module declarations are heuristics. Package folders do not establish service ownership.
- [x] Save up to 12 pins and 32 file decisions per project folder or standalone session. Explicitly include notes in drafts. Reject stale saves. Purge standalone memory with removed sessions.
- [x] Four mocked browser flows passed at 480, 640, 1024 and 1440 pixels, including two dark-theme accessibility scans. Fixed clipped controls and excessive graph width. Five focused Rust tests, strict supervisor Clippy and TypeScript passed.
- [ ] Verify activity-triggered refresh, isolated worktree overlap navigation, editor and delivery navigation with genuine sessions. All native and broader acceptance gates remain open.

Compatibility: the desktop checks the architecture capability. The supervisor resolves architecture/read, architecture/memory and architecture/save through the selected session and project revision. The existing local presentation store includes saved context in backups. A changed project folder path uses a different context. Closing the map discards unsaved selections and edits.

### Revision and answer checkpoint

- [x] Read up to 20 recent first-parent commits without checkout. Show Git author, changed files still present, links and recent checks for matching file fingerprints. Reject arbitrary revision expressions. A real two-commit fixture preserved HEAD and uncommitted edits.
- [x] Distinguish missing, unverified, stale, incomplete, running, passed and failed checks. Inspect up to 32 folder runs in the latest 512 journal records. Checks describe the observed files, never the external environment or a release decision.
- [x] Label Dockerfile folders as service candidates. Related tests are inferred from imports and filenames, never asserted coverage. Trace exact backtick path and line references from the selected task's latest completed Muse answer within the scanned range. A citation does not verify an explanation.
- [x] All 122 supervisor tests passed locally. The 600-file debug fixture produced 512 nodes and a 206,447-byte partial map. Three scans during the concurrent suite took 1.14, 1.14 and 0.41 seconds. Strict Clippy, TypeScript and four mocked viewport flows passed. Inspected history and fixed compressed file rows, with row geometry assertions.
- [ ] Complete native and live checks, including task provenance, three concurrent sessions and revision transitions. The component fixture does not measure production CPU, memory or end-to-end latency. Historical author is Git metadata, not agent identity.

### Three-session and native checkpoint

- [x] Verified the development runtime against the stable channel. Muse SDK 1.4.28 and CLI 1.4.28-R10562.1 match the pinned schema. Check both again before each release candidate. Keep active hosts on their original build.
- [x] macOS and Linux ARM64 with the real CLI, SDK and a controlled local provider: three isolated sessions in a two-folder project, two editing the same path. Verified isolation, saved context across worktrees, stale project and revision rejection, stale validation after another edit, and read-only history. The fixture creates the sessions sequentially and keeps all three open.
- [x] macOS development WebKit window: opened Architecture from the command palette, selected the overlapping file, confirmed the stale-check cue and read-only history with Git author and matching-check state. The test window used a prestarted supervisor and omitted setup resources. It does not validate installation or subscription sign-in.
- [x] Linux ARM64 ran seven architecture tests. The debug dense fixture returned 512 nodes within 206,447 bytes, taking 172, 88 and 121 ms across three samples. These are component measurements.
- [x] Focused Rust tests cover new branches without commits and hints for untouched worktrees sharing repository identity. Hints are separate from actual overlaps and have independent count and byte limits.
- [ ] Finish native UI coverage and validate the latest changes. The first full macOS suite missed the navigation latency target during concurrent compilation and timed out on delivery and mission checks. Reproduce under isolated load before drawing conclusions.

### Pre-edit coordination and Linux UI

- [x] Show separate labels for actual overlap and work elsewhere, scoped to the same local Git repository. Keep active and unrelated folders separate. A read-only scan can suggest reviewing another session, never assigns authorship to a turn, and never starts a turn.
- [x] Four viewport tests cover saved context, draft focus, and an explicit isolated-session review before sending. The map listens for workspace command transitions, not log output. A narrow map stacks its controls.
- [x] Linux ARM64 WebKit under Xvfb: entered Architecture by keyboard, selected a file, resized the window from 1440 to 820 pixels, inspected overlap and stale validation, and appended the prompt without sending. The subsequent Rust build passed eight map/coordination tests and the three-session regression with a clean third worktree.
- [ ] Recheck native composer visibility, the wide project title, the plus glyph and singular labels after fixes. Validate on Windows. Windows QA now stages the same SDK text retention fix as production, verifies both files extracted from the Node archive, and includes the same architecture fixture.
- [ ] Initial full run at 0c7329e had 71/76 UI tests passing. Navigation exceeded the 100 ms p95 target in a separate run too. Retain the target, check the cost of closed inspector controls and rerun on the final candidate.

### Runtime and interaction checks

- [x] Rechecked both stable channels. The app stages SDK 1.4.28 with installer build 1.4.28-R10562.1. Runtime provenance records the schema and patched SDK digest. Rejected a wrong installed SDK, runtime version and installer schema in the packaging test. No upgrade of active hosts.
- [x] The packaged development worker passed the three-session controlled-provider workflow. Eight architecture and coordination Rust tests, supervisor Clippy with warnings denied, TypeScript and four browser layouts passed. Matching commit receipts are scoped to the session, folder and full hash.
- [x] Avoid building hidden relationship options on navigation. The 40-selection synthetic benchmark measured 80.6 ms p95 after the change, down from 189.9 ms in the previous run. The target remains below 100 ms. Repeat in the full suite.

### Continuous Intelligence implementation checkpoint

- [x] Derive observations from the latest 100 receipts, bounded overlap and handoff summaries and a selected-session map. Group by command, folder and session. A successful unrelated command cannot clear a failing check. Separate inconsistent outcomes on identical files from possible regressions.
- [x] Coalesce changes for 900 ms, scan project folders sequentially, ignore streamed output and suppress automatic work while hidden, waiting on a decision or viewing Architecture. Do not trigger model turns or notifications. Discard results for an obsolete selection. Keep only suggestion text and destinations after scanning.
- [x] Put suggestions after the existing Attention queue without changing approval counts. Open via the palette, dismiss for the current connection or restore. Compare checks opens the two matching records. View impact goes to the affected folder. Disambiguate sessions with matching names.
- [x] Six unit checks. The 480 px dark and 1440 px light Playwright flows exercised hidden windows, no idle rescan, dismissal, changed revision, refresh failure, accessibility and opening both checks. Long target names now truncate inside the action with a full accessible name.
- [ ] Recheck the final command grouping and repeated session names in the app. Exercise multi-session handoff and overlap navigation, failure recovery, priority, stale folder identities, and resource limits. Complete full CI, security and native acceptance before marking I1-I4 verified.

### Native evidence and follow-up review

- [x] macOS ARM64 controlled provider, three simultaneous isolated worktrees with matching session labels. WebKit showed the stale check and overlap separately. View impact opened the affected project folder. Selecting the shared file showed the same session suffix as Sessions, and the peer action opened the intended session with File overlap expanded. The prior build displayed the prefix instead.
- [x] The three-session integration fixture ran a Git check, edited the file, reproduced a failure and restored the passing result. Verified the exact pair of receipts, disappearance of the suggestion and no additional provider requests. A separate browser test navigated to matching-named sessions for both overlap and dependent-task handoff.
- [x] Nine focused Rust tests include local object identity. Fingerprint inventory now disables lazy Git retrieval and replacement objects to match Architecture. The project map only signals possible impact and cannot certify a commit for delivery.
- [x] Repeated seven focused browser checks after the heading and resize fixes. Linux native WebKit confirmed both actions but repeated the app name in a matching project folder. Removed the duplicate. Confirm against final native builds.
- [ ] Repeat full CI including the three-session fixture against the packaged runtime on each platform.

### Stacked branch review

- [x] TypeScript, seven local derivation tests and seven focused Playwright checks passed on the updated base. Reviewed both light and dark layouts after moving Dismiss. The receipt list now catches a slower operation finishing after a newer one. Removed folders do not receive suggestions.
- [x] The stable SDK (1.4.28) and CLI (1.4.28-R10562.1) match the previous release and both upcoming branches. Recheck the npm and installer channels at candidate time without changing active hosts.
- [ ] Complete final native and full-suite acceptance on each reviewed revision.

### Full-run review and native findings

- [x] At 4cc9922 the runtime (3), Tauri (24) and supervisor (122) suites passed. Node passed 125 tests, skipping one Linux-only disk fixture. The 1,536-tool saturation test recovered the gap and final reply. Navigation p95 was 70.1 ms. Playwright passed 72 of 76, so this revision did not clear CI.
- [x] macOS and Linux ARM64 WebKit with a local provider: chose an overlapping file, reviewed the stale-check warning and added a draft to the selected session. The matching session suffix and link to the other worktree were confirmed in the stacked build. Linux showed the toolbar clear of the title at wide and narrow sizes. The zoom symbol and singular label rendered.
- [ ] Retest the inspector after expanding from a narrow window. It persisted a temporary position and the composer could sit below the fold. Recheck consistent session suffixes, including in the base build.
- [ ] Recheck comparison reads, the refreshed branch and staged index, and Project Mission. One comparison hit the concurrency cap. Two assertions ran while Git was still loading. The mission reached the draft step before the three-minute test deadline. Preserve that deadline and the navigation target.

### Focused recovery checks

- [x] After the fixes, four map layouts passed, including full composer visibility and a resize from 1024 to 1440 px. Added a check for an untouched inspector following the right edge. Nine focused Rust checks including local-only fingerprint identity, Clippy with warnings denied and TypeScript passed.
- [x] Selective staging, three-session parallel delivery and Project Mission passed in the focused run. The comparison test then passed with a single in-flight UI read, saved note, supervisor restart, verified proof and final integration. The form remains visible during a save. These focused runs do not replace full CI.
- [ ] Repeat native resize, final CI and platform acceptance with the latest changes.
