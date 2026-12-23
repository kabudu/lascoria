# Living Runtime | v0.18.0

Goal: follow a local failure from the running application to the service, source and owning work. Correct it, rerun the same check and compare the result without losing the task. Keep the map quiet. Open runtime details on demand in Studio.

## Implementation and acceptance

Check an item only after exercising the behaviour. Use a synthetic local application with a failing request, a Node test and a disposable SQLite database. Never inspect unrelated user processes or credentials.

### Observe the running task

- [x] 1. Discover live processes and local services belonging to the task. Refresh on demand and handle exit and expiry.
- [x] 2. Show application dependencies spatially, distinguishing observed links from unconfirmed relationships.
- [x] 3. Inspect API request and response metadata, including failures, with secrets and payloads excluded.
- [x] 4. Trace a request through observed dependencies. Preserve timing and identify missing observations.
- [x] 5. Sample CPU and resident memory per service. Stop sampling when hidden.
- [x] 6. Navigate structured logs and correlated errors with bounded retention.

### Intervene

- [x] 7. Debug a local Node entry point. Break at a chosen line, step, inspect variables, continue and stop.
- [x] 8. Explore project SQLite tables and bounded rows read-only. Reject unsafe paths and unsupported data.
- [x] 9. Choose a local launch environment, review effective overrides and verify isolation between launches.
- [x] 10. Discover and run tests, show failures and coverage, correct and rerun.
- [x] 11. Compare matching preview frames and quantify visual regressions.
- [x] 12. Trace a failure to source, task and agent where attribution is available. Recheck after editing.

## Validation

- [x] Review architecture, implementation and native screenshots with Antigravity Neon.
- [x] Check scope, stale handles, cancellation, output bounds, redaction, retry, shutdown and resource costs.
- [x] Run the failed-request workflow through real app boundaries. Check keyboard use, narrow and wide layouts, zoom, both themes, empty and failure states.
- [x] Verify isolated native macOS, Windows and Linux builds. Keep live Muse evidence separate from controlled fixtures.
- [x] Update release inventory, progress, roadmap and changelog.

Record the reviewed revision, final validation and platform retests in the pull request before delivery.

## Using Runtime

Open a task, choose Studio, then Terminal and Runtime. Launch applies a NODE_ENV choice to one local launch and its restarts. Trace and Debug use the selected saved JavaScript entry point. Run only trusted code. The application runs with your OS permissions, including when it opens a listener. Stop it from the same task.

Trace groups local Node fetch calls under incoming HTTP requests. Select the caller to open its source. Tracing samples up to 32 events per second in a bounded terminal history. A missing parent can mean the sample has expired. A process relationship shows parentage, not a network dependency. Resources shows up to 48 members of the owned process tree. CPU seconds are cumulative.

Debug runs with the Node inspector in a worker without a listening port. It shows local numeric and boolean values and types for other variables. Avoid interactive programs that consume standard input. Tests run with the Node test runner. Use project scripts for other frameworks. Data reads closed, Git-visible SQLite snapshots up to 16 MiB. Only inspect trusted data. The sample may contain personal information.

Preview shows the most recent 32 local page and API requests. Request metadata stays separate from the investigation draft. Use Compare changes at one viewport size to see pixel changes. JPEG compression and animations can affect the count. Differently compressed frames require visual comparison.

## Evidence during development

- Node 24 on macOS with the pinned Muse 1.5.1 CLI and a controlled provider. The supervisor integration test traced a failed local fetch to its caller, saved an edit through Studio, refused the old revision and verified HTTP 200. The same test exercised environment selection, SQLite and a debugger breakpoint, step and resume. The Linux ARM64 supervisor passed the workflow too.
- Isolated Chrome rendered actual frames and rechecked the local page. Tests cover bounded request history, timing, redirects and sensitive metadata.
- Native macOS light and dark runs exercised a real HTTP 503 trace, breakpoint, step, resume and coverage. Corrected a collapsed trace panel and misleading running state while paused. A fixture that matched the number in editor text was discarded and replaced with a check on the rendered failure.
- Neon reviewed the plan and first implementation. The review led to stricter input validation, explicit environment choices, in-memory SQLite reads, conditional visual comparison and removing raw trace records from normal display. CommonJS URL breakpoints worked in the real debugger fixture.
- On Windows x64 the console wrapped long records and lost source links. Trace launches now use a fixed width for the bounded records. The full supervisor test passed with a requested width of 16 columns after this correction. Linux ARM64 also passed the narrow test.
- The browser exercise covered unchanged and modified frames, a structured error with a source link and the omission of unrelated JSON fields from the summary. The terminal itself still shows application output.
- Five alternating macOS runs of 500 loopback fetches after 30 warmups during CI gave median wall times of 794 ms without tracing and 823 ms with tracing. Median final RSS was 123 and 127 MiB respectively. These are noisy local observations, not performance budgets.
- Windows WebView2 completed trace, break, step, continue, test coverage and return to the selected task. Linux WebKitGTK exercised trace through coverage. Application ownership follows the task and its Muse session, without guessing authorship from filenames.
- Neon inspected native light and dark captures and all 28 changed files. Follow-up work separated trace samples from scrollback, kept polling active when server output is collapsed, linked debugger locations, simplified scrolling and tightened SQLite and launch checks. The trace parser test includes 5,000 unrelated lines.
- Follow-up tests cover post-exit reads across a 32 KiB boundary, UTF-8 fragments, stepping into a second source file with spaces in its name, removal of stale pause links and returning to the table picker after a failed read. Windows debugger markers use ASCII and a fixed console width.
- Native Windows exposed cursor movement in place of line breaks. Source links now use explicit delimiters. The packaged test uses Studio’s trace parser for joined records, with separate regression coverage for every split point between two related requests.
- Scope is local. Parent IDs reflect observed asynchronous context within one Node process. A missing parent, pipelined request or user-generated diagnostic line is not proof of a dependency. Local launches trust project code and dependencies. Revision checks cannot prevent external file changes after validation.
