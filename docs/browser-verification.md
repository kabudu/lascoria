# Browser verification

A developer selects a completed task and verifies its result against a specific local preview. Each run gets its own node, linked to the implementation. Consequential browser actions use Attention and Muse's native approvals. Reviewers can inspect the transcript and attach attested evidence to the captured repository revision.

## First milestone

- [x] Probe the installed Muse 1.4.25 host without prompting for system access. Isolated Echo and Meta hosts returned no computer-use grant and refused setup reads with `computerUseUnavailable`.
- [x] Detect the session-scoped Muse capability. Offer explicit setup between turns and report missing access or an unavailable host.
- [x] Enable or disable the pinned host's experimental Computer Use capability for one idle macOS session at a time. Keep macOS setup a user action and leave manual verification available if setup is refused.
- [x] Show browser target, effects and ownership in existing approval views. Keep widening or persisting browser permissions outside this workflow.
- [x] From a completed task, capture its repository and start a linked check against a loopback preview on a supported host. Keep the expected outcome in the check prompt and reuse the Evidence tab to record the observed result.
- [x] Exercise capability and approval rendering in a controlled UI fixture and verify that the installed Echo host refuses setup without disrupting a normal session.
- [x] With the installed macOS Muse host, verify opt-in, same-ID retry, per-session isolation, revocation, and compatibility with dedicated workers and an explicit host opt-out.
- [ ] Validate one real approval, failure, fix, rerun and revision-bound result in a native app with a host that grants the capability.

The preview address is an input constraint for the verification task. Muse and the OS enforce browser permissions. The preview can use a different build, so a repository fingerprint alone cannot prove what the preview served. Report that distinction when recording evidence. The first milestone excludes automatic screenshot retention, a custom browser driver, external sites, and native Windows or Linux Computer Use.

## Follow-up after native host validation

- [ ] Support selected screenshots as opt-in evidence, with a retention limit and an explicit delete action.
- [ ] Save a repeatable browser journey when the native driver exposes stable action identities. Preserve observed steps in the transcript meanwhile.
- [ ] Verify genuine browser ownership and takeover through two isolated Muse sessions before advertising handoff.

## Native capability refusal

Muse 1.4.25 withholds Computer Use unless its experimental gate is enabled. Isolated Echo and Meta hosts grant the capability when the Muse process receives `MUSE_EXPERIMENTAL_CUA=1`. Lascoria negotiates it only after the user enables it for one idle macOS session, and respects an explicit environment opt-out. Enabling or turning it off reconnects only that session. Muse requires an unlocked local Mac session to start its helper and handles its own macOS permission requests. Turning it off in Lascoria removes access for that session without changing macOS grants. If setup is unavailable or refused, developers can capture the revision, open the loopback preview themselves, and record the result in Evidence. See the [Muse setup protocol](https://meta-models.github.io/muse-code-sdk/1.4/generated/msp/methods/computerusesetup-read/).
