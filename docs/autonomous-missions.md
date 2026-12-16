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
- [x] Isolated macOS live Muse trial and native tests on all three platforms.
- [x] Rust, security, performance and Antigravity Neon source reviews with regression tests.
- [x] Browser and native visual sweep across themes, narrow layouts, keyboard navigation, errors, loading and empty states.
- [x] Changelog, release inventory and draft PR opened. Track local and hosted CI per commit in [PR #59](https://github.com/kabudu/lascoria/pull/59).

### Live and native acceptance

Native trials used the application at `c15aea1` on 16 December 2026. The live trial used a separate Muse subscription login on macOS. All three native UI trials used controlled responses and isolated state.

| Environment | Observed result |
| --- | --- |
| Live Muse, macOS | Parsed a structured proposal and ran one read-only task with a one-start budget. The response matched the supplied example, usage arrived, and the task awaited evidence. No further start was admitted. |
| macOS WebKit | Guided mode started only the selected task. The inbox linked to evidence, usage changed from partial to reported, and pause retained the limits for resume. |
| Windows x64 WebView2 | Selected automatic mode by keyboard. Two tasks ran, the third waited for evidence, and the inbox showed two review actions. Pause worked. The packaged supervisor separately passed the two-start cap and time attribution checks. The release build excludes the debug bridge. |
| Linux ARM64 WebKitGTK | Inspected light and dark layouts under Xvfb, including the four limits and focus indicator at 820 by 720. The native bridge verified parallel starts, the cap, dependency hold and elapsed time. |

### Visual checks and pause recovery

Reviewed the plan, limits, playback, review and report in light and dark layouts, including narrow widths, keyboard focus and accessibility checks. The first full run exposed an ordering bug. A session update could discard the latest mission read during pause. Resume then sent an older revision and the supervisor rejected it. The UI now keeps the newer read. A regression blocks the response while changing session activity and verifies the revision used to resume. It failed before the fix and passed in Chromium and WebKit afterwards. The same test checks loading, failed reads, keyboard retry and the empty map. The supervisor still rejects stale requests.

Neon also identified an early unlock on resume. Start and resume now wait for the updated mission, including a recovery read after rejection. Each dialog runs one snapshot read at a time. A burst of notifications during a pending read requests one follow-up. A write can proceed immediately and its refresh waits for the previous read to settle. A successful read clears a previous read error while preserving the action error. The regression covers a slow resume, a conflicting revision, overlapping reads and repeated failed reads.

### Recovery, security and performance

The controlled desktop workflow covers a question and answer, adding work without changing a started task, steering, stale evidence, conflict recovery across restart, independent review, a push to an isolated local repository and correction. A stale run cannot restart work.

Antigravity Neon reviewed the source changes. Regression coverage includes run identity and permission checks, canonical workspace isolation, rejected corrections preserving the active run, late steering receipts, usage arriving at the cap and invalid proposal data. Capacity counts distinct sessions. Usage updates avoid rechecking Git evidence. Missing usage and zero allowance remain distinct.

Supervisor Clippy passed with warnings denied. The full-graph test uses 12 tasks with maximum-length briefs and criteria. A debug measurement of 1,000 cached idle checks took 1.34 ms in total without journal writes. This measures the idle path only.

The [draft PR](https://github.com/kabudu/lascoria/pull/59) records the revision and results of local and hosted checks. Release signing and publication are separate.
