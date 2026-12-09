# Computer Use

Enable **Allow Computer Use** in Settings → Computer Use. If Muse needs workspace trust, review the affected workspace in the task inspector before restarting that session. Once the session is ready, **Share a window** opens the macOS or Wayland system picker directly for observation. Where interaction is available, **Share for interaction…** opens the picker with that access selected. On Windows and Linux X11, choose a window from Lascoria’s list and select **Share for observation** or **Share for interaction**.

macOS asks separately for Accessibility access the first time you choose **Allow interaction…**. Muse still follows your session’s approval rules, including any required approval for a button press. When Muse requests a screenshot, it is sent to your selected model provider. Use **Stop sharing** to end the share and keep the Muse session running.

## Implementation checklist

- [x] Settings toggle, off by default. Integrated the macOS picker, inspector and persistent stop control.
- [x] Bind screenshots to the active turn in the current generation of the owning session. Keep the thumbnail local and enforce a frame byte limit.
- [x] Implement a single named button press using macOS Accessibility. Require an unchanged observation and consume its ID before dispatch to prevent replay.
- [x] Route Muse desktop action requests through existing Attention and label the specific button. Read-only rejects presses; Ask me, Auto-review and Unrestricted use Muse's tool approval path.
- [x] Keep model-observed outcomes available as native transcript entries. The existing Evidence form can link a user attestation to the inspected revision and source item.
- [x] Verify the macOS picker grant, native capture, named button press and revocation with a live Muse provider in an isolated Ask me session.
- [x] Verify exact-window focus and automatic revocation when the shared window closes in the native macOS app.
- [x] Implement Windows Graphics Capture and UI Automation for a single selected window. Cross-build the Windows QA package and validate the inspector’s window selection.
- [x] Verify Windows capture, focus, button approval and revocation in the native app on the laptop.
- [x] Implement Linux X11 capture and AT-SPI action. Verify observation, focus, a uniquely named GTK button, the changed screenshot and revocation in the Linux QA VM.
- [x] Verify the full Linux native inspector and pinned Muse loop with actual window captures and a controlled provider.
- [x] Add Wayland observation through the system picker and validate capture and revocation on GNOME.
- [x] Open the system picker directly once setup is complete. Release unused Windows and X11 window-list handles on dismissal or expiry, and allow a new Wayland share to wait briefly for teardown.
- [x] Verify the Wayland observation fallback on GNOME and KDE with two same-title windows in one process.
- [x] Keep Wayland observation-only for v0.8.0. Revisit named button presses when the compositor can bind the selected stream to the exact accessibility window.
- [x] Validate scoped Project workspace consent with the pinned Muse session host on macOS and Linux. A stale revision or an extra folder cannot broaden the trust grant.

## Validation

Native macOS QA checked the Settings layout in a narrow window, the enable switch, the inspector's workspace trust disclosure, the transition back to the same session after Muse restarted, the two share modes and the picker timeout. On macOS 27, the signed QA build recognised the system Accessibility grant after relaunch. The revised exact-window match accepted the selected AppKit fixture. Signed-in Muse Wonder requested two native screenshots and one named button press through three separate Allow once decisions. The fixture changed to “Check passed” after exactly one press, Muse reported the same text, and Stop sharing removed the preview. In the rebuilt signed QA app, Focus window brought the selected fixture to the foreground. Closing the fixture removed the sharing indicator with the task inspector collapsed.

A controlled endpoint with the pinned Muse SDK carried two synthetic JPEG observations through the authenticated session helper around one simulated button press. Ask me produced an explicit button-press approval. A separate controlled Read-only trial delivered a screenshot without granting an interaction. These trials validate transport and policy with a simulated desktop.

On the Windows laptop over Remote Desktop, the initial capture reported a 450 × 280 item and returned 436 × 273 pixels of window content. The adapter now crops to the reported content and keeps the Windows capture runtime alive between requests. The Windows regression test decoded the JPEG to verify the crop at original and reduced sizes. In the rebuilt native app, Focus window raised the selected fixture. With Ask me selected, pinned Muse sent two actual screenshots to the controlled loopback provider and pressed the named button once. The thumbnail changed to “Check passed”. Stop sharing removed the thumbnail, and a separate adapter trial confirmed that capture and interaction refused further requests after revocation.

On the Debian ARM64 QA VM, Lascoria rendered in WebKitGTK under Xvfb and Openbox. With Ask me selected, the pinned Muse host requested two screenshots and one GTK button press. The provider was a controlled loopback endpoint. The fixture confirmed exactly one press, and the next screenshot showed the changed state. The header stop control removed the thumbnail and ended the share. The separate native adapter fixture proved Observe cannot press, focus uses the original window, and revocation refuses further actions.

On GNOME Wayland in the Debian QA VM, the system picker granted one GTK fixture window. Pinned Muse sent one native screenshot to the controlled loopback model provider and completed the turn without a desktop action. The app preview frames the selected window by respecting compositor crop metadata or transparent padding. Stop sharing removed the preview and released the portal session. Cancelling the picker left the inspector idle without an error.

The exact-window trial used GNOME Shell 48 and KWin 6.3 on Debian ARM64. Two GTK windows in one process had the same title and each exposed a button named Run check. AT-SPI exposed both actions, and invoking each fixture action separately produced distinct receipts. GNOME ScreenCast returned an opaque stream ID, the source type and the size. KDE ScreenCast returned the source type. Neither returned an identifier shared with the accessibility window. GNOME Remote Desktop also returned a mapping ID for input coordinates. Its button operation takes the session and button state without a target window. See the [ScreenCast stream properties](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html#org-freedesktop-portal-screencast-start) and the [Remote Desktop input API](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.RemoteDesktop.html#org-freedesktop-portal-remotedesktop-notifypointerbutton).

Run `cargo test --locked --manifest-path src-tauri/Cargo.toml native_wayland_share_keeps_named_buttons_unavailable -- --ignored --nocapture` within a Wayland desktop with the window fixture open. Choose one fixture window in the system picker. The test passed on GNOME and KDE. It checked that a named button request was refused, capture still worked afterwards and stopping the share invalidated its lease.

## Capture and interaction

The Rust supervisor brokers one pending request for one shared window. A request must originate from the owning active, current Muse session. Capture frames stay in memory in Lascoria. Muse and the selected model provider may retain a requested image as part of the conversation.

On macOS 15.2 or later, the desktop holds an operating-system capture grant. Interaction requires macOS Accessibility permission. The adapter binds the ScreenCaptureKit window to an accessibility window only when exactly one standard Accessibility window in the owning process matches the selected Window Server window’s bounds. Apps with ambiguous accessibility windows can still be shared for observation.

On Windows, Windows Graphics Capture binds one capture item to the selected top-level window. UI Automation resolves the same native handle and owning process. On Linux X11, XComposite captures the selected window’s redirected content. The X server identifies its owner and AT-SPI must identify one matching window in that process. The Windows and X11 choosers omit ambiguous titles. All platforms refuse ambiguous buttons and recheck the window before the action. A fresh screenshot is needed to verify the result.

On Wayland, the compositor grants one window stream through the ScreenCast portal. Lascoria uses the restricted PipeWire connection and keeps the share only until it ends. This requires a desktop portal that supports window sharing and a GStreamer PipeWire plugin, commonly packaged as `gstreamer1.0-pipewire`. Wayland offers Observe only. Interaction and focus require a compositor-backed match between the shared stream and the target window. Window titles, process IDs and pointer position alone are insufficient.

Window sharing requires the Lascoria tools to be available in the Muse session. When Muse needs workspace trust, Lascoria shows the scope and waits for your choice before restarting the idle session. For a Project, the grant is for the primary workspace. Extra Project folders keep their existing trust settings.

A click and a successful test are separate facts. Review the result and use the Evidence tab to attach an attestation to the saved revision and the relevant Muse transcript entry.
