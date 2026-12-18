# v0.14.0 Creative Workspace

Goal: from the active task, explore a visual direction, choose a specific revision, see how it fits the software and carry that evidence into delivery. Keep the canvas primary. No permanent gallery, background inference, API-key fallback or new trust requirement.

## Acceptance checklist

- [x] Probe isolated subscription, stock SDK and available plugins. The 1.5.0 Wonder session reported both tools unavailable. The local subscription catalogue listed Image 2 but no Video 2. Plugin activation alone is insufficient proof.
- [ ] Verify the integrated worker on both tools. Standalone Muse CLI returned a 1536 x 1024 PNG and a four-second 1280 x 720 H.264 MP4. Model names are Muse-reported. Requested shape can differ from the delivered shape.
- [x] Prepare image and video briefs as editable drafts. Surface requested count, duration and unknown charges before sending. Never estimate provider prices without a reliable source.
- [ ] Follow work through the existing session task, approvals, cancellation, transcript and map.
- [x] Inspect local generated files by session and project folder on demand. Validate regular files, MIME, size, location and revision. No automatic uploads.
- [ ] Compare two alternatives, inspect dimensions and bytes, play clips on demand, refine an image or continue a clip.
- [x] Bind a human decision and rationale to exact bytes, reopen across restarts, revoke and reject stale revisions.
- [ ] Carry an approved choice to an editable implementation draft, project context and browser verification. Keep sessions and project notes separate.
- [ ] Connect the choice to source, linked project dependencies, review and delivery, retaining existing mission limits.
- [ ] Additional polish: image-to-motion draft, responsive preview, accessibility copy, explicit fallback and storage impact.
- [ ] Validate malformed and oversized inputs, traversal, changed files, concurrent decisions, permission changes and session cleanup.
- [ ] Measure idle activity and loaded preview costs. Review rendering at narrow and wide widths in both themes, keyboard, zoom and reduced motion.
- [ ] Run native macOS, Windows and Linux checks, full CI and independent Neon UX, security, correctness and performance review. Resolve findings and recheck the reviewed commit.

## Boundaries

The SDK worker owns the coding session. The pinned CLI exposes media tools that were absent from live SDK sessions. An isolated Node worker uses a separate, confirmed subscription turn with video opt-in restricted to that child process. It checks the exact CLI build and requires one matching successful tool result. Rust checks the call ID against the output before creating a new file. A tool receipt cannot establish cost or guarantee a provider call count. Content from an agent is never proof of a successful generation. The supervisor resolves the current folder, inspects only local output directories, and owns revision-bound decisions. The UI displays a local selection, prepares drafts and hands off to existing review controls. Only an explicitly selected reference is copied into a private working directory. Poll only a running job. No implicit model call. Preserve existing draft text. A rejected or unavailable request must leave existing files untouched.


## QA ledger

- macOS isolated desktop: opened the two real files side by side, played the clip, recorded a choice and inspected its editable handoff. No implementation prompt was sent.
- Linux isolated WebKit desktop: inspected the PNG, saved a decision and opened the draft. Controlled supervisor regression passed on macOS and Linux.
- Windows x64 development package: verified checksums, passed the controlled supervisor test, opened Creative Workspace with the keyboard and inspected the generated PNG. Video playback and signed distribution remain separate checks.
- Five browser widths from 360 to 1440 pixels in light and dark themes. Automated accessibility, approval, error recovery, preservation of existing composer text and horizontal overflow checks.
- Antigravity Neon reviewed the implementation and five screenshots. Follow-up includes desktop peer checks, folder-specific history budgets, cancellable subprocesses, stricter receipt checks, status recovery, chunked video decoding and responsive layout changes.
- A second Neon review identified process ownership, stale comparison lists, guard order and preview rendering issues. The worker now waits for its supervisor-owned process group or Windows job. Validate reference bytes before replacing the prior receipt. Retain the original when reviewing a variation.
- Linux arm64 debug supervisor, 48 reads of a 1.4 MiB PNG in four batches. Median request time per batch ranged from 47.7 to 54.0 ms. RSS moved from 18,680 to 32,972 KiB after three seconds idle. Listing names took 0.4 ms and included no media bytes. This excludes the webview and model host.
- Outstanding: integrated subscription trial, end-to-end reference editing, final CI, final native interaction and the remaining workflow checks above.
- Controlled integration on macOS with the production supervisor and worker, a synthetic account and a stand-in CLI: successful image import, selected reference to video handoff, refusal of stale bytes without losing the prior receipt, mismatched output refusal and cancellation with no extra project asset. The live worker contract remains unproven.
- Neon follow-up prompted coverage for keeping either comparison slot as a reference, explicit disclosure state, stale-status recovery, scoped polling and model validation. The five-width suite passed after the changes. Windows-target Clippy passed with all targets after moving the handle check above the test module.
- Handoff QA at 480 and 1440 pixels: source, browser verification and review navigation passed. Fixed a clipped Workspace tab and retained the selected project folder when opening change review. A regression check selects the second folder and verifies the review destination. These checks cover navigation, not a live delivery.
