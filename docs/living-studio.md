# Living Studio | v0.15.0

Goal: open a task, find a visible problem, change its source alongside Muse, verify the result and return to the same constellation without losing work. The task remains the unit of ownership. Leave unrelated sessions and the initial canvas untouched.

## Build and acceptance sequence

The numbers follow the proposal. Each item requires behaviour and evidence. A checked item records the tested scope, with remaining platform checks listed separately.

### A. Edit in place

- [x] 1. Lazy, syntax-highlighted editor with deliberate save.
- [x] 2. Open from task, diff, source citation and architecture in the correct folder.
- [x] 3. Split two files and keep independent selections and buffers.
- [x] 4. On-demand language server diagnostics, completions and definition navigation.
- [x] 5. Detect external edits and refuse stale saves without losing either version.

### B. Visual development

- [x] 6. Task-scoped live preview isolated from desktop IPC.
- [x] 7. Pick a rendered element and open a verified source location, with explicit fallback.
- [x] 8. Prepare a reviewable instruction with element context and optional visual evidence.
- [x] 9. Desktop, tablet and phone viewport presets.
- [x] 10. Compare before and after at matched sizes with a keyboard-operable slider.

### C. Environments

- [x] 11. Interactive terminal in the selected session folder.
- [x] 12. Discover development scripts without executing them.
- [x] 13. Explicitly start, stop and restart a server.
- [x] 14. Discover local preview addresses and link the right server.
- [x] 15. Show owned process status and resources. Reap descendants on stop and shutdown.

### D. Collaboration

- [x] 16. Select source and prepare a focused Muse request.
- [x] 17. Accept, reject or refine a proposed edit against its original bytes.
- [x] 18. Take temporary ownership while editing and release it safely.
- [x] 19. Hand back reviewed edits with an explanation.
- [x] 20. Distinguish developer saves, observed agent changes and unattributed overlaps.

### E. Debugging

- [x] 21. Bounded development logs and errors tied to the task.
- [x] 22. Navigate local stack frames to source and architecture.
- [x] 23. Inspect bounded console failures and failed requests without collecting credentials.
- [x] 24. Reproduce the issue and preview a focused investigation draft.
- [x] 25. Repeat the original check and distinguish fixed, recurring and inconclusive results.

### F. Creative work

- [x] 26. Insert the approved revision without clobbering another file.
- [x] 27. Preview an asset in context.
- [x] 28. Compare alternatives within a component without changing source.
- [x] 29. Flag missing, changed and potentially unused assets with scope disclosed.
- [x] 30. Follow the approved file back to its decision and available generation receipt.

### G. Intelligence

- [x] 31. Unified search over files, symbols, tasks, decisions and transcripts.
- [x] 32. Suggest relevant context for the selection without sending it automatically.
- [x] 33. Surface affected components and tests as edits change.
- [x] 34. Brief returning users on what changed since their last visit.
- [x] 35. Restore per-task position, preview choices and live terminal context without replaying commands.

### H. Polish

- [x] 36. Focus on a task and return to the same canvas position.
- [x] 37. Keyboard movement between canvas, editor, preview and terminal.
- [x] 38. Release inactive services and verify the dormant canvas remains lazy.
- [x] 39. Validate compact through ultrawide layouts, including zoom.
- [x] 40. Verify keyboard access, focus, reduced motion, contrast and action feedback in both themes.

### I. Transparent recovery and focused context

- [x] 41. Restore supervisor connectivity automatically. Preserve drafts, never restart after intentional shutdown, never replay a mutation.
- [x] 42. Recover durable Muse hosts quietly across independent outages. Bound repeated failures, keep actionable interruptions and approvals visible, and retain diagnostic history.
- [x] 43. Expand local Mnemara recall to current project decisions, source references and prior work. Respect intelligence settings, trust and project boundaries.
- [x] 44. Deduplicate and budget optional context, disclose omissions, preview exact outgoing text and measure payload reduction without making extra model calls.

## Implementation boundaries and reviews

1. Build the editor and task focus first. Rust resolves a current session and folder, validates path, file identity and permissions and protects concurrent edits. React keeps unsaved text local. Test invalid paths, stale bytes, same-file edits, session switches, failed writes and keyboard return. Request Neon review of the boundary.
2. Add supervised environments and inspection. Only explicit human actions can launch commands. Keep untrusted pages outside the privileged webview. Bind resources to the session, folder and client lifetime, cap output and retry time, and terminate only owned trees. Test untrusted paths and URLs, stale handles, input, resize, restart and cancellation. Request Neon review of isolation and performance.
3. Connect diagnosis, media and project knowledge through the existing task context, draft and evidence paths. Treat project content as data. Never invent attribution, inferred proof or verified source links. Test the complete journey across two folders and concurrent sessions.
4. Review screenshots with Neon and repeat after fixes. Check CPU, memory, lazy loading and cleanup. Run formatting, Rust review and Clippy, supply chain, repository privacy, full local CI and hosted platform CI. Record native acceptance separately. Keep release and publication separate.

## Evidence

- Editor milestone. Three scoped Rust tests and two controlled supervisor trials passed on macOS. The trials cover Unicode chunk boundaries, stale writes, generation changes, a second session sharing the folder, explicit release, PTY input and resizing, wrong-task access, package review and a real npm script. See integrated acceptance below for subsequent native checks.
- Playwright passed at 390, 820, 1440 and 1920 CSS pixels. Reviewed light and dark split layouts and ran axe. The 1440 case also verifies undo across save, definition navigation and completion. Language checks run a bundled TypeScript language service in a disposable worker on open JS and TS buffers. Other languages currently have syntax highlighting only.
- Neon architecture and editor reviews informed the lease boundary, cross-session admission, sensitive path checks, focus return, mixed line ending refusal and preservation of undo. Follow up on large-file typing cost, platform identity checks and final review after integration.
- The controlled Studio flow passed at all four widths after correcting the preview and terminal overlap. It exercises server URL discovery, selecting a local source hint, keyboard comparison, rechecking a browser error and reviewing context. A separate headless Chrome trial checks the isolated renderer. Source hints establish that the file and line exist, not that a component owns a DOM node.
- Ten architecture tests passed, including a controlled three-session trial, cross-folder isolation, stale source checks, disabled recall, generation changes and no model requests during search. A Rust unit test excludes tool events and messages associated with other sessions. Asset insertion tests cover stale approval, forbidden destinations and existing files.
- Mnemara Core ranks a temporary set of eligible decisions, file and symbol references and recent session excerpts. The local search reads up to 128 source files with a 2 MiB scan budget and samples the last 150 session items. It returns at most eight results. No separate transcript index is retained. SQLite remains authoritative for session state, commands and approvals.
- Only selected material goes into a draft. Context budgets of 1,200, 2,400 and 6,000 UTF-8 bytes omit whole records and preserve the instruction. A synthetic repeated, multilingual fixture reduced draft bytes by over 90% compared with including all records. This is a payload test. Actual token use depends on the request and model.
- Neon reviewed the architecture, editor, runtime, recovery, integration and visual layouts. Findings addressed include off-screen controls, preview expiry, cross-session filtering and delayed permission revocation. See the final review and CI checklist below.

- Additional Studio trials passed at four widths. The 1440 case refines a Muse proposal, applies it, undoes it and rejects the suggestion. It switches image overlays, opens the decision and path-matched generation receipt, and checks insertion eligibility. The 1920 case compares a reviewed Mnemara draft with the composer contents and returns to the split. A fresh search checks selected excerpts before handoff. Folder access removal and disabled suggestions are covered in the three-session trial.
- The impact view uses saved imports, marks likely tests and follows reverse dependencies from the current file and edited buffers. From a terminal frame, open the file and choose Impact. Dynamic imports may be absent. Studio restores layout and addresses in the running app. It never restarts commands or navigates on return without user action.
- The preview can reload and check a specific phrase. An isolated world returns just the comparison. A missing or incomplete document remains inconclusive. The isolated Chrome test passed both the expected text and a quote-containing literal. A matching text check establishes only that condition.
- The supervised lifecycle test passed recovery after a host kill and supervisor restart with a controlled Muse provider. It checks a cleared failure budget, a single command record and no replay of the previously approved tool. Supply-chain checks found no npm vulnerabilities and checked 878 Rust crates with the existing reviewed warnings.

## Integrated acceptance

- In the isolated macOS arm64 debug app using the built UI and a controlled Muse provider, opened Studio from the inspector, searched for a project term, selected a decision and a symbol, previewed 198 bytes of context and handed them to the composer without sending. Returned to the file, followed an import into a split editor, started a shell, inspected its resources, stopped it and closed the isolated fixture. The installed workspace was left running.
- Verified the Architecture citation opens line 4 in Studio, before returning to the map. Reviewed folder forwarding on workspace and diff entry points. The preview test stages a JPEG in the composer. The return test changes a file between visits and checks the notice. Editor code stays unloaded before first use. The terminal log retains 128 KiB, sessions expire after 90 seconds without a client and renderer inactivity is bounded to 20 seconds.
- Checked 390 through 2560 CSS pixels including the 720 by 450 layout equivalent of a 1440 by 900 window at 200% zoom. The compact split uncovered an inaccessible editor scroll region. Explicit keyboard focus on the editor fixed it and the axe test passed. The compact draft action stays in view. Light and dark, keyboard and reduced-motion checks use controlled fixtures.
- The bridge workflow checks recovery after two missed reads and one actionable notice after sustained failure. Shutdown remains intentional. A failed status read after a command acknowledgement does not change the command outcome.

### Final review

- Project search explains scope and omissions. Implementation names belong in developer documentation and diagnostic reports. The draft preview retains exact reference text and size, including the instruction to treat excerpts as data.
- Review covered bounded recovery after long interruptions, intentional exit, changed files, folder switches, keyboard focus, shared control and partial search results. The session journal remains authoritative for approvals and command receipts. No retry path resends a user command.

- Added visual regression checks at six widths for navigation visibility, long filenames, empty results, discard focus, external changes, split panes, terminal startup, running scripts, previews, search and drafting. A 720 by 450 window now keeps editors side by side while drafting. The preview can enlarge, and short windows have a direct route to the context size and draft preview. The search submit area is separate from scrolling results.
- Rechecked the native macOS build with the isolated project. Reviewed spacing, keyboard focus and the scope description. Fixed inherited label margins and checked action alignment with browser geometry assertions.

- macOS arm64 debug supervisor, isolated controlled provider, concurrent with local CI. Two batches of 22 searches on a synthetic 132-file project had warm median latency of 156 and 155 ms. Concurrent status reads had a median of 1 ms. Supervisor RSS settled at 23,360 KiB across the second batch. The full trial including a smaller baseline made 66 searches without a model call. These figures exclude the UI and child processes.

- Reviewed the approval disclosure in light and dark layouts. Missing approval dates use a neutral label. At 390, 720, 820 and 1440 CSS pixels, opening the disclosure brings the generation note and insertion action into view together in the sample project.

### Review gates

- [x] Independent Neon integration and polish reviews. Hardened search against stale files and notebook changes, isolated split editor checks, improved overwrite confirmation, and continued recovery with capped backoff.
- [x] Rechecked the packaged Windows terminal at d4c6e5b after handling the initial cursor query. The fixture now reads a unique value from the project rather than matching terminal echo.
- [x] Full local CI and hosted macOS, Windows and Linux checks passed at 8ca60e0. The draft PR records validation for subsequent commits.
- [x] Native Linux visual inspection. On an isolated Linux arm64 desktop, opened Studio from the command palette, edited and saved a source file, followed an import via Impact, and checked the split view and terminal controls.
- [x] Native Windows inspection on an isolated synthetic project with a controlled Muse provider. Opened Studio through the palette, selected a file, ran a shell command to read it and stopped the shell. Rechecked the rebuilt app in a compact window, followed a project reference to the reviewable draft, returned to the composer and checked the primary action’s focus outline. No model send.
- [x] Panel spacing checks cover the scroll limit in Sessions, the inspector, new session setup, settings, overview and Studio. The compact approval check verifies that the prompt and Insert copy action are visible together. Hosted Windows validation covers the packaged runtime separately. The attempted hosted visual fixture was removed after the runner could not expose a WebView2 test endpoint.

### Complete PR review

- [x] Neon High reviewed the full PR at ea2820c against efaacb3, covering 83 files. A separate visual pass inspected 84 Studio screenshots and five panel-end captures. The local follow-up covers more states including code inspection, proposed edits, impact, comparison and drafting with unsaved edits.
- [x] Reproduced a shortcut escaping the discard prompt and verified that the prompt keeps focus. Closing Studio returns focus to the opening control. Header Recheck and the optional text check now run independently.
- [x] The controlled recovery test renews a session with an active edit hold, rejects the old hold, reclaims the file and verifies another session can edit after its peer archives. Terminal checks cover reading while searching, transient failure, expired handles, Windows paths and a Unix background job that ignores normal shutdown.
- [x] A synthetic MP4 played in Chrome under the desktop media restriction in 390 and 720 pixel layouts. The player scrolls into view and releases its URL on replacement. The isolated browser test also covers a dense 1280 by 800 canvas. A single lower-quality retry keeps the existing limit on frames returned to the app.
- [x] Manual reconnect resumes status reads immediately. A delayed update shutdown cannot trigger automatic restart. The final revision and local and hosted results are tracked in the draft PR.
- [x] Neon revisited the fixes and 14 more captures including Windows. The supervisor now drains terminals from a replaced host generation. The controlled test verifies that the old handle has closed. Reads and terminal controls can proceed while the session is busy. File publication, releasing edit control and starting new processes remain ordered with session changes. One bounded search leaves capacity for the project map.
