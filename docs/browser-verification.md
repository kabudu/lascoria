# Browser verification

A developer selects a completed task and verifies its result against a specific local preview. Each run gets its own node, linked to the implementation. Consequential browser actions use Attention and Muse's native approvals. Reviewers can inspect the transcript and attach attested evidence to the captured repository revision.

## First milestone

- [x] Probe the installed Muse 1.4.25 host without prompting for system access. Isolated Echo and Meta hosts returned no computer-use grant and refused setup reads with `computerUseUnavailable`.
- [x] Detect the session-scoped Muse capability. Offer explicit setup between turns and report missing access or an unavailable host.
- [x] Show browser target, effects and ownership in existing approval views. Keep widening or persisting browser permissions outside this workflow.
- [x] From a completed task, capture its repository and start a linked check against a loopback preview on a supported host. Keep the expected outcome in the check prompt and reuse the Evidence tab to record the observed result.
- [x] Exercise capability and approval rendering in a controlled UI fixture and verify that the installed Echo host refuses setup without disrupting a normal session.
- [ ] Validate one real approval, failure, fix, rerun and revision-bound result in a native app with a host that grants the capability.

The preview address is an input constraint for the verification task. Muse and the OS enforce browser permissions. The preview can use a different build, so a repository fingerprint alone cannot prove what the preview served. Report that distinction when recording evidence. The first milestone excludes automatic screenshot retention, a custom browser driver, external sites, and native Windows or Linux Computer Use.

## Follow-up after native host validation

- [ ] Support selected screenshots as opt-in evidence, with a retention limit and an explicit delete action.
- [ ] Save a repeatable browser journey when the native driver exposes stable action identities. Preserve observed steps in the transcript meanwhile.
- [ ] Verify genuine browser ownership and takeover through two isolated Muse sessions before advertising handoff.

## Native capability refusal

Muse reports `computerUseUnavailable` even on a read-only setup query when its Computer Use gate is off. Isolated Meta and Echo sessions on the installed 1.4.25 build both returned this refusal before requesting macOS access. Lascoria now forwards the supported setup operations through the desktop bridge. When the host declines the capability, developers can capture the revision, open the loopback preview themselves, and record the result in Evidence. This path neither grants macOS permissions nor launches a Muse turn. See the [Muse setup protocol](https://meta-models.github.io/muse-code-sdk/1.4/generated/msp/methods/computerusesetup-read/).
