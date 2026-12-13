# Living Architecture and Continuous Intelligence

Goal: understand the effect of a change, shape a Muse request and review its outcome without leaving the constellation. Keep Work as the default. No background model calls, automatic edits or new grants.

## v0.10.0

- [x] A1. Switch Work / Architecture, discover grouped source modules, services and imports by session folder. Navigate to editor, zoom, refresh incrementally and mark partial scans.
- [x] A2. Select multiple components and preview a scoped, editable Muse draft. Never auto-send.
- [x] A3. Overlay live changes, owners, related tests and invalidation using session and revision evidence.
- [x] A4. Preview downstream impact with bounded cycle-safe traversal and evidence labels.
- [x] A5. Detect competing work before edits, offer links to coordinate or isolate.
- [x] A6. Pin/exclude files and decisions, estimate context, deduplicate and reuse by project.
- [x] A7. Explicitly save, edit and remove component decisions. Keep notes local until selected.
- [x] A8. Browse historical snapshots, owners and validation read-only. Distinguish working copy and commit.
- [x] A9. Ask scoped questions with source references, highlight answers linked to valid files.
- [x] A10. Inspect proposed changes and remaining risk in context, return to existing delivery gates.

## v0.11.0

- [x] I1. Derive bounded local risk observations on revision change. Explain evidence and uncertainty.
- [x] I2. Compare comparable check results, distinguish regression from stale or absent evidence.
- [x] I3. Surface cross-session interference and handoff opportunities with direct navigation.
- [x] I4. Group, dismiss and reopen on changed evidence. No idle polling while hidden. Preserve existing approval priority.

## Gates for each version

- [x] Synthetic Git and three-session workflow, stale scope, cancellation, restart and partial results.
- [x] Rust correctness, input trust, containment, prompt injection and retention review. Measure large repository latency, memory, idle CPU and contention.
- [x] Inspect narrow/wide, light/dark, keyboard, long labels, loading, error, empty and populated views. Validate isolated native macOS, Windows and Linux, live Muse and review findings.
- [x] Update release inventory, progress, changelog and compatibility. Record exact revision checks on the draft PRs. Publication separate.

### Initial implementation checkpoint

- [x] Session-scoped tracked source list, changed flags and inferred relative imports. One concurrent scan, 512 files, 8 MiB source budget. A1 still needs spatial layout, services and incremental refresh.
- [x] Cycle-safe reverse traversal, source line references, editable question and explicit append to existing draft. A2/A4 need full integration and acceptance.
- [x] Two focused supervisor tests, TypeScript and two mocked Playwright flows (640 and 1440 CSS pixels) passed locally. Native, dark mode, large repositories, genuine Muse and cross-session checks remain open.

### Map and memory checkpoint

- [x] Focus a file and follow incoming or outgoing inferred links, page through crowded neighbourhoods, zoom on desktop, browse package folders and preserve selection on refresh.
- [x] Reuse parsed references when source bytes, path and tracked inventory match. Retain only one bounded generation of hashes and resolved links. The scan still reads files to detect changes. JS/TS relative imports and Rust module declarations are heuristics. Package folders do not establish service ownership.
- [x] Save up to 12 pins and 32 file decisions per project folder or standalone session. Explicitly include notes in drafts. Reject stale saves. Purge standalone memory with removed sessions.
- [x] Four mocked browser flows passed at 480, 640, 1024 and 1440 pixels, including two dark-theme accessibility scans. Fixed clipped controls and excessive graph width. Five focused Rust tests, strict supervisor Clippy and TypeScript passed.
- [x] Verify activity refresh and the editor request in the UI fixture. Verify worktree overlap and navigation back to Workspace with controlled sessions. The editor test checks the command and arguments without launching an external editor.

Compatibility: the desktop checks the architecture capability. The supervisor resolves architecture/read, architecture/memory and architecture/save through the selected session and project revision. The existing local presentation store includes saved context in backups. A changed project folder path uses a different context. Closing the map discards unsaved selections and edits.

### Revision and answer checkpoint

- [x] Read up to 20 recent first-parent commits without checkout. Show Git author, changed files still present, links and recent checks for matching file fingerprints. Reject arbitrary revision expressions. A real two-commit fixture preserved HEAD and uncommitted edits.
- [x] Distinguish missing, unverified, stale, incomplete, running, passed and failed checks. Inspect up to 32 folder runs in the latest 512 journal records. Checks describe the observed files, never the external environment or a release decision.
- [x] Label Dockerfile folders as service candidates. Related tests are inferred from imports and filenames, never asserted coverage. Trace exact backtick path and line references from the selected task's latest completed Muse answer within the scanned range. A citation does not verify an explanation.
- [x] All 122 supervisor tests passed locally. The 600-file debug fixture produced 512 nodes and a 206,447-byte partial map. Three scans during the concurrent suite took 1.14, 1.14 and 0.41 seconds. Strict Clippy, TypeScript and four mocked viewport flows passed. Inspected history and fixed compressed file rows, with row geometry assertions.
- [x] Complete native and live checks, including task provenance, three concurrent sessions and revision transitions. The component fixture does not measure production CPU, memory or end-to-end latency. Historical author is Git metadata, not agent identity.

### Three-session and native checkpoint

- [x] Verified the development runtime against the stable channel. Muse SDK 1.4.28 and CLI 1.4.28-R10562.1 match the pinned schema. Check both again before each release candidate. Keep active hosts on their original build.
- [x] macOS and Linux ARM64 with the real CLI, SDK and a controlled local provider: three isolated sessions in a two-folder project, two editing the same path. Verified isolation, saved context across worktrees, stale project and revision rejection, stale validation after another edit, and read-only history. The fixture creates the sessions sequentially and keeps all three open.
- [x] macOS development WebKit window: opened Architecture from the command palette, selected the overlapping file, confirmed the stale-check cue and read-only history with Git author and matching-check state. The test window used a prestarted supervisor and omitted setup resources. It does not validate installation or subscription sign-in.
- [x] Linux ARM64 ran seven architecture tests. The debug dense fixture returned 512 nodes within 206,447 bytes, taking 172, 88 and 121 ms across three samples. These are component measurements.
- [x] Focused Rust tests cover new branches without commits and hints for untouched worktrees sharing repository identity. Hints are separate from actual overlaps and have independent count and byte limits.
- [x] Repeat native UI coverage and focused checks below. The first full macOS suite missed the navigation latency target during concurrent compilation and timed out on delivery and mission checks. Reproduce under isolated load before drawing conclusions.

### Pre-edit coordination and Linux UI

- [x] Show separate labels for actual overlap and work elsewhere, scoped to the same local Git repository. Keep active and unrelated folders separate. A read-only scan can suggest reviewing another session, never assigns authorship to a turn, and never starts a turn.
- [x] Four viewport tests cover saved context, draft focus, and an explicit isolated-session review before sending. The map listens for workspace command transitions, not log output. A narrow map stacks its controls.
- [x] Linux ARM64 WebKit under Xvfb: entered Architecture by keyboard, selected a file, resized the window from 1440 to 820 pixels, inspected overlap and stale validation, and appended the prompt without sending. The subsequent Rust build passed eight map/coordination tests and the three-session regression with a clean third worktree.
- [x] Recheck native composer visibility, the wide project title, the plus glyph and singular labels after fixes. Validate on Windows. Windows QA now stages the same SDK text retention fix as production, verifies both files extracted from the Node archive, and includes the same architecture fixture.
- [x] Initial full run at 0c7329e had 71/76 UI tests passing. Navigation exceeded the 100 ms p95 target in a separate run too. Retain the target, check the cost of closed inspector controls and rerun on the final candidate.

### Runtime and interaction checks

- [x] Rechecked both stable channels. The app stages SDK 1.4.28 with installer build 1.4.28-R10562.1. Runtime provenance records the schema and patched SDK digest. Rejected a wrong installed SDK, runtime version and installer schema in the packaging test. No upgrade of active hosts.
- [x] The packaged development worker passed the three-session controlled-provider workflow. Eight architecture and coordination Rust tests, supervisor Clippy with warnings denied, TypeScript and four browser layouts passed. Matching commit receipts are scoped to the session, folder and full hash.
- [x] Avoid building hidden relationship options on navigation. The 40-selection synthetic benchmark measured 80.6 ms p95 after the change, down from 189.9 ms in the previous run. The target remains below 100 ms. Repeat in the full suite.

### Workspace insights review

- [x] Linux WebKit at 19d3582 showed both suggestions after the three reviews, distinct session suffixes and one folder label per action. Followed View impact to the correct folder at 820 px and returned to Workspace at 1440 px. Windows x64 passed the extended three-session test, including check regression and recovery. WebView2 opened the second matching session from Compare after recovery. Other windows obscured part of the left side during Windows inspection.
- [x] Measured 500 synthetic derivations with 512 nodes, 100 receipts, 64 handoffs and 32 overlaps. The 95th percentile was 1.004 ms. This excludes Git, UI rendering and host costs. Reviewed scan cancellation, hidden-window behaviour, receipt comparisons, dismissal bounds and destinations. No additional provider requests were observed in the recovery fixture.
- [x] Separate feature coverage from exact revision CI in the PR checklist.

### Continuous Intelligence implementation checkpoint

- [x] Derive observations from the latest 100 receipts, bounded overlap and handoff summaries and a selected-session map. Group by command, folder and session. A successful unrelated command cannot clear a failing check. Separate inconsistent outcomes on identical files from possible regressions.
- [x] Coalesce changes for 900 ms, scan project folders sequentially, ignore streamed output and suppress automatic work while hidden, waiting on a decision or viewing Architecture. Do not trigger model turns or notifications. Discard results for an obsolete selection. Keep only suggestion text and destinations after scanning.
- [x] Put suggestions after the existing Attention queue without changing approval counts. Open via the palette, dismiss for the current connection or restore. Compare checks opens the two matching records. View impact goes to the affected folder. Disambiguate sessions with matching names.
- [x] Six unit checks. The 480 px dark and 1440 px light Playwright flows exercised hidden windows, no idle rescan, dismissal, changed revision, refresh failure, accessibility and opening both checks. Long target names now truncate inside the action with a full accessible name.
- [x] Review command grouping and repeated names, overlap navigation, recovery, handoff priority, stale folders and resource limits. See native and focused results below.

### Native evidence and follow-up review

- [x] macOS ARM64 controlled provider, three simultaneous isolated worktrees with matching session labels. WebKit showed the stale check and overlap separately. View impact opened the affected project folder. Selecting the shared file showed the same session suffix as Sessions, and the peer action opened the intended session with File overlap expanded. The prior build displayed the prefix instead.
- [x] The three-session integration fixture ran a Git check, edited the file, reproduced a failure and restored the passing result. Verified the exact pair of receipts, disappearance of the suggestion and no additional provider requests. A separate browser test navigated to matching-named sessions for both overlap and dependent-task handoff.
- [x] Nine focused Rust tests include local object identity. Fingerprint inventory now disables lazy Git retrieval and replacement objects to match Architecture. The project map only signals possible impact and cannot certify a commit for delivery.
- [x] Repeated seven focused browser checks after the heading and resize fixes. Linux native WebKit confirmed both actions but repeated the app name in a matching project folder. Removed the duplicate. Confirm against final native builds.
- [x] The packaged three-session fixture passed on all three platforms at df9de31. Track subsequent revisions on the PR.

### Stacked branch review

- [x] TypeScript, seven local derivation tests and seven focused Playwright checks passed on the updated base. Reviewed both light and dark layouts after moving Dismiss. The receipt list now catches a slower operation finishing after a newer one. Removed folders do not receive suggestions.
- [x] The stable SDK (1.4.28) and CLI (1.4.28-R10562.1) match the previous release and both upcoming branches. Recheck the npm and installer channels at candidate time without changing active hosts.
- [x] Recorded native observations separately from full-suite results. See the PR for current results.

### Full-run review and native findings

- [x] At 4cc9922 the runtime (3), Tauri (24) and supervisor (122) suites passed. Node passed 125 tests, skipping one Linux-only disk fixture. The 1,536-tool saturation test recovered the gap and final reply. Navigation p95 was 70.1 ms. Playwright passed 72 of 76, so this revision did not clear CI.
- [x] macOS and Linux ARM64 WebKit with a local provider: chose an overlapping file, reviewed the stale-check warning and added a draft to the selected session. The matching session suffix and link to the other worktree were confirmed in the stacked build. Linux showed the toolbar clear of the title at wide and narrow sizes. The zoom symbol and singular label rendered.
- [x] Retest the inspector after expanding from a narrow window. It persisted a temporary position and the composer could sit below the fold. Recheck consistent session suffixes, including in the base build.
- [x] Recheck comparison reads, the refreshed branch and staged index, and Project Mission. One comparison hit the concurrency cap. Two assertions ran while Git was still loading. The mission reached the draft step before the three-minute test deadline. Preserve that deadline and the navigation target.

### Focused recovery checks

- [x] After the fixes, four map layouts passed, including full composer visibility and a resize from 1024 to 1440 px. Added a check for an untouched inspector following the right edge. Nine focused Rust checks including local-only fingerprint identity, Clippy with warnings denied and TypeScript passed.
- [x] Selective staging, three-session parallel delivery and Project Mission passed in the focused run. The comparison test then passed with a single in-flight UI read, saved note, supervisor restart, verified proof and final integration. The form remains visible during a save. These focused runs do not replace full CI.
- [x] Repeat native resize and platform workflow checks. Final revision checks are tracked below.

### Live turn and resize regression

- [x] A macOS ARM64 subscription turn on the staged SDK and supervisor returned the expected value and both correct source citations for an isolated two-file repository. The worktree remained clean. This exercised the prompt format with facts supplied in the question, not autonomous file discovery. The first harness expected the wrong receipt status. The repeat waited for completion after the accepted receipt.
- [x] Linux ARM64 native WebKit, controlled provider. The inspector returned to the right edge on expansion. Shrinking again hid the focused field. A resize observer now follows the focused composer only when it would be clipped. Verified the complete composer and Start turn at 820 x 740, 1440 x 950 and 820 x 740 again. Confirmed session suffix, stale validation and another worktree's overlap. TypeScript and four Playwright sizes passed.
- [x] Three-session packaged layout passed locally on macOS. Added the same controlled-provider fixture to native CI after packaging on all three operating systems.
- [x] Local CI at f1278da passed 124 Node tests and skipped the Linux-only disk test. The saturated stream was still connected with 24 provider requests when the 180 s batch deadline expired. The UI suite did not run. Repeat without concurrent QA builds. Keep the saturation workload and deadline intact.
- [x] Investigate variable idle CPU in Linux VM trials. In a 15 s debug sample with three sessions the supervisor used 0.2% of one core, desktop and WebKit 1.4% combined, broker under 0.1%. Those processes used about 343 MiB combined proportional memory. The three Muse hosts added about 386 MiB and 32% of a core. The earlier stacked trial had higher host CPU. These short samples under build load are not a release baseline.


### Cross-platform workflow review

- [x] Both the Linux and Windows native windows used the same controlled three-session scenario. Windows x64 passed the base fixture in 29 s. WebView2 showed stale validation, expanded the matching worktree when the file was selected and focused an unsent editable draft. The debug window used an existing QA supervisor and lacked the bundled setup helper. Hosted packaging passed on all three platforms at e709613.
- [x] At e709613 the full local run passed 150 Rust tests and 125 Node tests with one platform skip. Saturation recovered in 147 s. Comparison, parallel delivery, staging, navigation and Project Mission passed. The runner stopped after 74 of 76 browser tests, so this is partial evidence.
- [x] Two activity tests and five Playwright flows passed. Removed folders disappear from cached peer links. A decision conflict removes included notes, preserves unsaved text and allows reload and review. Covered editing, deletion, multiple selections, loading, failed refresh, empty and partial maps, retry and cancelling without touching the existing draft.
- [x] Reviewed the session and folder identity checks, Git filter and local-object restrictions, bounded reads, saved-context limits and literal citation matching. Untrusted file names and notes remain data in a visible draft. Inclusion remains a user choice. The model can still misinterpret untrusted content.
- [x] In separate 60 s Linux ARM64 debug samples the three Muse hosts used 30% of one core with the stacked desktop and 26.6% without. With WebKit, the supervisor and desktop processes including WebKit used 2.23% and about 294 MiB proportional memory combined. The broker and Muse hosts are additional. This comparison isolates the persistent host cost, not a production budget.
- [x] Restart the isolated supervisor with three sessions. Pins, decisions and passing validation survived without another provider call.
- [x] At c54350d, 75 of 77 Playwright checks passed. Navigation took 104.5 ms p95 and a delayed delivery refresh could scroll away from a commit form. Reuse the sorted attention queue, index visible nodes and skip unused group traversal. Reveal Delivery only after a successful commit. Focused staging, delivery and navigation passed with 42.8 ms p95 across 40 selections. The budget remains 100 ms.
- [x] Five architecture browser checks passed, including the editor request, activity-driven refresh with selection retained and partial results.
- [x] At 8013d3d all 77 browser tests passed locally. The stacked run at df9de31 exposed a launch race in three real-bridge tests. Treat absent turns and transcript items as pending during startup. Never infer a completed handoff from missing history. Eleven focused browser tests and seven insight tests passed after the fix with unchanged timeouts.
- [x] Keep push review open through superseding status reads for the same destination. A forced refresh test passed twice with the reviewed branch absent on the remote until confirmation. The keyboard check now waits for the action to be enabled.
- [x] Living Architecture passed full local CI and all three hosted jobs at 046f49a. See [#55](https://github.com/kabudu/lascoria/pull/55) for rerun details. Track release validation separately.
