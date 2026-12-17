# v0.13.0 Living Workspace

A developer returns to a workspace, finds the most important decision across independent projects, understands the code and its history, then coordinates and verifies a change without granting one project access to another.

## Delivery plan

Build in vertical slices. First exercise source inspection and draft creation on the existing Architecture surface. Then add project knowledge and context selection, workspace navigation and awareness, and finally cross-project mission admission and resource limits. Reuse the existing inspector, inbox, command palette, delivery flow and scoped Muse sessions. Keep idle work quiet. No new permanent panel, background inference, automatic instruction edits or new provider.

The supervisor owns persistence, authority, revision checks and dispatch. Use bounded SQLite records and conditional writes. Resolve session, project and folder on the supervisor for each operation. Read only supported tracked source through contained file handles. Keep raw source transient. Treat repository content as untrusted data. The UI projects relationships, selections and recommendations. The SDK worker remains the only path for Muse requests. Context must be previewable and editable, with cross-project data excluded by default.

Test with two independent projects plus a third unrelated project. Include a shared dependency, a stale decision, a repeated instruction, a failed validation followed by a pass, an interrupted task and a second session changing the same record. Exercise permission changes and restart between planning and launch. Compare against v0.12.0 using identical fixtures and runtime. Check an item only after exercising its behaviour. Record partial evidence separately.

## Acceptance checklist

### Knowledge
- [x] 01 Project memory persists conventions, constraints and implementation context across sessions.
- [x] 02 Repeated developer instructions yield opt-in project or global preferences with dismissal.
- [x] 03 Decision history retains rationale, revisions and rejected alternatives.
- [x] 04 Recognise repeated failures and link to a verified recovery or an unsuccessful attempt.
- [x] 05 Edit, pin, expire, forget and export memories, flag stale and conflicting entries.

### Coordination
- [x] 06 Show live project groups and open the correct constellation.
- [x] 07 Tie independent project missions to one outcome and coordinate gated starts.
- [x] 08 Save directed dependencies, reject cycles and recover after project removal.
- [x] 09 Prioritise and navigate cross-project approvals, questions, failures and blockers.
- [x] 10 Enforce shared concurrent execution, model usage and run budgets across projects.

### Spatial navigation
- [x] 11 Navigate by zoom through workspace, project, work and source detail.
- [x] 12 Compact active constellations with current activity and attention.
- [x] 13 Switch dependency, knowledge, ownership, change and risk overlays.
- [x] 14 Save and restore view, selection, scale and panels.
- [x] 15 Back and forward preserve locations and handle stale targets.

### Context
- [x] 16 Rank relevant files, decisions, earlier tasks and fixes with reasons.
- [x] 17 Preview and remove individual recommendations before drafting.
- [x] 18 Bound additional context and surface estimated tokens separately from provider usage.
- [x] 19 Deduplicate and exclude superseded context before composing.
- [x] 20 Open a fresh session with an editable summary linked to prior evidence.

### Awareness
- [x] 21 Show material changes since last visit, suppress empty summaries.
- [x] 22 Trace impact to dependent projects with supporting evidence.
- [x] 23 Surface implementation drift against saved constraints and distinguish uncertainty.
- [x] 24 Recommend the next intervention with rationale and dismissal.
- [x] 25 Navigate a bounded timeline of changes, decisions, failures and recoveries.

### Source
- [x] 26 Read syntax-highlighted tracked source on the canvas with safe size limits.
- [x] 27 Jump to definitions and references with explicit coverage limits.
- [x] 28 Open connected files side by side and explain the link.
- [x] 29 Select lines to explain, investigate, refactor or test in a reviewed Muse draft.
- [x] 30 Preview the impact of proposed changes across components before acceptance.

### Trust
- [x] 31 Show source, time and applicable revision for each memory.
- [x] 32 Verify isolation between projects including revoked grants and stale requests.
- [x] 33 Export selected knowledge as reviewable Markdown for repository guidance.
- [x] 34 Disable individual intelligence features globally and within a project.
- [x] 35 Inspect storage, index activity, stale knowledge and reclaim disposable data.

## Review and validation

- [x] Isolated end-to-end workflow including restart, denied access, stale revisions and live Muse.
- [x] Light and dark, compact and wide, keyboard, zoom, reduced motion, loading, error and empty states. Review actual screenshots.
- [ ] Native macOS, Windows and Linux acceptance.
- [x] Security review of authority, content handling, retention, concurrency and replay.
- [x] Performance comparison with matched workloads, including latency, idle CPU, memory, disk and context costs.
- [x] Antigravity Neon review, findings resolved and retested.
- [ ] Repository checks, local CI and hosted CI at reviewed head. Draft PR only.

## Evidence and dependency refresh

- 06 to 10, 12 and 24. Tested one shared outcome with two independent missions and controlled Muse. A dependent start was refused before acceptance, refused again after changing accepted files and allowed after restoring them. Neither the private decision nor upstream brief was sent downstream. Shared limits cover mission task starts, including bounds across individual run resets. Manual conversation, planning and alternative trials are outside that counter. Tokens gate subsequent launches based on observed usage. In-flight tasks can exceed a threshold. Eleven Rust mission checks passed including simultaneous candidates, missing usage, cycles, removal and permission changes. Three overview fixtures passed at 480, 850 and 1440 px, with light and dark screenshots, switch and heading geometry, keyboard-accessible navigation, failure prioritisation and deferral. Approval and question coverage in the overview remains open.
- Windows CI on 91042e9 passed preview, replay and both lint steps but reported an incomplete Git overlap scan. Extended the Windows per-command allowance to six seconds within the existing total deadline and added test-only failure diagnostics. The focused overlap test passed locally. Windows rerun pending.

- 04, 16, 17, 20 and 30. The controlled workflow observed two failures followed by a stable pass on changed files. The UI labels correlation without claiming causation. Separate fixtures excluded unrelated, duplicate and unstable results. Five browser checks passed with dependency paths, inclusion/removal of linked context, visible token estimate, editable new-session prompt and the original isolated-session flow. Bounds and stale-context tests remain in progress.

- 01 to 03, 05, 31 and 33. The Rust supervisor uses Mnemara Core 0.6.0 for local term ranking with SQLite as the single storage layer. Seven Rust tests cover edits, revision history (four previous versions), stale and conflicting records, expiry, explicit global preferences, revoked folder access and deletion. A controlled three-session Muse 1.5.0 test confirmed cross-session recall, sibling folder isolation, stale write rejection and forgetting without model calls. Browser fixtures exercised review and dismissal of repeated instructions, explicit preference confirmation, pinning, source selection, Markdown preview and forgetting in light and dark layouts at 480, 640, 1024 and 1440 px. Native clipboard and live acceptance remain open.
- First Neon static review covered source, canvas locations, memory and the browser worker. Fixed stale conflicts, source scroll jumps, repeated link searches, unstable action spacing, duplicate view submission, pipe termination and URL guards. Controlled macOS browser preview and clean replay passed. A Windows hosted preview startup timeout is under investigation. Final full review remains open.

- 14 and 15. Four browser checks passed including saving a view across reload and navigating back and forward in standalone and project sessions. Stale target coverage remains open.

- 26 to 29. The supervisor and controlled three-session Muse test verified tracked source against the map digest, stale project and file rejection and worktree isolation. Five Architecture browser tests passed, including four layouts, both themes, connected source, symbol matches, accessibility and selection to draft. Text matching covers open files and is labelled as approximate. Source is limited to 64 KiB per file. Native review remains open.
- [ ] Upgrade stable Muse CLI and SDK together. Verify fingerprint, staging, relay, controlled and live sessions.
- [ ] Refresh Rust, Node, Cargo and npm dependencies, audit provenance and validate all platforms.
- Stable pins checked 17 December. The isolated vendor build 1.5.0-R11039.1 matched SDK 1.5.0 and its schema. Twelve controlled tests passed including permissions, relay trust, replay, peer identity and linked preview. The packaged text compaction patch still matches upstream bytes and passes its test. Rust 1.100.1 and Node 26.15.1 LTS passed both lint commands. Windows x64 cross-checks passed for supervisor and desktop. The dependency audit covered 840 crates and reported only previously reviewed warnings and no npm vulnerabilities. This is not native or live provider acceptance.

- 18, 19, 23 and 25. Controlled tests cover duplicate draft references, the 4,000-character context and 16,000-character composer limits, fresh-session references and escaped Markdown. Playwright verified timeline navigation to a decision and exclusion after a watched file changed. Estimates use four characters per token and are distinct from reported usage.
- 32, 34 and 35. The three-session fixture removed a project folder with sessions open. Map, source, recall, saved decisions and writes were refused on the stale revision. Rust tests exercised repointed folders, concurrent settings edits and clearing visit data. Playwright checked global and local controls, comparison removal, and hidden activity. For 21 the developer marks the initial review. Each subsequent opening of memory compares with the previous visit and advances the marker, while nested sections and overlays leave it unchanged. A Playwright regression exercised changed and empty summaries on consecutive visits.

- 13. Switched through all five map overlays, traced the highlighted file and verified selection persisted at four widths. Ownership denotes observed edits, not repository maintainership. Risk reports possible impacts and missing validation.

- 09, 11, 15 and 22. Tested project zoom, session task navigation and opening the correct source map at three widths. A question and approval with identical IDs resolved to different sessions. The next item advanced to a failure and then a blocked prerequisite. The controlled provider test verified that only acceptance IDs and counts accompany links. A three-project Rust test traced transitive dependants. Archived session bookmarks became unavailable and remained removable.
- Neon reviewed linked mission scheduling. A shared slot lost before dispatch now results in a wait and a fresh scheduling decision. The ambiguous dispatch path still retires the driver. Rust tests exercise sibling receipts and delayed token counts. Further recovery and permission review remains open.
- Windows CI reached the permission lifecycle test and reported an unknown first launch. The earlier assertion omitted the underlying error. Added failure diagnostics and bounded extra Windows host startup time without retrying requests or changing command deadlines. Windows retest pending.


### Memory review

- [x] Compare local ranking with and without pins. In a synthetic set of 12 queries with 24 competing notes, plain term counts ranked the intended note first 6 times. Both Mnemara and a term-count tie-break favouring pins ranked it first 12 times when all intended notes were pinned. With equal trust Mnemara ranked it first twice. All methods found all 12 within the first three. This small, ambiguous fixture tests pin behaviour, not general relevance. Keep selection and preview explicit. No automatic insertion.
- [x] Exercise a 512-file comparison above the request size limit, reject stale and client-supplied inventories, and keep comparison changes independent from note edits. Seven focused Rust tests passed on macOS. All four controlled Linux architecture tests passed with supervisor-side inventory lookup.
- [x] Five focused browser tests passed at 480, 640, 1024 and 1440 px including failed-save draft preservation at both extremes and partial comparisons at 1440 px. The four macOS architecture integration tests passed. Native visual recheck remains open.
- The interim local CI run completed all 84 UI tests before the memory form changes. Hosted macOS passed on 3669f39. Windows reported an unknown outcome during initial session creation and Ubuntu timed out on blank browser discovery. Recheck after the bounded startup changes. Local permission lifecycle and simulated stalled browser recovery passed. No approved action is retried.

### Native and live review at 7137637

- [x] Live Muse subscription with three synthetic isolated projects and read-only sessions. One turn returned 42 and cited shared.ts:1 from the reviewed context. The same path had a different value in the other projects. Cross-project note lookup returned no entries, a mismatched source fingerprint was rejected, and the outcome linked only the two selected projects. First run stopped on a session start assertion after login, before a turn. A controlled preflight and fresh subscription run passed. The initial failure was not diagnosed.
- [x] Linux ARM64 native WebKit, wide and compact. Confirmed project zoom, task navigation, source map, Knowledge overlay, comparison marker, Find alignment, source-backed recall, preview, and clipboard contents in an isolated display.
- [x] macOS native WebKit. Followed the prerequisite to the Accounts API project, expanded session tasks, opened source, searched with Return, reviewed the note with token estimate, and added it to the draft. Selecting the unrelated reporting session kept the prior draft out of that composer. The matched note required scrolling after keyboard search.
- [x] Windows native package after the startup fix. Verified transfer checksum, architecture suite, three-project launch, expanded overview and dependency, and mapped changed file. A snapped window left too little space for sessions. Repeat after the layout fix.
- [x] Neon follow-up. Verify stale map recovery, save retry and conflict handling, revision isolation, settings independence, UTC expiry semantics and visit admission. Repeat affected platform checks.

### Follow-up validation

- [x] The interim local run at 7137637 passed including 84 UI tests. Hosted Ubuntu, Windows and macOS passed at that revision. The local checkout changed during the run, so a clean run at the reviewed revision is still required.
- [x] Reproduced the Windows startup timeout independently of Lascoria. Three fresh SDK sessions on a physical Windows laptop took 19.2, 22.2 and 22.2 seconds after host initialization. Allow 32 seconds for discovery and session creation, 36 for the worker reply, and 65 for the client around the supervisor's 60-second request bound. No automatic replay of an uncertain start.
- [x] Five focused UI tests passed including a failed save with reload, preservation of the draft, and a successful write followed by a failed refresh. The retry flow distinguishes a committed note from an unconfirmed one. A changed notebook revision allows a separate copy only. The architecture integration test rejects regression evidence from a different project revision.
- [x] Restarted the controlled supervisor after two linked mission launches. Both launch counts and the evidence receipt survived. An attempt to reuse the old launch was refused with no additional provider request. All four integration cases passed.
- [x] Supply-chain check examined 841 Rust crates with five previously reviewed advisories and zero npm vulnerabilities.

### Matched resource sample

Two five-session echo comparisons on Apple silicon, reversing order on the repeat. Each version used its corresponding Muse SDK, CLI and runtime, 300 reads, three waves of turns and 60 idle samples. These are development builds with no GUI. Other work overlapped, so use these as ranges, not a five-minute acceptance benchmark.

| Measurement | v0.12.0 | Living Workspace at 7137637 |
| --- | ---: | ---: |
| Snapshot p95, ms | 5.5-6.6 | 6.2-15.2 |
| Unchanged read p95, ms | 1.0-1.5 | 1.3-1.5 |
| Full status p95 during turns, ms | 191-193 | 161-179 |
| Control idle CPU, percent of one core | 0.05 | 0.05-0.06 |
| Mean control RSS, MiB | 68-82 | 83-89 |
| Control physical footprint, MiB | 28-29 | 26-27 |
| Five Muse hosts physical footprint, MiB | 392-427 | 458-477 |

All four samples had stable process counts and no read failures. The increase in measured physical footprint is in the Muse hosts. These samples cannot attribute the difference to a specific dependency. RSS includes shared pages.

The staged runtime occupied about 155 versus 186 MiB. Node accounted for about 26 MiB of the difference. The separate Muse binary grew from 442 to 497 MiB. These are local test files, not release download sizes. The context checks use estimates, with no extra model call for lookup or ranking.

### Final adjustments

- [x] Windows cold start and mapped source passed on the physical laptop. At 816 by 675 the expanded tools squeezed Sessions into a header. Reserve space for both panels, remove the redundant new-session row, and hide connection help when there is no pair to connect. The regression test includes a model label, requires the first card to fit in full and checks for panel overlap. The large-map and compact tests passed.
- [x] Follow-up Neon static review checked drafts, scope, dates, activity markers and stale files. Added shared availability checks, guarded date conversion and form submission, deduplicated dismissal and settings values, and limited rejection details to decisions. Cached file digests for note comparisons. Eight Rust memory tests and five architecture UI tests passed. Project changes already remount the map using the session, folder and revision key.
- [ ] Record platform retests and clean local and hosted CI results for the final revision in the draft PR.
- [x] Neon reviewed the rendered source map, risk overlay, narrow notebook and snapped workspace. Confirmed the empty task count sat behind Attention. Suppress that readout when there are no tasks. Rechecked the screenshot and both hierarchy tests. The other cropped items were in scrollable views captured mid-scroll. The first selected card is fully visible at 816 by 675, including its model, and later sessions remain scrollable.
- [x] macOS and Linux retest of keyboard search with the updated notebook. The match and Include action are visible together. The reviewed API note was added to its macOS composer and absent after switching to reporting. Linux also passed all four integration cases including restart. The final empty-footer adjustment is covered separately by the snapped-window regression.
