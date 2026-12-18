# v0.14.0 Creative Workspace

Goal: from the active task, explore a visual direction, choose a specific revision, see how it fits the software and carry that evidence into delivery. Keep the canvas primary. No permanent gallery, background inference, API-key fallback or new trust requirement.

## Acceptance checklist

- [x] Probe isolated subscription, stock SDK and available plugins. The 1.5.0 Wonder session reported both tools unavailable. The local subscription catalogue listed Image 2 but no Video 2. Plugin activation alone is insufficient proof.
- [x] Verify the integrated worker on both tools. Standalone Muse CLI returned a 1536 x 1024 PNG and a four-second 1280 x 720 H.264 MP4. Model names are Muse-reported. Requested shape can differ from the delivered shape.
- [x] Prepare image and video briefs as editable drafts. Surface requested count, duration and unknown charges before sending. Never estimate provider prices without a reliable source.
- [x] Follow work through the existing session task, approvals, cancellation, transcript and map. Media jobs have a separate confirmation, cancellation and receipt. The coding transcript begins at the explicit handoff.
- [x] Inspect local generated files by session and project folder on demand. Validate regular files, MIME, size, location and revision. No automatic uploads.
- [x] Compare two alternatives, inspect dimensions and bytes, play clips on demand, refine an image or continue a clip.
- [x] Bind a human decision and rationale to exact bytes, reopen across restarts, revoke and reject stale revisions.
- [x] Carry an approved choice to an editable implementation draft, project context and browser verification. Keep sessions and project notes separate.
- [x] Connect the choice to source, linked project dependencies, review and delivery, retaining existing mission limits.
- [x] Additional polish: image-to-motion draft, responsive preview, accessibility copy, explicit fallback and storage impact.
- [x] Validate malformed and oversized inputs, traversal, changed files, concurrent decisions, permission changes and session cleanup.
- [x] Measure idle activity and loaded preview costs. Review rendering at narrow and wide widths in both themes, keyboard, zoom and reduced motion.
- [x] Run native macOS, Windows and Linux checks, full CI and independent Neon UX, security, correctness and performance review. Resolve findings and recheck the reviewed commit.

## Boundaries

The SDK worker owns the coding session. The pinned CLI exposes media tools that were absent from live SDK sessions. An isolated Node worker uses a separate, confirmed subscription turn with Muse auto-review and video opt-in restricted to that child process. It checks the exact CLI build and requires one matching successful tool result. Rust checks the call ID against the output before creating a new file. A tool receipt cannot establish cost or guarantee a provider call count. Content from an agent is never proof of a successful generation. The supervisor resolves the current folder, inspects only local output directories, and owns revision-bound decisions. The UI displays a local selection, prepares drafts and hands off to existing review controls. Only an explicitly selected reference is copied into a private working directory. Poll only a running job. No implicit model call. Preserve existing draft text. A rejected or unavailable request must leave existing files untouched.


## QA ledger

- macOS isolated desktop: opened the two real files side by side, played the clip, recorded a choice and inspected its editable handoff. No implementation prompt was sent.
- Linux isolated WebKit desktop: inspected the PNG, saved a decision and opened the draft. Controlled supervisor regression passed on macOS and Linux.
- Windows x64 development package: verified checksums, passed the controlled supervisor test, opened Creative Workspace with the keyboard and inspected the generated PNG. The follow-up Windows WebView2 run played the continued clip with visible motion. Signed distribution is a separate gate.
- Five browser widths from 360 to 1440 pixels in light and dark themes. Automated accessibility, approval, error recovery, preservation of existing composer text and horizontal overflow checks.
- Antigravity Neon reviewed the implementation and five screenshots. Follow-up includes desktop peer checks, folder-specific history budgets, cancellable subprocesses, stricter receipt checks, status recovery, chunked video decoding and responsive layout changes.
- A second Neon review identified process ownership, stale comparison lists, guard order and preview rendering issues. The worker now waits for its supervisor-owned process group or Windows job. Validate reference bytes before replacing the prior receipt. Retain the original when reviewing a variation.
- Linux arm64 debug supervisor, 48 reads of a 1.4 MiB PNG in four batches. Median request time per batch ranged from 47.7 to 54.0 ms. RSS moved from 18,680 to 32,972 KiB after three seconds idle. Listing names took 0.4 ms and included no media bytes. This excludes the webview and model host.
- Controlled integration on macOS with the production supervisor and worker, a synthetic account and a stand-in CLI: successful image import, selected reference to video handoff, refusal of stale bytes without losing the prior receipt, mismatched output refusal and cancellation with no extra project asset. A subsequent live trial verified both worker receipts.
- Neon follow-up prompted coverage for keeping either comparison slot as a reference, explicit disclosure state, stale-status recovery, scoped polling and model validation. The five-width suite passed after the changes. Windows-target Clippy passed with all targets after moving the handle check above the test module.
- Handoff QA at 480 and 1440 pixels: source, browser verification and review navigation passed. Fixed a clipped Workspace tab and retained the selected project folder when opening change review. A regression check selects the second folder and verifies the review destination. These checks cover navigation, not a live delivery.

## Integrated subscription trial

- The interactive approval profile refused a tool in the headless child. Only the separate, confirmed generation run now uses Muse auto-review. The coding session stayed on Ask me. Neither the sandbox nor approval checks were disabled. No API key was used.
- Live supervisor and production worker: one successful image receipt and one successful video receipt. Muse returned a 1536 x 1024 JPEG despite a PNG request. That image was the selected reference for the four-second 1280 x 720 H.264/AAC MP4. Both decoded without errors. The tool receipts identify the tool, not the provider's internal model revision.
- Rebuilt macOS WebKit: opened the receipt, played the clip in narrow preview, approved it and appended the SHA-256-bound handoff to the existing draft. After a supervisor restart, independently matched both hashes, recovered the decision and rejected stale use and revoke requests. No coding turn was submitted.
- Six controlled navigation checks at effective 400 and 800 CSS pixels with 2x pixel density, 460 pixels high and reduced motion. A separate CSS zoom simulation placed controls outside the viewport. The native View menu offers full screen only. Repeated all six routes with 200% text sizing and keyboard activation. No additional creative requests occurred during a 6.5-second idle review.
- Regression tests cover denial without a valid result, the isolated profile, confirmation disclosure and exact session cleanup without removing similarly named neighbours.
- Final Neon pass: removed the read and listing exceptions, rejected unexpected and repeated tool proposals, excluded foreign personal context and disabled parallel tool calls. These events are asynchronous observations, not an execution sandbox. Muse retains its native sandbox and approval judge. The process tree is closed before file inspection. Both live successes used just the requested tool. The stricter filters and handoff prompt were regression tested with controlled events without spending more subscription quota.
- Canvas generation status, busy semantics, tooltip and reset passed against a controlled completed task. A generation is a separate receipt, not a fabricated transcript item.

## Follow-up acceptance, 18 December

- A subscription job continued the reviewed four-second clip in an isolated production supervisor and worker. The brief requests `previous_video_path` and preserves the source shape. A matching generation receipt and distinct 1280 x 720 MP4 passed full decode at 24 fps. Visual review found continuity from the previous final frame and new motion. Provider-internal arguments are not exposed.
- Selecting an MP4 fixes output to video and removes the shape picker. Real clip playback metadata, the confirmation flow and the submitted request passed at 400 and 800 CSS pixels with a controlled generation response.
- Two isolated linked projects ran with a controlled provider. Changed asset bytes and changed source each blocked the dependent launch. Restoring the accepted revisions enabled completion within the launch budget. Both receipts survived restart. Private review text and asset identifiers stayed out of the dependent prompt.
- Delivery used a separate local Git remote and simulated GitHub review. No production PR or external project was created for the fixture. See the development PR for revision-specific CI results.
