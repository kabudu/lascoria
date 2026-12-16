# Autonomous Missions · v0.12.0

A developer describes an outcome, reviews a proposed graph, chooses a bounded run and returns to evidence and decisions. Keep existing saved projects manual until explicitly armed. No new permanent panel.

## Implementation and acceptance checklist

Each item stays open until exercised. Work in dependency order, starting with the run boundary, then planning, orchestration, map, delivery and acceptance.

- [x] 01 Mission Brief. Ask a selected project session for structured tasks, review the editable proposal before saving.
- [x] 02 Dynamic decomposition. Add a follow-up during execution without replacing started work.
- [x] 03 Parallel execution. Dispatch independent ready sessions together, prevent overlapping workspace writes.
- [x] 04 Adaptive replanning. Revise remaining work after a blocker, preserve accepted history and reject cycles.
- [x] 05 Measurable acceptance. Require criteria per task and current evidence for each dependency.
- [x] 06 Autonomy. Choose manual, guided or automatic dispatch inside existing session permissions.
- [x] 07 Decision checkpoints. Hold selected tasks until explicitly released.
- [x] 08 Steering. Redirect an active Muse turn without relaunching.
- [x] 09 Inbox. Reach approvals, questions, checkpoints and blocked work directly.
- [x] 10 Pause and resume. Hold all or individual task starts, show how to interrupt in-flight work.
- [x] 11 Living map. Reflect observed launches, dependencies and decisions on the existing graph.
- [x] 12 Semantic zoom. Change detail with scale, keep keyboard access.
- [x] 13 Critical path. Trace longest unfinished dependency chain, explain ties and assumptions.
- [x] 14 Playback. Step through bounded mission history including decisions, errors and recovery.
- [x] 15 Follow. Bring active work into view, yield to manual selection.
- [x] 16 Checkpoints. Persist launch intent before dispatch, reconcile receipts, require deliberate resume on restart.
- [x] 17 Independent verification. Exercise distinct read-only reviewer with the integrated revision.
- [x] 18 Remediation. Route an open finding to its owner, require fresh evidence after changes.
- [x] 19 Integration rehearsal. Assemble and validate before delivery, preserve conflict recovery.
- [x] 20 Completion report. Show criteria, current evidence, unresolved risks and readiness.
- [x] 21 Budgets. Enforce elapsed time, observed tokens and launch limits at admission. Explain in-flight usage.
- [x] 22 Adaptive concurrency. Bound by user limit, host capacity and provider pressure.
- [x] 23 Shared memory. Persist approved decisions for subsequent launches.
- [x] 24 Context selection. Send relevant decisions and direct upstream evidence only.
- [x] 25 Attribution. Show task time and reported token usage, distinguish missing measurements.

## Implementation boundaries

Rust owns plan revisions, bounded history, launch reservations and admission. Use existing session lanes and command receipts. Revalidate the revision after asynchronous evidence checks. Never retry ambiguous dispatch automatically. Pause on lost authority. A closed app cannot grant new starts. A budget limits new work, not provider charges for requests already sent. Preserve prior plan compatibility with optional fields. Treat proposed text as untrusted, never import permissions, session assignments or commands from it. React owns navigation, progressive disclosure and review. Existing SDK workers own turns, steering and approvals.

## Release evidence

- [x] Rust unit and protocol tests for invalid plans, stale consent, duplicate launches, limits, stop and recovery.
- [x] Three-session workflow through public boundaries including failure, correction, rehearsal and review.
- [ ] Browser and native visual sweep of light, dark, narrow, keyboard, errors, loading and empty states.
- [ ] Isolated macOS live Muse trial, Windows and Linux native checks.
- [ ] Security, Rust and performance review, bounded worst-case tests and Antigravity Neon review. Retest findings.
- [ ] Repository checks, changelog, readiness and progress, reviewed commit, local CI and draft PR evidence.

### First development pass

The controlled project-mission Playwright test passed against the desktop bridge, supervisor and SDK. It covered a held task, automatic start, pending question and answer, zoom and path selection, stale evidence rejection, changed source, merge conflict, restart, test, review, finding and push to an isolated bare repository. Four Rust tests passed for ceilings, retained authority, disjoint workspaces and quota. Supervisor Clippy passed with warnings denied. Recheck after subsequent edits. The first visual pass found excess vertical space and duplicated pause actions.

### Development checkpoint

The expanded controlled project-mission test passed in 1.4 minutes, including proposal review, scoped memory, narrow dark accessibility, a rejected cross-owner correction and invalidation after a valid correction. Five Rust tests, three mission engine tests and supervisor Clippy passed. Neon identified orphaned attempts and revision races. The orphan regression passes, and revision contention needs further testing. The isolated macOS WebKit window started two tasks, held the third for evidence and displayed time and token attribution. A Linux ARM64 debug bridge trial confirmed simultaneous starts, the launch cap and the dependency gate. Both native trials used controlled responses.

Remaining work includes a fresh subscription sign-in, Windows build and native trial, Linux visual interaction, broader review and performance evidence, remaining behavioural tests and final CI. No release gate has been closed by these development checks.


### Review and recovery pass

- Neon reviewed the supplied source changes. The follow-up fixes bind each assigned session to its observed permissions, require a fresh read-only permission check for planning, use canonical workspace paths, allow local pause after account loss and keep usage samples separate from plan edits. A stale dependency puts the affected task on hold. Unconfirmed starts still stop dispatch. A manual correction needs explicit confirmation to end a bounded run.
- Seven Rust tests and four mission engine tests passed. A debug microbenchmark of 1,000 idle checks against a 12-task unassigned plan took 1.34 ms in total with no journal writes. This measures the idle cache only. Supervisor Clippy passed with warnings denied.
- The controlled three-session workflow passed with read-only proposal review, numeric limits validation, follow cancellation, pause and resume, independent review and post-run correction. A further UI pass exercised the inbox question shortcut and playback. Muse started a follow-up with the steering command identity. The regression now follows that receipt, rejects early evidence, totals both turns and confirms idempotent launch replay. The complete controlled workflow passed in 2.4 minutes.
- Native retesting, live subscription QA, additional security and performance review, final CI and draft PR remain open.

The macOS native guided run held one task at a checkpoint, dispatched only the selected task, reported two tokens and paused. The Linux ARM64 Tauri bridge passed the parallel launch, cap and dependency checks. Windows cross-compilation passed. Native Windows access and live Muse authentication are pending.


### Controlled acceptance

All 25 behaviours have focused checks. Platform and live acceptance remain separate. The expanded desktop bridge workflow passed in 1.5 minutes. It added a follow-up while a question was pending, preserved the original launch, rejected a changed started task, and used the inbox to answer. A restart during a Git conflict preserved the rehearsal and rejected the old run identity. The completion report required current evidence and accepted independent review before the local delivery test. Eight Rust autonomy tests and four engine tests passed, including a missing usage sample followed by a count exactly at the cap. The count blocked new starts while settling without changing the plan revision. Supervisor Clippy passed with warnings denied.

The Linux ARM64 WebKitGTK fixture opened the mission and limits panel by default for visual inspection under Xvfb. The native bridge also passed the parallel-start and budget checks with explicit permission snapshots. These are controlled tests. The Windows package built with a missing CRT debug-symbol warning. Native Windows and a live subscription trial still need sign-in.

### Follow-up review

Neon's additional review led to explicit guided and automatic run identity checks, post-write lease retirement, late steering reconciliation, capacity accounting by distinct session, and canonical path resolution outside the database lock. A lightweight event refreshes usage without rehashing Git evidence. Run controls follow document order and explain paused starts. The command journal already indexes session and native command identity. The usage adapter already validates both reset timestamps and integer percentages before caching them. Missing subscription data remains distinct from a reported zero allowance.

Eight autonomy tests and five engine tests passed, including delayed continuation usage, a rejected held correction and a telemetry-only refresh. The Windows and Linux development builds predate this final review pass. Revalidate the revised UI and run the full local suite on the new commit.
