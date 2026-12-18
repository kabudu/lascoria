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
- [ ] Verify genuine browser ownership and takeover through two isolated Muse sessions, including decline, an approved handoff and release.
- [ ] Run physical native visual and permission QA on an unlocked Mac, including narrow windows, light and dark themes, control and focus states, and screenshot selection and removal.

Screenshot evidence uses journal schema 5 so older Lascoria binaries cannot open the data and remove a session while leaving its images behind. Keep a pre-upgrade backup if you need to return to an older build.

## Native capability refusal

Muse 1.4.25 withholds Computer Use unless its experimental gate is enabled. Isolated Echo and Meta hosts grant the capability when the Muse process receives `MUSE_EXPERIMENTAL_CUA=1`. Lascoria negotiates it only after the user enables it for one idle macOS session, and respects an explicit environment opt-out. Enabling or turning it off reconnects only that session. Muse requires an unlocked local Mac session to start its helper and handles its own macOS permission requests. Turning it off in Lascoria removes access for that session without changing macOS grants. If setup is unavailable or refused, developers can capture the revision, open the loopback preview themselves, and record the result in Evidence. See the [Muse setup protocol](https://meta-models.github.io/muse-code-sdk/1.4/generated/msp/methods/computerusesetup-read/).

Muse Code 1.4.25-R9361.1 returned `setup.not_local_interactive` in isolated packaged macOS QA on an unlocked graphical console. Direct SDK requests to `computerUseSetup/check` and `computerUseSetup/start` reproduced the refusal outside Lascoria with the SDK setup capabilities granted. This occurs at Muse setup before it requests macOS permissions. A separate authenticated trial hit the subscription limit. On 18 December the same checks with SDK 1.5.0 and CLI 1.5.0-R11039.1 returned the same refusal over both stdio and `--per-session`. See [Meta issue 158](https://github.com/meta-models/muse-code-sdk/issues/158). Live Muse acceptance requires both successful setup and available subscription quota.

## Lascoria preview windows

Turn on **Allow browser previews** in **Settings → Browser**. Lascoria opens the chosen local address in a separate Chrome, Edge or Chromium window with a temporary profile. Select the image in the Browser card to bring that preview window forward. **Open in browser** is available when you want to use your regular browser yourself.

The preview uses a private browser pipe. The desktop accepts frames and action receipts from its bundled helper using a short-lived capability passed through stdin. The desktop keeps one bounded thumbnail in memory. Frames become evidence only if the user explicitly saves a screenshot. Navigating away, closing the preview, leaving the card or disabling browser previews ends the connection. The preview window does not access tabs opened by Muse's own Computer Use feature.

### Preview acceptance

- [x] Confirm the dedicated Chrome window opens on macOS, returns live pixels, accepts an exact-target focus request and executes one approved click against a local fixture.
- [x] Run the dedicated preview worker against real browsers on Windows and Linux. Confirm launch, bounded thumbnails, focus acknowledgement and one approved click despite repeated delivery.
- [ ] Repeat the dedicated preview interaction check in the installed desktop app on Windows and Linux.
- [ ] On Windows, verify that selecting the thumbnail raises the dedicated Chrome or Edge window, launching it shows no helper console, and using **Needs your input** preserves the preview through both approvals and exactly one click.
- [x] Inspect the native macOS form and live result in light and dark appearances.
- [x] Verify layout at 1440px and 520px using the desktop UI fixture.

### Check a shared preview with Muse

This browser check uses the linked tab and an ordinary Muse session tool. In an idle single-folder session, enable Muse tools using the workspace trust control in **Connect sessions**. Select a completed task, expand **Check a shared preview**, enter the local page address, the button label, and the visible text that should appear. Choose **Open preview** and Lascoria opens and links the dedicated window.

**Run check with Muse** captures the workspace revision. Muse requests the check with the Lascoria MCP tool. If Muse asks for tool permission, **Needs your input** opens the decision in Attention while keeping the source preview available. The Browser card then names the exact button and expected text. **Approve click** allows one attempt. Keep the card open until the result appears.

The browser checks the exact page in the shared tab, including its path, and refuses an ambiguous, hidden or form-submitting button. It checks for the expected text only after confirming that it is absent before the click. It sends the observation status back to Lascoria without sending page text to the model. Closing either the preview or the card ends access. An in-flight click can already have reached the page. A timeout never replays a click.

A finished browser task stores the observed outcome with the captured revision. Verify that the local server was serving that revision if you use the result as acceptance evidence.

- [x] Validate the installed Muse SDK host with a controlled provider, including a rejected receipt before approval, a refused duplicate approval and the stored outcome.
- [x] Validate the full packaged macOS workflow with dedicated Chrome and a controlled provider, including the one-click result reaching Muse.
- [x] Repeat with a live Muse subscription in an isolated session on macOS. The fixture received exactly one click and Muse completed the turn.
