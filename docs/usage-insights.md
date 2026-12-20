# v0.16.0 | Usage insights

Goal: select a period, find an unusual day, identify the task and calls behind it, and reopen that work without losing the map or sending a prompt. Keep the existing Workspace insights suggestions reachable. This is the collection and exploration increment, not a release.

## Evidence and boundaries

- [x] Compare the shipped Muse 1.5.0 pair and the stable 1.5.1 pair. In separate temporary workspaces, run a synthetic two-call turn with a tool on a loopback provider, close the host, resume and read view history. Both pairs returned two matching cursors, source ranges and totals. Of 122 tokens, 101 were prompt and 21 output. The 35 cache reads overlapped the prompt total. These numbers test accounting, not live subscription billing.
- [x] Confirm that token events have no per-call wall-clock timestamp. Use first live receipt in UTC milliseconds. Item records may have their own recordedAt. Never stamp history pages, gap fills or a restored session total with the recovery time.
- [x] Validate the candidate CLI build 1.5.1-R11278.1 with the vendor manifest and SDK fingerprint sha256:33703b4303bfe0605a52bb2b29607a34709f1cc25acc4e429b320079c97759d2. The new optional reportedModelId distinguishes serving model from requested route. No changes to the installed app or version pins.
- [ ] Recheck stable versions before the paired upgrade. Exercise the complete host contract, including approvals, replay and relay. Keep existing hosts running.
- [x] Record live model calls in the worker before UI coalescing. Both worker transports send narrow, bounded observations. Validate generation and derive project ownership from the session. The Rust writer deduplicates by session and cursor digest. Repeated deliveries preserve the first timestamp.
- [x] Exercise four controlled project turns across a restart, both worker modes, duplicates crossing midnight, failed validation and a saturated queue. Check removal behind queued writes. Collection is best effort. Abrupt exit, storage refusal and backpressure can lose observations.
- [ ] Expose coverage, including first observed date, dropped observations, missing metadata and retained interval. No totals presented as complete when coverage is uncertain. Compare a continuous session against the host's cumulative value as a check only. Show older trustworthy totals separately when no date is known.

### Storage and privacy

The development supervisor writes a private local insights.sqlite beside the recovery journal. It contains the observation time, session, project and turn identifiers, a digest for deduplication, model identifiers, token counters and optional duration. There is no prompt text, code, terminal output, tool argument, file path, account identity or credential field. Counts are local to the installation. No analytics upload. Session backups and restores do not include or rewind the file. Removing an archived session also clears its observations. Never infer account ownership from the currently active login.

The queue holds 256 messages. A single independent writer processes up to 64 at a time and retains up to 100,000 calls. SQLite is capped at 32,768 pages. This is an initial technical bound, not a promise of a specific number of days. Capture does not require the UI to be open. No extra model request or access to raw Muse logs.

### Query experiment

On Apple silicon with SQLite 3.53.3, a synthetic 100,000-row file with 25 projects and 200 sessions used 25.8 MB. Grouping by project over 7, 30 and 90 days took approximately 1.3, 10 and 29 ms respectively (20 warm median query samples per range after two warmups). An hourly project table used 52,091 additional rows and cut the longest query to 14 ms. This measures local SQL only, excluding IPC, rendering and concurrent ingestion. Start with indexed range queries off the UI thread. Add rollups only after measuring real workloads and preserving filter fidelity.

## Delivery checklist

1. [ ] **Timeline.** One dominant chart with a keyboard-accessible table. Hour, day, week and month buckets. Include accessible values, contrast and reduced motion.
2. [ ] **Time filters.** Today, yesterday, last 7/14/30/90 days, current/previous month, all retained history, custom inclusive dates. Convert local calendar boundaries to half-open UTC intervals. Test DST changes, leap days and fractional-hour zones.
3. [ ] **Compare.** Match elapsed portions of incomplete days. Show absolute changes for an empty baseline and omit percentage comparisons with missing data.
4. [ ] **Explore.** Rank projects and standalone sessions. Drill into missions, sessions, tasks and calls. Keep filters on back navigation. Surface archived work without restoring it or double counting shared tasks.
5. [ ] **Composition.** Stack prompt and output only. Annotate cache reads, writes and reasoning separately. Distinguish unavailable counters from reported zero.
6. [ ] **Models.** Separate requested model, serving model and observed effort. Never substitute today's setting for an earlier call.
7. [ ] **Top tools.** Count distinct tool calls, reconcile item revisions, separate starts, outcomes, retries and duration. Use safe labels for custom tools. Never assume a call consumed all tokens in a turn.
8. [ ] **Creative.** Use validated creative receipts for Muse Image and Video. Split generation, animation, edits, continuations and successful outputs. Separate attempts from generated files. No inferred tokens or provider charges.
9. [ ] **Delegation.** Parent totals exclude child usage. Match child receipts to detailed child calls before showing a combined total. Prevent counting the same child twice.
10. [ ] **Browser and computer use.** Reconcile checks, approvals and action receipts. Never retain screenshots or target labels for analytics.
11. [ ] **Patterns.** Calendar heatmap with accessible date selection and a clear distinction between zero activity and missing coverage.
12. [ ] **Efficiency.** Explain a selected peak with its largest measured contributors. Show retry and cache patterns, outcome denominators and tokens per completed task. Avoid unverified claims of waste. No model requests.
13. [ ] **Allowance.** Keep the quick subscription view. Deduplicate observed windows by account and reset. No forecasts until sufficient comparable observations and backtesting support them. No conversion between token volume and subscription percentage.
14. [ ] **Cost.** Show explicitly labelled session estimates and partial coverage. Cumulative cost can be repriced. Never derive daily charges from differences between estimates.
15. [ ] **Export.** Filtered CSV and JSON with date zone, units and coverage. Prevent spreadsheet formula injection and exclude sensitive content.
16. [ ] **Controls.** Clear, pause, resume and configure retention independently of sessions. Fence queued writes on clear. Test account switches, removal, restore, lock contention, disk full and interrupted shutdown.
17. [ ] **Spatial drill-down.** Optional consumption overlay with ranked list equivalent, linked tasks, ownership and jump back to the original canvas. Preserve node positions and viewport.
18. [ ] **Entry and navigation.** Usage shortcut, command palette, /insights, task token section and menu all lead to one Usage insights view. Retain /usage and Workspace insights. Overview, Explore and Efficiency share a filter state. No permanent canvas panel.

## Acceptance

- [ ] Verify e.g. a project spanning two sessions and a standalone session, an archived task, a delegated turn, tools, a failed browser check, photo and video outputs, a restart and a date boundary. Independently reconcile charts, detail, exports and deep links.
- [ ] Exercise signed-in provider and controlled fixtures separately. Compare collection on/off for CPU, memory, write volume, 10-session responsiveness and first render at the retention limit.
- [ ] Inspect macOS, Windows and Linux layouts, light and dark, keyboard, screen readers, zoom, narrow windows, long labels, empty/error states, sticky controls and bottom padding. Validate local privacy controls and independent security review before release.
