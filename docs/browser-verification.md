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

## Next-release checklist

- [x] Keep selected PNG or JPEG screenshots with the browser run and its original snapshot. Preview one at a time and remove them explicitly. The journal retains up to three images per run, 2 MiB per image and 24 MiB total. Backups created before removal can still contain the image.
- [x] Save the ordered browser steps with each completed check so a developer can reuse them on a later revision or copy them into another check in that session. The pinned host provides observed action descriptions and batch step numbers. The developer supplies the repeatable steps and Muse interprets them on each run.
- [x] Surface ownership changes reported by Muse and show the current holder in the one-time takeover approval. Preserve Muse's lock and consent rules.
- [x] Add a Browser card in the task inspector with the reported page details, current check state, a local preview action and an optional saved screenshot. Fetch screenshot data only when requested.
- [ ] Validate the [browser companion](#live-tab-companion) alongside a live Muse check on macOS.
- [ ] Verify genuine browser ownership and takeover through two isolated Muse sessions, including decline, an approved handoff and release.
- [ ] Run physical native visual and permission QA on an unlocked Mac, including narrow windows, light and dark themes, control and focus states, and screenshot selection and removal.

Screenshot evidence uses journal schema 5 so older Lascoria binaries cannot open the data and remove a session while leaving its images behind. Keep a pre-upgrade backup if you need to return to an older build.

## Native capability refusal

Muse 1.4.25 withholds Computer Use unless its experimental gate is enabled. Isolated Echo and Meta hosts grant the capability when the Muse process receives `MUSE_EXPERIMENTAL_CUA=1`. Lascoria negotiates it only after the user enables it for one idle macOS session, and respects an explicit environment opt-out. Enabling or turning it off reconnects only that session. Muse requires an unlocked local Mac session to start its helper and handles its own macOS permission requests. Turning it off in Lascoria removes access for that session without changing macOS grants. If setup is unavailable or refused, developers can capture the revision, open the loopback preview themselves, and record the result in Evidence. See the [Muse setup protocol](https://meta-models.github.io/muse-code-sdk/1.4/generated/msp/methods/computerusesetup-read/).

Muse Code 1.4.25-R9361.1 returned `setup.not_local_interactive` in isolated packaged macOS QA on an unlocked graphical console. Direct SDK requests to `computerUseSetup/check` and `computerUseSetup/start` reproduced the refusal outside Lascoria with the SDK setup capabilities granted. This occurs at Muse setup before it requests macOS permissions. A separate authenticated trial hit the subscription limit. Live Muse acceptance requires both successful setup and available subscription quota.

## Live tab companion

The pinned Muse host reports browser ownership and approvals but has no API for a live frame or a stable tab ID. The Browser card can pair directly with a tab you select in Chrome or Edge, including a tab Muse opened. Muse retains its existing browser approvals and control lock. The link is your selection and does not attest that Muse opened the tab.

1. Select the browser check and choose **Link live tab** in its Browser card.
2. For first-time setup, choose **Companion files**. On Chrome's or Edge's Extensions page, enable Developer mode and load the bundled `browser-companion` folder as an unpacked extension. The companion requires Chromium 116 or newer. In a source checkout, use the folder at the repository root.
3. Switch to the local preview tab, open **Lascoria Browser Companion**, paste the pairing code, and choose **Share this tab**.
4. Return to the Browser card. Click its preview to focus the linked tab. **Unlink tab**, leaving the card, or closing the browser tab ends the link. Use **Open local preview** when there is no link.

The desktop listener opens on an ephemeral IPv4 loopback port. It accepts only the bundled extension's origin, a random pairing capability, and the matching preview origin. The capability expires after two minutes if unused. A redeemed link accepts only its first browser client. The extension checks the selected tab's identity and origin around capture, and drops the link when the tab leaves the shared origin. The app drops the link when the card leaves view. Independent viewer and browser leases bound failure cleanup if either side cannot notify the other. A link can run for up to one hour.

The companion shares video only from the selected tab. It sends small JPEG thumbnails locally, roughly once per second, and holds one frame in memory. Live frames never become evidence automatically. A focus action requires a click in Lascoria and acknowledgment from the companion. It activates the linked browser tab ID and its current window. It never looks up a tab by URL.

### Companion acceptance

- [x] Implement explicit pairing, local preview, tab-ID focus, and teardown for one Browser card at a time.
- [x] Exercise the native bridge's origin and capability checks, one-time pairing, bounded frames, and matching focus acknowledgements through HTTP.
- [x] Run the companion in headed Chromium with two tabs at the same URL. Verify real frames change with the linked page and focus raises the linked tab after the other tab was selected.
- [x] Verify the packaged macOS Browser card with a controlled local check. Pair through the real Chromium popup, observe the live image in the native inspector, select a second tab at the identical URL, and use the native card to raise the shared tab. Verify unlink restores the preview action.
- [x] Repeat controlled tab pairing and exact-tab focus in stable Microsoft Edge on macOS with the packaged desktop app. Verify the native preview updates when the linked page changes.
- [ ] Repeat the tab-link workflow with a live, authenticated Muse Computer Use run.
