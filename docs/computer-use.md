# Computer Use

Enable **Allow Computer Use** in Settings → Computer Use. In the task inspector, choose **Share a window**, pick **Observe** or **Interact**, and select one window in the operating-system picker. When Muse asks for a screenshot, the image goes to the selected model provider. Share windows that are safe to show your provider. **Stop sharing** ends access without stopping the Muse session.

## Implementation checklist

- [x] Settings toggle, off by default. Integrated the macOS picker, inspector and persistent stop control.
- [x] Bind screenshots to the active turn in the current generation of the owning session. Keep the thumbnail local and enforce a frame byte limit.
- [x] Implement a single named button press using macOS Accessibility. Require an unchanged observation and consume its ID before dispatch to prevent replay.
- [x] Route Muse desktop action requests through existing Attention and label the specific button. Read-only rejects presses; Ask me, Auto-review and Unrestricted use Muse's tool approval path.
- [x] Keep model-observed outcomes available as native transcript entries. The existing Evidence form can link a user attestation to the inspected revision and source item.
- [ ] Verify the full picker grant, capture, exact-window focus and button action in an isolated native macOS trial. Confirm the effective profile behavior with Muse and run a live model observation and action.
- [ ] Implement and validate Windows and Linux window capture and action adapters.
- [ ] Validate Project-session availability with the supported Muse trust and per-session tools path.

## Validation

Native macOS QA checked the Settings layout in a narrow window, the enable switch, the inspector's workspace trust disclosure, the transition back to the same session after Muse restarted, the two share modes and the picker timeout. The system picker grant needs a separate interactive trial.

A controlled endpoint with the pinned Muse SDK carried two synthetic JPEG observations through the authenticated session helper around one simulated button press. Ask me produced an explicit button-press approval. A separate controlled Read-only trial delivered a screenshot without granting an interaction. These trials validate transport and policy with a simulated desktop.

## Capture and interaction

The desktop holds a macOS 15.2 or newer operating-system capture grant. The Rust supervisor brokers one pending request for one shared window. A request must originate from the owning active, current Muse session. Capture frames stay in memory in Lascoria. Muse and the selected model provider may retain a requested image as part of the conversation.

Interaction requires macOS Accessibility permission. The macOS APIs used here expose a ScreenCaptureKit window ID and a separate accessibility window reference. The adapter binds them only when both independently identify one standard window for the same process and their bounds agree. It repeats that check before focusing the window or pressing a button. Apps with multiple candidate windows can still be shared for observation. The adapter sends a named accessibility action to the matching button. It can report whether the OS accepted that press, and a new observation is required to check the outcome.

Window sharing requires the Lascoria tools to be available in the Muse session. If Muse needs to trust a standalone workspace to load its tools, Lascoria shows the scope and waits for your choice before restarting that idle session.

A click and a successful test are separate facts. Review the result and use the Evidence tab to attach an attestation to the saved revision and the relevant Muse transcript entry.
