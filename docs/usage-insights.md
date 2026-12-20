# v0.16.0 | Usage insights

Goal: select a period, find an unusual day, identify the task and calls behind it, and reopen that work without losing the map or sending a prompt. Keep the existing Workspace insights suggestions reachable. This is the collection and exploration increment, not a release.

## Evidence and boundaries

- [x] Compare the shipped Muse 1.5.0 pair and the stable 1.5.1 pair. In separate temporary workspaces, run a synthetic two-call turn with a tool on a loopback provider, close the host, resume and read view history. Both pairs returned two matching cursors, source ranges and totals. Of 122 tokens, 101 were prompt and 21 output. The 35 cache reads overlapped the prompt total. These numbers test accounting, not live subscription billing.
- [x] Confirm that token events have no per-call wall-clock timestamp. Use first live receipt in UTC milliseconds. Item records may have their own recordedAt. Never stamp history pages, gap fills or a restored session total with the recovery time.
- [x] Validate the candidate CLI build 1.5.1-R11278.1 with the vendor manifest and SDK fingerprint sha256:33703b4303bfe0605a52bb2b29607a34709f1cc25acc4e429b320079c97759d2. The new optional reportedModelId distinguishes serving model from requested route. The development pins now use this pair. The installed app stays untouched.
- [x] Recheck stable versions before the paired upgrade. Exercise the complete host contract, including approvals, replay and relay. Keep existing hosts running.
- [x] Record live model calls in the worker before UI coalescing. Both worker transports send narrow, bounded observations. Validate generation and derive project ownership from the session. The Rust writer deduplicates by session and cursor digest. Repeated deliveries preserve the first timestamp.
- [x] Exercise four controlled project turns across a restart, both worker modes, duplicates crossing midnight, failed validation and a saturated queue. Check removal behind queued writes. Collection is best effort. Abrupt exit, storage refusal and backpressure can lose observations.
- [x] Expose coverage, including first observed date, dropped observations, missing metadata and retained interval. No totals presented as complete when coverage is uncertain. Compare a continuous session against the host's cumulative value as a check only. Show older trustworthy totals separately when no date is known.

### Storage and privacy

The development supervisor writes a private local insights.sqlite beside the recovery journal. It contains the observation time, session, project and turn identifiers, a digest for deduplication, model identifiers, effort, token counters, allowlisted activity labels, status, revision and optional duration. There is no prompt text, code, terminal output, tool argument, file path, account identity or credential field. Counts are local to the installation. No analytics upload. Session backups and restores do not include or rewind the file. Removing an archived session also clears its observations. Never infer account ownership from the currently active login.

The queue holds 256 messages. A single independent writer processes up to 64 at a time and retains up to 100,000 observations. SQLite is capped at 32,768 pages. This is an initial technical bound, not a promise of a specific number of days. Capture does not require the UI to be open. No extra model request or access to raw Muse logs.

### Query experiment

On Apple silicon with SQLite 3.53.3, a synthetic 100,000-row file with 25 projects and 200 sessions used 25.8 MB. Grouping by project over 7, 30 and 90 days took approximately 1.3, 10 and 29 ms respectively (20 warm median query samples per range after two warmups). An hourly project table used 52,091 additional rows and cut the longest query to 14 ms. This measures local SQL only, excluding IPC, rendering and concurrent ingestion. Start with indexed range queries off the UI thread. Add rollups only after measuring real workloads and preserving filter fidelity.

## Delivery checklist

Checked items describe implemented behaviour. Separate acceptance evidence follows below. The date picker uses local dates with Monday-first calendars, range preview, presets, arrow keys and Apply dates. Activity timestamps are first live receipt for SDK items, validated run start for creative jobs and receipt time for local checks. Higher tool revisions update outcomes in place. The current project mission supplies task membership when available. Delegations count as activity. Where the current task exposes child session identifiers, a separate list matches those exact IDs to observed calls once per child. Child summaries never add tokens to parent calls.

History defaults to the observation limit. Optional 7, 30, 90 and 365 day cutoffs apply on access, on collection and hourly when idle. Clearing and resuming advance an observation fence. The drop counter measures writer loss during this supervisor run. Transport pressure, offline time and unobserved calls can also leave gaps. The history view reads at most 512 observations per page. CSV and JSON include the period and time zone, plus local IDs without project or task titles.

1. [x] **Timeline.** One dominant chart with a keyboard-accessible table. Hour, day, week and month buckets. Include accessible values, contrast and reduced motion.
2. [x] **Time filters.** Today, yesterday, last 7/14/30/90 days, current/previous month, all retained history, custom inclusive dates. Convert local calendar boundaries to half-open UTC intervals. Test DST changes, leap days and fractional-hour zones.
3. [x] **Compare.** Match elapsed portions of incomplete days. Show absolute changes for an empty baseline and omit percentage comparisons with missing data.
4. [x] **Explore.** Rank projects and standalone sessions. Drill into missions, sessions, tasks and calls. Keep filters on back navigation. Surface archived work without restoring it or double counting shared tasks.
5. [x] **Composition.** Stack prompt and output only. Annotate cache reads, writes and reasoning separately. Distinguish unavailable counters from reported zero.
6. [x] **Models.** Separate requested model, serving model and observed effort. Never substitute today's setting for an earlier call.
7. [x] **Top tools.** Count distinct tool calls, reconcile item revisions, separate starts, outcomes, retries and duration. Use safe labels for custom tools. Never assume a call consumed all tokens in a turn.
8. [x] **Creative.** Use validated creative receipts for Muse Image and Video. Split generation, animation, edits, continuations and successful outputs. Separate attempts from generated files. No inferred tokens or provider charges.
9. [x] **Delegation.** Parent totals exclude child usage. Match child receipts to detailed child calls before showing a combined total. Prevent counting the same child twice.
10. [x] **Browser and computer use.** Reconcile checks, approvals and action receipts. Never retain screenshots or target labels for analytics.
11. [x] **Patterns.** Calendar heatmap with accessible date selection and a clear distinction between zero activity and missing coverage.
12. [x] **Efficiency.** Explain a selected peak with its largest measured contributors. Show retry and cache patterns, outcome denominators and tokens per completed task. Avoid unverified claims of waste. No model requests.
13. [x] **Allowance.** Keep the quick subscription view. Deduplicate observed windows by account and reset. No forecasts until sufficient comparable observations and backtesting support them. No conversion between token volume and subscription percentage.
14. [x] **Cost.** Show explicitly labelled session estimates and partial coverage. Cumulative cost can be repriced. Never derive daily charges from differences between estimates.
15. [x] **Export.** Filtered CSV and JSON with date zone, units and coverage. Prevent spreadsheet formula injection and exclude sensitive content.
16. [x] **Controls.** Clear, pause, resume and configure retention independently of sessions. Fence queued writes on clear. Test account switches, removal, restore, lock contention, disk full and interrupted shutdown.
17. [x] **Spatial drill-down.** Optional consumption overlay with ranked list equivalent, linked tasks, ownership and jump back to the original canvas. Preserve node positions and viewport.
18. [x] **Entry and navigation.** Usage shortcut, command palette, /insights, task token section and menu all lead to one Usage insights view. Retain /usage and Workspace insights. Overview, Explore and Efficiency share a filter state. No permanent canvas panel.

## Acceptance

- [x] Verify e.g. a project spanning two sessions and a standalone session, an archived task, a delegated turn, tools, a failed browser check, photo and video outputs, a restart and a date boundary. Independently reconcile charts, detail, exports and deep links.
- [x] Exercise signed-in provider and controlled fixtures separately. Compare collection on/off for CPU, memory, write volume, 10-session responsiveness and first render at the retention limit.
- [x] Inspect macOS, Windows and Linux layouts, light and dark, keyboard, screen readers, zoom, narrow windows, long labels, empty/error states, sticky controls and bottom padding. Validate local privacy controls and independent security review before release.


### Development evidence

- [x] Six focused SQLite tests including stale revisions, pause across restart, old timestamps after clear, removal ordering, paging, full database, lock contention and bounded queue loss.
- [x] Controlled SDK and broker restart with tool completion, permission decision and terminal turn visible through the history API.
- [x] Eight focused Chromium checks covering the date picker, relative periods, navigation, export, privacy controls, existing allowance and task token UI. Reviewed 15 overview, calendar, map, efficiency and history captures at 390, 820 and 1280 pixels. Fixed a wrapped chart legend and keyboard focus timing.

- [x] Exercised the picker, metric changes, peak navigation and controls on Chromium, Firefox and WebKit. Checked both colour schemes and narrow windows.
- [x] Ran the isolated native macOS app against a controlled SDK turn. Observed two tokens in the overview and two activity records. Reviewed the chart, calendar, map, efficiency and history windows, checked equal content and client widths, paused and resumed. No real provider spend.
- [x] Installed-resource macOS smoke with 1.5.1-R11278.1 covered echo, attachments, export, search, continuation, backup, removal, restore and restart. Both QA launchers now read the version from the staged worker.
- [x] Measured a ten-session synthetic echo batch on macOS arm64. Collection paused yielded zero records and resuming yielded 20 (one model call and one terminal per session). Supervisor RSS at the end of each batch was 24,160 and 24,784 KiB respectively. Supervisor CPU time advanced by 0.09 and 0.12 seconds. Batch wall times were 1.83 and 2.09 seconds. These are sequential single samples with other tests running. They do not establish a performance budget.
- [x] Filled the isolated usage store with 100,000 synthetic calls across ten session IDs, 120 tokens per call. Native debug first render through two animation frames took 4.84 s before and 3.30 s after moving page encoding to SQLite. Both rendered exactly 12,000,000 tokens with no map overflow. In a separate one-minute-spacing fixture, the file used 16.05 MB and reading all pages over local IPC took 1.06 s, down from 2.88 s. This measures the query and transport separately from rendering. Larger histories display progress.
- [x] Native Linux arm64 on an isolated virtual desktop, 1280 by 950 light and 820 by 680 dark. Inspected the calendar, graph, filter layout, long session name and bottom spacing at the scroll limit. Content and viewport widths matched in all views. Pause and resume passed. Also passed six storage tests, broker recovery, project context and the Linux full-disk test.
- [x] Verified keyboard order from the composer through /usage and /insights to a Muse skill. Checked navigation between current and archived mission tasks, returning to the original canvas, unique child session totals and CSV and JSON selection counts.

### Independent review and follow-up

- [x] Neon reviewed the patch for correctness, security, privacy, accessibility and performance, and inspected 15 synthetic screenshots. Confirmed the SDK lockfile is present and the worker already rejects missing parameters and events from another session before collection. Retained new-file-only exports to avoid replacing an existing document. Windows exports use the private creation descriptor. File extensions accept either case.
- [x] Verified the revised dashboard, calendar, map, efficiency, history and scrolled footer in light and dark at widths of 390, 820 and 1280 in Chromium, Firefox and WebKit. Added keyboard chart navigation, aligned weekdays, an overflow cue, labelled axes, explicit device-wide retention and a separate export section. Checked empty media rankings and hourly drill-down.
- [x] Eight storage tests cover recovery after failed writes, deletion rollback on expired requests, capacity after gaps, indexed pagination with equal timestamps, and creative receipts across a host restart. Retained the journal lock for the archive eligibility check and deletion to prevent concurrent reactivation. Preparation expires after 150 ms. Once authorised the caller waits for the actual commit result. A failed cleanup remains retryable.
- [x] Repeat controlled macOS debug measurements with 100,000 synthetic calls. Native first render took 3.80 seconds and displayed 12,000,000 tokens. The separate IPC test read 10,079, 43,199 and 100,000 observations in 121, 457 and 1,049 ms. The ten-session fixture recorded zero observations while paused and 20 after resuming. These individual samples do not establish a speedup.
- [x] Native Windows x64 via the isolated validation package with the pinned Muse build and a controlled provider. The light workspace showed the completed two-token turn. Checked the calendar, map, efficiency and history. Switching to Media exposed zero-file task rankings, now filtered while activity stays accessible.
- [x] Repeated the Windows run in dark mode with the controlled echo provider. The workspace showed two observations and no media. Verified the revised empty ranking, activity list, Today selection, efficiency and history views. An unrelated desktop notification covered part of the native window. Full unobstructed coverage came from the browser matrix.
- [x] Neon rechecked the changes and synthetic screenshots. Added a per-day proportional indicator, checked single-child connector continuity, deferred counting until collection starts and kept bulk deletion off per-row triggers. Verified zero-count projects were already excluded at render time. The final IPC repeat read the same three ranges in 137, 515 and 951 ms. The Windows interactive build predates the last indicator and storage optimisations.
- [x] Repeated native checks on 2e763c8 with the final storage and indicator changes. Windows passed the light workflow including peak day, task navigation, keyboard Back, Media and scrolled footer. macOS passed the dark workflow and Linux passed both themes under Xvfb. Windows desktop notifications still obscured parts of some captures.
- [x] A subsequent short-window review found the calendar actions below the fold at 390 by 600 and too close to the edge at 820 by 580. Separated the actions from the scrolling dates. Checked focus, footer clearance and the last calendar day, including at 390 by 480, in Chromium, Firefox and WebKit. This calendar adjustment postdates the native captures.

### Windows release validation

- [x] Reviewed the four reported runs. The Studio resume fixture now completes a turn before reconnecting. Earlier failures included a sharing violation, a Git deadline, a changing worker tree and a timeout without an operation name. The old logs do not identify which filesystem operation or request timed out.
- [x] Bound Windows supervisor test concurrency and retry only Windows sharing violations during disposal of the two Git fixtures. Preserve the original test error. Exercise transient, persistent and unrelated errors.
- [x] Use one Windows process inventory per sample. Require consecutive matching warm-up trees before the idle clock starts. Check worker count and parent links, report phase and request timing, and retain every measured sample. Test churn, worker replacement and persistent failures.
- [x] Local ten-session echo smoke passed with a ten-second idle interval. The full five-minute and two shorter trials run in the manually dispatched validation workflow. Record the exact revision and outcomes on the PR.


### Final acceptance

- [x] Independently recomputed each daily bar for 29 populated days. The dashboard showed 206,959 tokens. Two linked sessions, including archived work, accounted for 144,031 tokens, 20 tool calls, two failed preview checks and 40 completed creative observations. The standalone session accounted for the remaining 62,928 tokens. The two project exports each contained 160 observations. An expanded model call showed 800 prompt and 330 output tokens. Synthetic data was used for reproducibility.
- [x] Separately, a signed-in subscription turn completed with one model record and one matching terminal task. Verified timestamps, session and turn attribution and nonzero output. No live content is included here.
- [x] Inspected Orca speech output on Linux with Chromium and the built UI using a controlled bridge. Checked date presets, chart values, keyboard drill-down and Back. Fixed a panel-wide announcement by focusing the selected view instead. Verified keyboard focus in Chromium, WebKit and Firefox. Checked 150% zoom, read failure and successful refresh. This screen-reader pass covers Orca only.
