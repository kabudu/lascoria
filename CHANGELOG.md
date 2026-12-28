# Changelog

User-visible changes in Lascoria. Detailed development and validation records live in [implementation progress](docs/implementation-progress.md).

## Unreleased

## 0.22.0 - 2026-12-28

- **Living Operations** connects service health to changes on your map. Replay an incident, investigate with Muse and check whether a release restored performance.

## 0.21.0 - 2026-12-27

- **Living Delivery** connects branch history, change review, checks, releases and deployments to the work on your canvas.

## 0.20.0 - 2026-12-26

- **Agents & integrations** in Settings lets you equip a specialist with reusable instructions, choose a model and review access before launch. Save team steps and pass selected results to the next session.
- Explore Muse skills and plugins, test tool connections and compare observed results across specialists.

## 0.19.0 - 2026-12-26

- **Explore impact** in Architecture. Trace a proposed change through linked folders, follow imports and tests, review decisions that may be out of date and choose exactly which excerpts to add to your Muse draft.

## 0.18.0 - 2026-12-24

- Trace local Node.js requests to source, step through a saved JavaScript file and run tests with coverage in Studio.
- Inspect process resources and SQLite snapshots. Compare visual changes and review browser request timings in Preview.

## 0.17.0 - 2026-12-22

- Guide a helper directly, pause a workflow or retry a failed step from the task inspector.
- Fork a conversation at a completed turn or start a linked side chat in the same folder.
- Ask for a recap, review a session goal, queue a follow-up or manage a running tool.

## 0.16.1 - 2026-12-20

- Keep Muse background reminders out of the command palette. You can still inspect them in the transcript under Background activity.
- Read formatted release notes in What’s new and open the changelog for the offered version.

## 0.16.0 - 2026-12-20

- Open Usage insights from the workspace menu or type `/insights`. Compare token use, tools and media across dates and follow a spike back to a project or task.
- Export selected observations, pause collection, choose a retention period or clear local history independently of your sessions.
- Update the Muse CLI and SDK pairing to 1.5.1.

## 0.15.0 - 2026-12-19

- Open Studio from a task to edit files, run local scripts, inspect a preview and compare changes.
- Search across source, project decisions and recent messages. Review the exact context to include in a Muse draft.
- Recover background connections quietly and keep interrupted work visible.

## 0.14.0 - 2026-12-18

- Create images and short videos with a Muse subscription, animate a still or continue a clip.
- Compare alternatives side by side and approve the exact file you reviewed.
- Bring the approved asset into an editable Muse draft, then check the result in the browser.

## 0.13.0 - 2026-12-17

- See active projects together, follow work that needs attention and save canvas views.
- Link project missions to a shared outcome with prerequisites and limits on new starts.
- Read connected source files side by side and preview which components a proposed change may affect.
- Keep project decisions, review relevant checks and prepare an editable Muse draft with selected context.

## 0.12.0 - 2026-12-16

- Ask Muse to draft a Project Mission in a read-only session. Review the proposed tasks, add prerequisites and choose which decisions each session receives.
- Start tasks yourself or let Lascoria start ready work within time, usage and concurrency limits. Pause new starts or hold a task for a decision.
- Follow active work on the map, jump to questions and review each task’s evidence before delivery.

## 0.11.0 - 2026-12-13

- Open Workspace insights from Attention or the command palette to compare a failing check with an earlier pass and review the likely impact of file changes.
- Jump to sessions working on the same files or review a handoff when a linked task finishes.
- Dismiss suggestions and bring them back without interrupting active work.

## 0.10.0 - 2026-12-13

- Open Architecture from Canvas tools to trace imports, find related tests and spot overlapping changes across sessions.
- Pin files and save project decisions. Choose which details to include in an editable Muse draft.
- Follow source references in answers, explore earlier commits and check whether validation still applies.
- Keep the workspace usable while a session starts, preserve your position during staging and keep push reviews open through status refreshes.

## 0.9.1 - 2026-12-11

- Review and reclaim storage from retired Git worktrees, browser check scratch files and interrupted Muse Code downloads. Open Clean up storage from the workspace menu or command palette.

## 0.9.0 - 2026-12-10

- Save a verified browser journey as a project check and rerun it from later isolated sessions.
- Compare the same journey across Explore alternatives and the Project Mission integration worktree. See the first differing step and see when changes call for another run.
- Prepare a reviewed handoff from a failing check or export the journey as a Playwright test.

- Record a short sequence of named button presses in a local browser preview. Review the recorded steps and replay them against the visible result you expect.
- Turn a reproduced issue into a reviewed prompt for Muse in an isolated Git worktree, then rerun the saved check after the fix.
- Compare a committed static site at the original and fix commits, with each result labelled by the commit served.

## 0.8.0 - 2026-12-07

- Share one desktop window with Muse. macOS, Windows and Linux X11 support observation and named button presses. Wayland supports observation through the system picker.
- Choose Muse’s Unrestricted profile for a session or save it as the default. Lascoria asks for explicit confirmation for each Unrestricted launch and for saving it as the default.

- Choose Muse Ember in new standalone or Project sessions, or switch to it from the session model picker when Muse offers it. Update the supported Muse Code and SDK pair to 1.4.28.
- Open and focus a dedicated local browser preview from the task inspector. Let Muse check a button with one-time approval and see the result alongside the captured revision.
- Reuse browser verification steps, keep selected screenshots alongside the check and record manual observations when native Computer Use is unavailable.
- Keep large Muse sessions responsive by paging transcripts, reducing repeated work and isolating slow readers and oversized checkpoints.

## 0.7.1 - 2026-12-02

- Keep active Muse turns connected when diagnostic traffic grows, so pending questions and approvals remain actionable.

## 0.7.0 - 2026-12-01

- Explore two approaches to a mission task in separate Muse worktrees from the same commit. Compare their changes and shared check results, then record which approach to carry forward.

## 0.6.0 - 2026-11-25

- Plan a project on a shared mission canvas. Assign tasks to Muse sessions, link dependencies, and see which tasks are ready, need input, or depend on results that have changed.
- Rehearse committed changes together in a dedicated worktree. Resolve conflicts, run tests, and send the tested diff to a separate read-only Muse session for review. Route findings to the tasks that own them.
- Keep canvas controls clear of the inspector header in narrow windows, with the controls collapsed or expanded.

## 0.5.0 - 2026-11-24

- Show PR review, CI and base conflicts on the owning task card, with direct access to the right Workspace folder.
- Link tasks across local Muse sessions and add a selected diff excerpt, verified test result or decision to the receiving draft after reviewing its source revision.
- Compare isolated worktrees from the same repository and show when tasks change the same paths.
- Preview PR base changes, resolve or abort conflicts in the isolated worktree, and run fresh checks before pushing the update.

## 0.4.0 - 2026-11-24

- Follow GitHub pull requests from the Workspace tab. See failed checks and change requests in Attention, and preview selected feedback before adding it to the original Muse draft.
- Answer a blocking question or review a permission request from the Attention panel. Jump straight to the task that needs you.
- Update to Muse Code 1.4.25. Local agent messaging uses explicit, revocable trust for the current workspace and a separate permission for each connected pair. Manual sharing stays available.

## 0.3.0 - 2026-11-08

- Deliver work from an isolated task's Workspace tab with one next step at a time: check the changes, send a failing check to Muse, stage, commit, push and open a pull request. Test results count only for the exact files they ran on. Push and pull requests show the destination, branch and commits first, use your own Git and GitHub CLI sign-in, never force-push and never open a duplicate.
- Make larger maps easier to read: clearer task names, who owns each task, subtasks folded into their task's card, and Next to review (⌘J or Ctrl+J) to go straight to what needs you. Folding never hides work that needs attention.

## 0.2.0 - 2026-11-05

- Stage and unstage whole files or individual hunks in an isolated task's Workspace tab, preview the exact commit content and commit only what is staged; unselected edits stay in the worktree. Actions are refused, with nothing changed, if files or the index changed after the list loaded. Commits still never push and do not run hooks or signing.

## 0.1.9 - 2026-11-03

- Make working tasks and helper agents easier to spot with a moving activity bar; waiting, disconnected and finished nodes stay still.
- Keep long node titles readable with a two-line ellipsis.
- Add visible session-header controls for model/effort and native permission profiles, with confirmed scoped changes and saved defaults for new sessions.
- Separate approval policy from sandbox capabilities, show effective access, and offer an explicit sandbox capability check through Muse.
- Upgrade the pinned Muse CLI/SDK pair to stable 1.4.14 and verify onboarding against the matching vendor manifest and schema.

## 0.1.8 - 2026-11-02

- Connect successive tasks with distinct session-order curves and keep current work easy to reveal.
- Place new task cards in available viewport space around panels, preserve saved positions, and show explicit offscreen navigation.

## 0.1.7 - 2026-10-26

- Hide archived sessions from the canvas and inspector when Show archived sessions is off; switch to unarchived work or show a clear empty state.

## 0.1.6 - 2026-10-26

- Keep Archive in the Sessions panel header and hide archived sessions unless Show archived sessions is enabled.
- Prevent workspace labels and session details painting over floating-panel headers.

## 0.1.5 - 2026-10-25

- Update Tokio to address RUSTSEC-2026-0386.

- Add a header shortcut for subscription usage, with current and weekly allowance and freshness information.
- Automatically finish older background-service updates when work is idle, preserving conversations and drafts and offering a retry if needed.

## 0.1.4 - 2026-10-23

- Fix universal macOS update discovery and add a direct macOS Check for Updates menu command.
- Show updates in a focused dialog with a persistent toolbar action and quiet checks every six hours.
- Update a transitive cryptography dependency to address RUSTSEC-2026-0385.

## 0.1.3 - 2026-10-22

- Make token use easier to scan with separate session, task and context figures and an expandable breakdown.
- Add a direct session-archive action in the Sessions panel with confirmation and compatibility guidance.

- Replace notification and background-activity checkboxes with accessible, aligned toggles that remain readable with wrapped labels.

## 0.1.2 - 2026-10-22

- Provide one universal macOS download for Apple Silicon and Intel, including the complete runtime.

### Fixed

- Retry transient macOS installer ticket-verification failures without relaxing signature or notarization checks.

## 0.1.1 - 2026-10-22

Initial release.

### Added

- Spatial workspace with draggable tasks, curved connections, zoom, panning and collapsible panels.
- Muse Code sessions with subscription login, optional API keys, model and effort controls, and reported usage.
- Projects spanning multiple folders, file attachments and local session-to-session messaging.
- An attention queue for questions and permissions, alongside transcripts, diff inspection and revision-bound evidence.
- Editor handoff, isolated task workspaces and optional decision assistance with your own provider keys.
- Checkpoint recovery, Muse onboarding and signed updater support.

### Compatibility

- Targets macOS, Windows and Linux. Windows publisher signing is deferred for the first release; security policies may block unsigned installers.
- Updates pause active work and retain checkpoints. Uncertain actions are not automatically replayed.

See the [release notes](docs/releases/v0.1.1.md) for installation and support information.
