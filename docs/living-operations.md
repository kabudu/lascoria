# Living Operations · v0.22.0

## Goal

Trace a slowdown from the affected service to the change, reproduce it in isolation, compare remedies and verify the outcome. Keep the constellation primary. A monitoring connection must never grant write access to a deployment or start Muse.

## Implementation order and acceptance

1. Rust supervisor owns selected sources, sampling limits, scope checks and retention. Test parsers, privacy, stale updates, revoked folders, unavailable feeds and duplicate samples. Review design with Neon.
2. Build the incident model from timestamped observations and deployment receipts. Preserve uncertainty, baseline, input freshness and separate incident episodes. Test replay at boundaries and under load. Request security and resource review.
3. Connect the Operations perspective, Architecture indicators and evidence selection to Studio, isolated tasks, missions, Delivery and project decisions. Test handoffs without triggering production actions.
4. Exercise a synthetic checkout slowdown, investigation, fix, recovery, recurrence and restart. Inspect both themes, keyboard navigation, narrow layouts, scrolling, errors and footer clearance. Request final Neon review, resolve findings, run full local and hosted checks and record evidence on the PR.

## Running checklist

Checks here track implementation. Release evidence is tracked separately below.

- [x] 01 Explicit read-only source selection
- [x] 02 Prometheus and OpenTelemetry adapters
- [x] 03 Sentry issues
- [x] 04 Structured local logs
- [x] 05 Redaction and retention
- [x] 06 Architecture health indicators
- [x] 07 Error rate, latency, throughput and resource use
- [x] 08 Deployment timeline
- [x] 09 Historical baseline regression detection
- [x] 10 Service health perspective
- [x] 11 Incident grouping
- [x] 12 Affected services and cross-repository dependencies
- [x] 13 Candidate changes, tasks and deployments
- [x] 14 Stack frame to source revision
- [x] 15 Confidence and alternative explanations
- [x] 16 Investigation mission
- [x] 17 Independent specialist assignments
- [x] 18 Minimal sanitised evidence preview
- [x] 19 Isolated reproduction
- [x] 20 Regression test generation
- [x] 21 Compare forward fix and rollback
- [x] 22 Remedy impact preview
- [x] 23 Corrective Delivery handoff
- [x] 24 Rehearsal through existing workflows
- [x] 25 Post-release recovery against baseline
- [x] 26 Incident timeline
- [x] 27 Editable incident report
- [x] 28 Prior incident matching
- [x] 29 Reviewed lessons and source decisions
- [x] 30 Recurrence warning for proposed changes
- [x] 31 Thresholds and notification preferences
- [x] 32 Severity and priority
- [x] 33 Maintenance and mute windows
- [x] 34 Bounded adaptive background sampling
- [x] 35 Return briefing
- [x] Spatial incident replay with time-scoped service states and evidence

## How the pieces fit

- Choose **Operations** in the canvas tools. A session can track eight measurements. Each belongs to one folder, service and measurement. Add dependencies before their consumers. Only explicitly enabled incidents appear on the canvas. Architecture shows health and flags changed files with previous incidents.
- Select a project file, or use a trusted local gateway on 127.0.0.1 with a port above 1023. Only fixed read paths for Prometheus instant queries and Sentry issues are supported. There are no credentials, remote URLs or redirects. Keep authentication and aggregation at the gateway. Supply a single series in the displayed units. A Sentry reading counts unresolved issues in one complete page of fewer than 100 records. The file variant uses its modification time. OpenTelemetry accepts an OTLP JSON gauge export, not cumulative counters.
- Structured logs use one JSON object per line. Give each a Unix timestamp in milliseconds in `at`, a number in `latency` (ms), `errors` (%), `cpu` (%), `memory` (MiB) or `throughput` (per second), and optionally `service`, `path`, `line` and a full Git SHA in `revision`. Use a dedicated file if omitting service. Timestamps are the cursor. Late or duplicate readings do not replace existing evidence. Files and responses are limited to 512 KiB, logs to the last 512 KiB and 2,048 lines. Keep raw logs outside version control.
- Only the selected session polls while the Operations dialog is closed. Opt-in checks run roughly every five minutes, every minute during an incident and back off to fifteen minutes on errors. Two reads at most run concurrently. A source retains the newest 240 readings within 1 to 30 days, up to six short reports and 32 deployment markers. The supervisor trims on access and sweeps hourly. The session record has a 512 KiB ceiling. Source settings remain until removed. A decision explicitly saved to Architecture has its own lifetime.
- Compare against the median of three to five recent in-range readings. A gap above 30 minutes or maintenance clears the rolling sample. During an episode the starting reference stays fixed. Throughput regresses downwards. Other metrics regress upwards. The critical boundary is twice the configured threshold (capped at 100 for percentages), or half the throughput minimum. Two readings in range close an episode. Recovery attribution additionally requires a baseline and two readings after a verified Delivery event for the configured origin and environment. Verification time is when Lascoria confirmed success. Historical requests without that timestamp and rehearsals do not count. Timing alone cannot prove cause.
- Replay is read-only. It projects the retained observations and releases on the current dependency layout. Service names and relationships describe the current configuration. Scrubbing never sends a turn or changes the live review cursor. The investigation shows the matching historical line separately from opening today's file in Studio.
- Review the evidence before passing it to an isolated session, a draft or an editable two-task Mission. The generated Node test is a failing fixture to replace with a project measurement. Review changed files and rehearse through Delivery. A monitoring connection gives no deployment authority.

## Acceptance evidence

- [x] Real isolated supervisor, controlled provider, project file read, stale edits, 300 log rows trimmed to 240, exact revision and line, restart and removal.
- [x] Local gateway success, redirect, throttling, server error, ambiguous series, malformed input, bounded exports and redaction tests.
- [x] Controlled Delivery workflow with lost acknowledgement, restart, two verified deployments, recovery at the second normal observation, rehearsal and rollback. No production deployment.
- [x] Generated regression fixture fails and passes after replacing the measurement. Replay tests cover recurrence, maintenance, gaps and post-deployment timing.
- [x] Native macOS light and dark using an isolated supervisor, controlled provider and three measurements. Checked replay, matching revision, report, Git comparison and saved Mission plan. No paid turn or production change.
- [x] Neon reviewed the design, Rust store and adapters, React workflow and twelve WebKit screenshots. Rechecked stale alerts, conflicting revisions, fractional inputs, retention confirmation, critical CPU and session scope changes. Changed visual hierarchy, keyboard access, map connections, chart legend and scroll controls.
- [x] Synthetic health and dependency calculation, eight sources of 240 readings each, 1,000 warm passes on macOS arm64. Approximately 1.1 ms median and 1.6 ms p95. This excludes rendering, IPC and I/O.
- [ ] Final local and hosted CI results are tracked on the pull request.
