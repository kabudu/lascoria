# Lascoria roadmap

**Next: v0.22.0, Living Operations.** [Living Delivery](https://github.com/kabudu/lascoria/releases/tag/v0.21.0) shipped in v0.21.0.

Our goal for v1.0.0 is a **Spatial Development Environment**. Select a component on the map, describe a change, see how work spreads across projects, intervene and verify the outcome. A developer should be able to take over from an agent at any point and return weeks later to understand why a decision was made.

## Release sequence

Use this table to answer what comes next. These are planning targets, with no promised dates. The [release inventory](docs/release-readiness.md) owns implementation status and [implementation progress](docs/implementation-progress.md) records evidence. An unchecked item below describes future work.

| Target | Milestone | What a developer should be able to do |
| --- | --- | --- |
| v0.19.0 | [Project Intelligence](#project-intelligence) | Understand a proposed change across repositories before editing. |
| v0.20.0 | [Agent Ecosystem](#agent-ecosystem) | Equip an agent for a project and see what access it has. |
| v0.21.0 | [Living Delivery](#living-delivery) | Review, ship and verify a change, with a way back. |
| v0.22.0 | [Living Operations](#living-operations) | Trace a production problem to a change and check the remedy. |
| v0.23.0 | [Personal Workspace](#personal-workspace) | Make the workspace a dependable everyday development environment. |
| v1.0.0 | [Spatial Development Environment](#spatial-development-environment) | Complete the whole journey without losing context. |

## Project Intelligence

See the [implementation checklist](docs/project-intelligence.md) and [validation evidence](https://github.com/kabudu/lascoria/pull/76). The controlled comparison measures input size, not actual token savings.

Build on [Living Architecture](docs/living-architecture.md), [Living Workspace](docs/living-workspace.md) and Studio's existing search. Start with one question: **What would replacing our authentication provider affect?**

- [ ] Give newcomers a map of entry points, services, ownership and tests, with links to the source.
- [ ] Keep architectural knowledge current as code changes. Surface drift from reviewed boundaries and distinguish observed links from inferences.
- [ ] Find related work by meaning across explicitly linked projects. Respect folder access and remove results when access is withdrawn.
- [ ] Suggest important decisions for review. Connect each accepted decision to its rationale, alternatives, source revision and subsequent corrections.
- [ ] Learn project conventions and engineering preferences from reviewed examples. Let developers inspect, correct and retire them.
- [ ] Simulate a change on the map before writing files. Show affected callers, services, tests and decisions, including gaps in coverage.
- [ ] Recognise recurring defects and link to previous fixes and their verification. Explain why a match was suggested.
- [ ] Show the source and freshness of each result. Flag stale or contradictory evidence and offer a way to resolve it.
- [ ] Select small, relevant excerpts for Muse. Show what will be sent, allow exclusions and measure token savings against equivalent completed tasks.

**Acceptance journey.** Link two repositories and leave a third outside the project. Explore the authentication change, follow a dependency to its source, correct a stale decision and inspect the draft. Reopen the project and repeat. The correction must persist, excluded material must stay out of search and the draft, and the simulation must leave working files unchanged.

## Agent Ecosystem

See the [implementation and acceptance checklist](docs/agent-ecosystem.md).

- [ ] Discover, install, update and remove Muse plugins and marketplaces. Preview the skills, hooks and tools they introduce.
- [ ] Create and manage skills by user, project or plugin. Explain which version is active in a session and how conflicts are resolved.
- [ ] Configure and monitor MCP servers, custom tools and integrations. Show unavailable capabilities and recovery actions.
- [ ] Save agent specialisations, workflows and mission templates with project-specific capability profiles.
- [ ] Review permissions and trust before activation. Detect conflicting settings edits and support revocation.
- [ ] Share reviewed configurations without credentials. Show capability usage, outcomes and cost where reported.

**Acceptance journey.** Import a review template into one project, inspect its access, run it, disable a capability and verify that another project is unaffected. Keep Muse Code as the execution engine.

## Living Delivery

See the [35-item implementation and acceptance checklist](docs/living-delivery.md).

Extend [selective staging](docs/staging.md), [review to delivery](docs/review-to-delivery.md), [PR follow-through](docs/pr-follow-through.md) and [parallel delivery](docs/parallel-delivery.md).

- [ ] Explore branches, commits and worktrees alongside owning tasks and agents. Create, switch, rename and delete branches with dirty-worktree safeguards.
- [ ] Compare revisions and review changes inline. Link feedback to the exact revision and responsible task.
- [ ] Guide merges and conflict resolution beyond PR base updates. Preserve local work and explain how to abort or recover.
- [ ] Honour configured repository hooks and commit signing after reviewing execution and trust requirements. Report failures clearly.
- [ ] Investigate CI failures from a task, inspect logs and verify the corrected revision.
- [ ] Prepare semantic versions and changelogs, review artifacts and choose a deployment environment.
- [ ] Approve consequential actions separately. Verify what was deployed, reconcile uncertain outcomes before retrying and rehearse rollback.

**Acceptance journey.** Deliver two overlapping changes through a failed check, a conflict and a test deployment. Recover a lost acknowledgement without a duplicate push or deployment. Verify rollback against the previous release.

## Living Operations

See the [implementation and acceptance checklist](docs/living-operations.md).

- [ ] Connect explicitly selected monitoring sources with read-only access by default. Bound retention and redact sensitive data.
- [ ] Place service health, errors, regressions and performance changes alongside deployment history.
- [ ] Connect an incident to candidate changes, source, decisions and tasks. Show confidence and competing explanations.
- [ ] Open an investigation mission and reproduce the failure locally with sanitised inputs.
- [ ] Compare a proposed fix with rollback, verify recovery after release and carry reviewed lessons into project knowledge.

**Acceptance journey.** Investigate a simulated production slowdown, reproduce it locally, verify the remedy and retain the evidence. Observation alone must never change production.

## Personal Workspace

- [ ] Add advanced navigation, refactoring and multi-file search and replace with reviewed edits.
- [ ] Personalise shortcuts, commands, themes and accessibility preferences. Support keyboard-only use.
- [ ] Save perspectives and workspace snapshots. Restore open work, selections and unsaved edits safely after interruption.
- [ ] Support remote development environments with clear execution location and access boundaries.
- [ ] Configure personal automations and securely transfer preferences without copying secrets.
- [ ] Make offline behaviour predictable, simplify the interface across workflows and improve startup, CPU and memory use on large projects.

**Acceptance journey.** Move between local and remote work, disconnect during a task, restart and recover the same context. Confirm outstanding approvals remain visible and commands are never silently repeated.

## Spatial Development Environment

Use one realistic project throughout the v1.0.0 acceptance trial.

- [ ] Understand an unfamiliar codebase, propose a substantial architectural change and coordinate agents across repositories.
- [ ] Take over an edit, run and debug the application, compare previews and verify the fix.
- [ ] Review, commit, deploy and confirm the intended revision is running.
- [ ] Investigate an incident, recover and return later to reconstruct the decisions from retained evidence.
- [ ] Validate installation, upgrades, signing, accessibility, security, crash recovery, data integrity and resource use on macOS, Windows and Linux. Track Windows Authenticode separately from updater signatures.

### Quality throughout

Keep the constellation primary. Reveal detail through selection and zoom, reuse Studio and the inspector, and reserve interruptions for decisions or failures requiring action. Keep background activity quiet and local work bounded.

Repeat the same coding tasks against the same repository and Muse model. Record time to find work, intervene, verify and deliver, plus missed failures, recovery errors, repeat use, token use, startup, CPU and memory. Compare with the prior release. Review narrow windows, keyboard focus, light and dark themes, scrolling, footer spacing and error states on each supported platform.

## Proposals awaiting a scheduling decision

These ideas are preserved for review. They do not change the sequence above.

| Proposal | Additional scope to evaluate |
| --- | --- |
| Living Changes | Spatial time travel through historical architecture, agents, decisions, checks and available previews. Explore a revision in isolation. Evaluate semantic diffs, review by agent or period, overlap prediction, stashing, selective recovery, rebase and cherry-pick alongside Living Delivery. |
| Living Environments | Detect dependencies and runtime versions, manage tools, secrets and environment profiles, orchestrate containers and services, diagnose ports and reproduce isolated environments. Build on local launch controls in Living Runtime. |
| Living Intelligence | The core scope belongs to Project Intelligence. Evaluate proactive suggestions and natural-language exploration against the cost of interruptions. |
| Living Workspace 2.0 | Evaluate semantic zoom, focus mode, adaptive panels, unified search and transitions between the map, Studio and delivery alongside Personal Workspace. |
| Release candidate | Evaluate a dedicated stabilisation release. Keep onboarding, documentation, independent review, publisher signing and performance testing in the v1.0.0 acceptance work regardless of numbering. |

Other candidates remain open: additional decision providers, a [Rust Muse adapter](docs/rust-sdk-assessment.md) subject to parity, dependency scheduling beyond [Autonomous Missions](docs/autonomous-missions.md), automatic acceptance of evidence with defined trust boundaries, and passphrase-protected backups and exports.

## Shipped foundations

See the [changelog](CHANGELOG.md) for individual releases and fixes.

| Versions | Foundation |
| --- | --- |
| v0.2.0 to v0.5.0 | Selective staging, guided delivery, PR feedback, handoffs and conflict recovery. |
| v0.6.0 to v0.7.0 | [Project Mission](docs/project-mission.md) and [Explore alternatives](docs/explore-alternatives.md). |
| v0.8.0 to v0.9.0 | [Browser verification](docs/browser-verification.md), [computer use](docs/computer-use.md) and [reusable project checks](docs/browser-reproduction-roadmap.md). |
| v0.10.0 to v0.12.0 | Living Architecture, Continuous Intelligence and Autonomous Missions. |
| v0.13.0 to v0.15.0 | Living Workspace, [Creative Workspace](docs/creative-workspace.md) and [Living Studio](docs/living-studio.md), including the editor and interactive terminal. |
| v0.16.0 to v0.18.0 | [Usage insights](docs/usage-insights.md), [Living Agents](docs/living-agents.md) and Living Runtime, including local Node.js tracing and debugging. |

## Roadmap decisions

Before changing a target, record the proposed change separately. When the project owner agrees, update the sequence and append a dated entry with the previous target, new target, reason and affected scope. Link the implementation checklist when work starts. Only mark features shipped after publication and link the evidence. Patch releases do not automatically move milestones.

| Recorded | Decision and reason |
| --- | --- |
| 2026-12-25 | Reconciled the original v1.0.0 vision with shipped releases. Spatial Editor and Spatial Runtime became parts of Living Studio and Living Runtime. Creative Workspace, Usage Insights and Living Agents occupied earlier proposed slots. |
| 2026-12-25 | Retained the sequence proposed before v0.18.0. Earlier Production Workspace and Continuous Delivery ideas span Living Delivery and Living Operations. Personal development and extensibility span Personal Workspace and Agent Ecosystem. |
| 2026-12-25 | Kept the later alternative v0.19.0 to v0.25.0 sequence as proposals. It would have displaced Project Intelligence with Living Changes and dropped a dedicated operations milestone without an agreed change. |
| 2026-12-26 | After v0.19.0 shipped, start the agreed 30 Agent Ecosystem improvements in v0.20.0. The sequence to v1.0.0 is unchanged. |
| 2026-12-27 | Begin Living Delivery with the agreed 35 improvements, including selected Git history and recovery capabilities from Living Changes. No release sequence change. |
| 2026-12-28 | Begin the 35 Living Operations improvements and scoped spatial incident replay. Personal Workspace remains next. |
