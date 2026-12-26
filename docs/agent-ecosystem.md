# Agent Ecosystem, v0.20.0

## Goal

Equip a Muse session for a real project, see exactly what changes before launch and reuse a successful team. Start with one ordinary session by default. Keep the map primary, with setup in Settings and review on selection.

## Implementation and acceptance

Start from v0.19.0. Probe the pinned Muse CLI and SDK with synthetic projects, then implement the supervisor contract, session integration and progressively disclosed controls. Keep the user’s existing Muse configuration intact. Distinguish settings for new launches from access already held by running agents. Verify each item against a real boundary before marking it complete.

### Profiles and scope

- [x] 01 Save named specialists with instructions and access preferences.
- [x] 02 Build and edit visually with a launch preview.
- [x] 03 Offer reviewer, frontend, architecture and QA starting points.
- [x] 04 Apply per-profile model and reasoning preferences.
- [x] 05 Clone without mutating the original.
- [x] 06 Bind project profiles to the intended project.

### Skills and plugins

- [x] 07 Search Muse and local skills, explain origin and active resolution.
- [x] 08 Edit reusable skills with scope, validation and conflict checks.
- [x] 09 Discover marketplace entries and manage marketplace sources.
- [x] 10 Install, update, disable and remove plugins.
- [x] 11 Inspect skills, hooks and tools before activating.
- [x] 12 Detect conflicting definitions and stale edits.

### Tools and access

- [x] 13 Configure MCP integrations.
- [x] 14 Surface health, errors and recovery on demand.
- [x] 15 Inspect available tools and what they do.
- [x] 16 Test a connection before assigning it.
- [x] 17 Limit added capabilities to selected profiles and projects.

### Coordinated work

- [x] 18 Save a reusable team and launch its members.
- [x] 19 Reuse an ordered workflow with specialist responsibilities.
- [x] 20 Reuse mission objectives and acceptance criteria.
- [x] 21 Suggest assignments with a reason based on the task and project.
- [x] 22 Review selected context before handing work to another specialist.
- [x] 23 Import and export a credential-free configuration with review.

### Trust and results

- [x] 24 Preview effective permissions, scope and external access.
- [x] 25 Revoke trusted capabilities without affecting unrelated projects.
- [x] 26 Inspect and restore configuration revisions.
- [x] 27 Attribute observed tools, integrations and skills.
- [x] 28 Compare completion, duration, retries, tokens and reported cost.
- [x] 29 Identify repeated instructions and context overhead.
- [x] 30 Recommend changes from observed outcomes without applying them automatically.

## Gates

- [x] Exercise two projects and an excluded third. Import, review, run, interrupt, resume, revoke, recheck, export and re-import. Verify project separation, unchanged sources and no silent retries.
- [x] Test malformed inputs, replay, stale revisions, permission boundaries, rollback, secrets and cancellation. Review CPU, memory, bounded scans and startup.
- [x] Inspect light and dark themes, keyboard focus, error recovery, narrow windows, footer spacing and long content. Check native macOS and Linux separately from browser fixtures. Windows validation runs in hosted CI.
- [x] Independent Neon design and final implementation reviews, resolve findings and revalidate.
- [ ] Run full local and hosted validation and record evidence in the draft PR. Keep live subscription acceptance separate from controlled tests.

## Evidence

- Neon reviewed the trust design before implementation. Profile history contains definitions only. Restored specialist sessions are archived. The live binding is separate from the editable profile.
- Rust Clippy and TypeScript passed on the first integrated build. The controlled Muse test in test/architecture.test.js verified profile and skill injection, rejection for two other projects, stale revisions, replay, permission mismatch and archive.

- Native macOS arm64 at 1440 by 908 and Linux arm64 at 838 by 665 exercised Settings, role creation, review, the Muse catalog and New session. The isolated desktop used the real supervisor and Muse SDK with a controlled loopback provider. Windows remote desktop was unavailable on the first attempt.
- The controlled provider tests passed on macOS and Linux. A second project received neither the instructions nor the skill from the first. A third project could not launch the first project's specialist. A local MCP server received discovery only, the tool reached the model after trust, and revocation removed it from the next model request.
- An isolated user catalog exercised real Muse plugin install, replacement detection, activation, update, removal, skill preferences, marketplace add, refresh, discovery, install and removal.
- A second independent Neon review identified a stale specialist after switching launch modes, retained bindings after archive, incomplete marketplace previews and missing handoff selection. The fixes include mode resets, transactional binding removal, a bounded file digest, explicit connection selection at workspace trust and an earlier-results picker.
- Focused browser checks at 375, 820 and 1440 pixels exercised project scope, cloning, team steps, template round trips, launch reset, accessibility and footer clearance.

- All three browser widths passed the specialist fixtures including selecting a prior result, removing a private note, checking only the approved excerpt reached the draft, switching launch type, assignment suggestions and partial token reports. Rust tests exercised forged bindings, invalid URLs, strict schema decoding, Windows line endings and revision eviction.

- Live acceptance used an isolated Muse subscription session. A read-only project specialist and its attached skill supplied different parts of the expected answer. One turn completed with both parts, zero tools and a clean repository.
- A separate cancellation and restart trial confirmed no automatic model requests on resume. The next explicit turn included the original skill once, even after editing the library.
- Neon’s final review led to fixed launch spacing, import error recovery, project switching, partial usage reporting, explicit user plugin scope, discovery stream handling and trusted reconnects. A connected, idle host retains only an exact match to its already active tool set during explicit resume. A lost host cannot restore that consent.
- Rechecked the three Linux integration cases, including mixed-case discovery streams, trusted resume and subsequent revocation. Native dark Linux and both macOS themes passed. All three browser widths passed including missing totals and correcting invalid JSON.
- Five controlled Linux arm64 sessions on the initial candidate passed the five-minute Stage C gates. Full and conditional status reads took 74.2 and 10.3 ms at p95. Control processes averaged 90.3 MiB RSS and 0.32% of one core. The whole tree including Muse averaged 1.55 GiB RSS and 89% of one core. These are VM observations without a GUI. The isolated subscription trial overlapped part of the window, so these are not dedicated-machine baselines.
- Neon’s follow-up found that adding internal connection IDs to the journal broke exact retries. The regression test failed before the fix and passed afterward. The supervisor now attaches the active connections only to the worker request. Retrying returns the same receipt and generation, while a changed payload is rejected.
- The initial local saturation run exceeded the time limit while native QA was running. Keep the final CI pass separate from those workloads. Final per-commit CI results belong in the pull request.

## Behaviour and limits

- Settings > Agents & integrations keeps specialist instructions separate from Muse shortcuts. User plugin changes affect future loads across projects. Workspace trust can also enable repository hooks. No team step starts without normal session launch.
- A connection is a Streamable HTTP endpoint using HTTPS or local HTTP. No command, credential or header is imported. Discovery lists at most 64 tools, reads at most 256 KiB and never calls a tool. A configured server may still be offline. Test it on demand. A fresh launch requires new workspace consent. Revoke trust to end tool access, or archive to end a session.
- Sharing copies starter roles, known model preferences, effort and team order. It drops project identities, instructions, skill bodies, custom names, connections and private mission text. Custom roles become reviewers, and imported roles begin read-only. Review the project before confirming.
- The library holds at most 44 KB of current definitions and six revisions. Results use at most eight pages of retained events. Outcome counts describe recent observations and session totals reflect what Muse reported.
