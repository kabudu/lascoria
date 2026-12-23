# Roadmap

Updated 22 December 2026. The source and binary releases are public. The [release-readiness backlog](docs/release-readiness.md) tracks implementation and acceptance.

## Living Runtime (v0.18.0, in development)

Follow a local request to the source, step through a function and rerun the check from the same task. See the [plan and acceptance evidence](docs/living-runtime.md).

## Living Agents (v0.17.0)

[Guide work from the map](docs/living-agents.md). Select the helper or workflow step that needs attention and act there. Explore a different direction without losing the original conversation.

## Usage insights (v0.16.0)

Follow a usage spike back to its project, task and model calls. See the [exploration and implementation plan](docs/usage-insights.md).

## Living Studio (v0.15.0)

Move from a task to its source, local preview and terminal. Bring selected project knowledge back to Muse in a focused draft. See the [implementation and acceptance plan](docs/living-studio.md).

## Creative Workspace (v0.14.0)

Compare visual alternatives and bring a reviewed asset into implementation and verification. See the [acceptance checklist](docs/creative-workspace.md).

## Living Workspace (v0.13.0)

Carry reviewed knowledge between sessions, coordinate independent projects and explore connected source on the map. See the [implementation plan and acceptance checklist](docs/living-workspace.md).

## Autonomous Missions (v0.12.0)

Turn a project goal into a plan, choose how ready work starts and review results before delivery. Existing projects stay manual by default. See the [25-item checklist](docs/autonomous-missions.md).

## Continuous Intelligence (v0.11.0)

Workspace insights uses local activity to surface possible regressions, affected files, overlapping work and completed dependencies. Choose which suggestion to investigate or dismiss.

## Living Architecture (v0.10.0)

Trace dependencies, review the impact of a change and select context for Muse. The [implementation checklist](docs/living-architecture.md) covers the ten workflows.

## Project Mission (v0.6.0)

Shipped in v0.6.0. Give a saved project a shared goal and a spatial plan, see which tasks are ready or need input, and rehearse committed changes together in a dedicated worktree. A separate Muse session reviews the tested diff, and findings go back to the tasks that own them. The [Project Mission checklist](docs/project-mission.md) tracks validation.

## Explore alternatives

Targeted for v0.7.0. Compare two approaches to one mission task from a shared Git baseline. Give each approach its own Muse session, compare the diff and the same check, then record which result to carry forward and why. See the [implementation plan and checklist](docs/explore-alternatives.md).

The proposed items below are candidates for future releases. An item moves into the release-readiness checklist when scheduled, with its own acceptance criteria.

## Git delivery (after D1)

Shipped in v0.2.0: in isolated task worktrees, stage and unstage whole files or individual hunks and commit exactly the staged content ([selective staging](docs/staging.md)). Commits never push automatically; hooks and commit signing are not run. Shipped in v0.3.0: [guided review to delivery](docs/review-to-delivery.md), with current validation, reviewed pushes and GitHub pull requests through the GitHub CLI, using the user's own credentials. Proposed:

- Show and switch branches, with clear warnings before anything changes the working tree.
- Add broader branch merge and conflict workflows after the v0.5.0 PR base-update flow.
- Respect repository hooks and commit signing where the user has set them up.

## Pull request follow-through

Shipped in v0.4.0: PR observations and feedback in the task inspector, with blocking review and check results in Attention. The [technical plan and checklist](docs/pr-follow-through.md) track acceptance.

## Parallel delivery (v0.5.0)

Shipped in v0.5.0: task delivery cues, revision-bound task handoffs, file overlap between isolated worktrees, and reviewed PR base updates with conflict recovery. The [implementation checklist](docs/parallel-delivery.md) records the three-session acceptance workflow.

## Editing and terminal (after D2)

Shipped today: open a session's folder or a changed file in the user's own editor; test commands run in a bounded, non-interactive runner. Proposed:

- An embedded editor for quick changes without leaving Lascoria.
- An interactive terminal tied to a session's folder, with the same process-tree cleanup as test commands. The current runner stays bounded and non-interactive.

## Muse capabilities management (D5)

Shipped today: native skill discovery, selection and requested/observed attribution (R9, still incompletely validated). Proposed:

- Turn skills on or off for the user, a project or a plugin through Muse's native activation controls.
- Browse, install and update plugins and marketplaces, and show which hooks and MCP servers they add.
- Show and change Muse settings that affect sessions, with the same revision and conflict handling as the rest of Settings.

## Windows publisher signing

- Add Authenticode publisher signing for the Windows app and installer, with secure key/service ownership and native validation. Current Windows installers are not publisher-signed; their updater artifacts are signed. Until signing ships, Smart App Control and managed policies that refuse unsigned apps can block installation.

## Browser verification

Connect a local preview check to the task and revision it verifies. Reuse Muse's approval flow in Attention and retain the observed result for review. See the [implementation plan and acceptance checklist](docs/browser-verification.md).

## Show Muse and project checks (v0.8.1 and v0.9.0)

Show Muse a browser problem and verify the fix with the same check. Promote proven checks to a project library, compare alternatives and verify the integrated changes. See the [implementation plan and running checklist](docs/browser-reproduction-roadmap.md).

## Other candidates

- A Rust-native Muse protocol adapter, only after it passes the parity gates in the [SDK assessment](docs/rust-sdk-assessment.md). The official SDK stays the production path until then.
- A dependency-aware task scheduler and automatic evidence acceptance, once their meaning and trust boundaries are agreed.
- Optional passphrase encryption for backups and exports (security finding F5).
