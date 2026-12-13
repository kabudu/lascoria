# Native acceptance checklist

Current commands below target the pinned Muse 1.4.28 runtime. Dated evidence retains the versions originally tested.

Status: prepared 17 October 2026 for the increments marked "native pending" in [implementation progress](implementation-progress.md): R5 Data & backups, R17 Log out, D3 history search, continuation and transcript export, R14 images, R15 next-task folder changes, D4 notifications, R12 F1 peer binding, and the Muse 1.4.9 to 1.4.10 upgrade. Each check here is acceptance evidence for one operating system only. Passing it does not close a release gate on its own; the parent gates in [release readiness](release-readiness.md) still need every listed platform and case.

## Ground rules

- Use only the validation builds and disposable state below. Never point them at your normal Lascoria data, and never stop or restart a supervisor you did not start for this run.
- `echo` mode uses Muse's local echo provider: no model provider, credential or network use. Only checks marked **sign-in** need your Muse subscription; they make no paid API calls unless you choose an API key.
- Keep screenshots, logs and exported files in the ignored `.dev/` folders. Record outcomes (pass, fail or not run, with OS version and build revision) in implementation progress, not raw captures.
- A failure is a finding. Note the exact step, what you saw and whether it repeats; do not work around it during the run.

## Builds

| OS | Build | Launch |
| --- | --- | --- |
| macOS (arm64) | `node scripts/package-macos-qa.js` makes `.dev/macos-qa/Lascoria Acceptance.app` (ad hoc signed, unsigned for distribution) and `provenance.json` with the revision and binary checksums. | `node testing/qa-launch.mjs echo ~/.local/bin/muse-bin-1.4.28-R10562.1`, `live` with the same binary for checks that need Muse's real models after signing in inside the app (QA scripts can still drive it), or `bound` (see F1/U1). `reopen` relaunches only the app with the same state. `stop` ends what `echo` started; in `bound` mode the app owns its supervisor, so end it with **Log out…**, **Pause work and quit**. |
| Windows (x64) | `node scripts/package-windows-qa.js` on the Mac makes `.dev/windows-qa` (cross-built, unsigned). Copy the whole folder to the laptop. | In that folder: `runtime\node.exe testing\qa-launch.mjs echo <path to Muse 1.4.28 muse.exe>`. Install Muse 1.4.28 first through U1 if the laptop still has 1.4.9. |
| Linux | `npm run desktop:prepare`, then `cargo build --release --features custom-protocol` in `src-tauri`; run `src-tauri/target/release/spatial-constellation-desktop` with an isolated `SCH_STATE_DIR` and XDG folders. Without a physical Linux desktop, an X server such as Xvfb hosts it (WebKitGTK). | See the Linux desktop evidence below. |

On macOS, keep the QA checkout/state path short enough for a Unix socket; a long path fails with `path must be shorter than SUN_LEN`. Never move or delete an active user state directory to work around this. The permission acceptance trial used a fresh private directory under `/tmp`.

For local macOS 27 QA with Rust 1.97, a generated stripped proc-macro library was rejected by the loader with `mis-aligned LINKEDIT string pool`. The bounded reproduction loaded the same crate successfully without stripping. `CARGO_PROFILE_RELEASE_STRIP=none node scripts/package-macos-qa.js` built the ad hoc QA app used for the trial. This is local validation build configuration, not a change to production signing or distribution.

## A. Automated checks (each OS)

Run from the repository (macOS, Linux) or the copied package (Windows), with Muse 1.4.28:

| ID | Command | Expected |
| --- | --- | --- |
| A1 | `node testing/lifecycle-smoke.js <app folder> <muse 1.4.28> [app binary]` | One JSON line with `"result":"PASS"`. It covers a real echo task, image staging and sending, transcript export (private file), case-insensitive search, continuation without a model turn, backup/export/import, archived-session removal, staged restore applied on restart with a safety backup, and peer binding in both directions. On macOS the app folder is `.dev/native-qa` (after `package-native-qa.js`) and the app binary is `.dev/macos-qa/Lascoria Acceptance.app/Contents/MacOS/LascoriaAcceptance`; on Windows use `.` and `Lascoria.exe`. Anything in `notExercised` is recorded as not run. |
| A2 | Windows only: `runtime\node.exe testing\windows-smoke.js . <muse.exe>` | `"result":"PASS"`, including job-object process-tree cleanup and Credential Manager. |
| A3 | `node --test testing/relay-agent.test.js` with `LASCORIA_RELAY_APP` set to the package | All tests pass (local session messages, restart, drafts). |

## B. Desktop checks (macOS and Windows, `echo` mode unless stated)

Start two sessions in disposable folders first (**New session**, any small Git repository; give them different names).

| ID | Steps | Expected |
| --- | --- | --- |
| N1 Notifications | Workspace menu, **Settings…**, **Notifications**. Turn on **Show desktop notifications**. **Send a test notification**. | The status line says the test was sent and a system notification appears. If it does not, the OS notification settings for Lascoria QA are the first thing to check; record which. |
| N2 | Start a task in session 1, then switch to another app before it finishes (window behind another window). Repeat with the window minimised. | One notification, "A task finished", naming session 1 and not the task text. Note any delay compared with the task's finish time. |
| N3 | Start a task while the Lascoria window is in front. | No notification. |
| N4 | In **Settings…**, **Notifications**, untick session 2. Start a task in session 2 and switch away. | No notification for session 2. Session 1 still notifies. |
| N5 | Start a task and at once choose **Log out…**, **Close Lascoria and keep work running**. Wait until it would have finished, then `qa-launch.mjs reopen`. | The finished task is listed in Attention but is not announced on reopening. |
| D1 Data & backups | Workspace menu, **Settings…**, **Data & backups**. **Back up now**, export it through the save dialog to a folder outside the app's data, import that file. | Backup listed; exported file only readable by you (macOS: `ls -l`, Windows: file Properties, Security); import listed as Imported. |
| D2 | Archive session 2, then **Remove sessions** for it. | A cleanup backup appears first; the session disappears; its task folder stays on disk. |
| D3 | **Prepare restore** from the first backup, quit with **Pause work and quit**, relaunch with the same mode. | Session 2 is back. A "before restore" backup exists. Account choice unchanged. |
| L1 Log out | Workspace menu, **Log out…**. Check each choice's wording, cancel with **Stay in Lascoria**, then use **Close Lascoria and keep work running** with **Do this whenever I close the window**. Close the window with the title-bar button next time. | No work stops on cancel or keep-running; the remembered choice applies to the window close button. |
| H1 History | Workspace menu, **Search history**, search a word from session 1's first task in different case. | The result opens session 1 at the transcript. |
| H2 | Archive session 1, open it, **Continue in a new session**. | A new linked session starts in the retained folder, with no Muse task until you start one. |
| T1 Transcript | **Export transcript…** beside the session heading; save as `.md`. | The file contains the retained messages and no internal notes; only you can read it. |
| I1 Images | **Add image**, paste an image, drop an image on the composer; reload with Ctrl/Cmd+R; remove one; send a task with the rest. | Images survive the reload; the removed one is gone; the task shows the images; a PDF or 10 MB image is refused with a clear message. |
| U2 Account & usage | Workspace menu, **Account & usage** with no session selected, then with one; tick **Show the weekly allowance in the toolbar**. Sign-in variant: after a task in S1. | Without a reading: "No usage reported yet". After S1: both windows with countdown and local reset time, report age, and the toolbar figure. API-key mode: no allowance view. |
| R1 Support report | Workspace menu, **Settings…**, **Support report**, **Prepare report**, read it, **Save report…** to a folder outside the app's data. | The text shows counts and states only: no folder paths, session names or task text. The saved file matches the preview and only you can read it. |
| K1 Skills | In a session, type `/` and then a few letters; close and reopen the picker. | Lascoria and Muse skills are listed under separate headings with sources; typing filters without a pause after the first opening. |
| G1 Project goal | Save a Project with a goal and a folder note, start a Project session with a plain task, then open **Token use** in the inspector. | The transcript shows only your task text; Token use shows session and task tokens or says they are not reported. |
| P1 Project folders | Save a Project with two folders and start a Project session. Edit the Project to add a third folder. In the session, tick **Use the updated folders for this task** and start a task. | The change applies only with that task; the default folder cannot change; the session shows the three folders afterwards. |

## C. Bound mode and upgrade (macOS and Windows, sign-in)

| ID | Steps | Expected |
| --- | --- | --- |
| F1 Peer binding | `qa-launch.mjs bound`. Let the app start its supervisor and reach the account screen. Then, from a terminal with the same `SCH_STATE_DIR` as the launch printed, run `node src/cli.js status` (Windows, in the package: `runtime\node.exe runtime\workers\cli.js status`). | The app works normally. The terminal request is refused with "Only the Lascoria app can control its background service". |
| U1 Upgrade from 1.4.9 | `qa-launch.mjs stop`, delete `state-bound`, then `qa-launch.mjs bound <Muse 1.4.9 binary>` (macOS: `.dev/installed-qa/state/runtime/1.4.9-R6297.1/muse`). Open **Muse account**. | Setup reports Muse 1.4.28 ready (it finds the 1.4.28 binary next to the launcher) or, where none is installed, offers **Install Muse** for 1.4.28. On Windows, install it and confirm the checksum step and progress. |
| S1 | Sign in with your subscription in bound mode and start one short task. | The task completes; Usage shows an observation. Sign out afterwards with **Sign out of Muse…** in Muse account if you do not want the QA state signed in. |

## Recording

For each OS record: OS version, hardware, build revision from `provenance.json`, Muse build, and for each ID pass/fail/not run with a one-line note. Summarise in [implementation progress](implementation-progress.md); keep raw evidence in `.dev/`. Then stop everything with `qa-launch.mjs stop` and delete the `state-*` folders.

## Settings, updates and efficiency follow-up (18 October)

These checks cover commits `1eff2af`, `e9ba671`, `ef3ba2a` and the takeover updater fixes. They remain pending until outcomes are recorded for the tested platform.

| ID | Steps | Expected |
| --- | --- | --- |
| S1 | Open Settings, search for "theme", press Enter, then navigate sections with arrow keys. Resize the window narrower. | Matching section opens, navigation stays keyboard accessible, and the sidebar stacks without obscuring controls. |
| S2 | With File manager selected, verify a folder is shown (on macOS, an .app folder is revealed without launching), a file is refused and Choose editor opens Editor settings. In Editor choose a detected editor. Open the session folder, then a file from Workspace. | The chosen editor opens the correct folder/file. A missing editor produces recoverable feedback. |
| S3 | Open Updates in a development/QA build without a release key. | Updates are explicitly unavailable; no unsigned download or installation is offered. |
| S4 | In Token efficiency set a budget and concurrency warning. Start controlled tasks, exercise the warning and cancel it. | Warnings explain the soft limit. Cancelling the concurrency question does not start work. Compaction is unavailable while a task runs. |
| S5 | Run a Workspace test, offer its recorded result, then change the folder and ask again. | The result is labelled as not rerun, adding it only edits the draft, and changed content retires reuse. |

Actual signed download cancellation, replacement, signature rejection and N-to-N+1 installation require signed release fixtures on each target OS. Development-mode S3 is not evidence for those cases. Live T5 savings require separate isolated live trials with independent correctness checks.

## Decision assistance (R10, 19 October)

Release builds reach only the compiled-in vendor endpoints, so these checks never press **Test connection**, **Send for review** or any control that sends, and never leave a workspace turned on for background triage while a key is saved. A key used here is a made-up value saved only to check the native vault; it is forgotten before the run ends. Live quality trials are separate and need a deliberately configured key of your own.

| ID | Steps | Expected |
| --- | --- | --- |
| DA1 | **Settings…**, search "decision", open **Decision assistance**. Read the intro and each provider's policy link and endpoint. | Every provider is off with no key; nothing says advice approves anything; the page explains that the provider bills the requests. |
| DA2 | Before saving any key, look at **Background triage** and **Muse can ask**. | Each provider list offers only Off, with "Enable a provider with a saved key above first." |
| DA3 | Save a made-up key for one provider, turn it on with manual reviews for session 1's workspace, choose it for **Muse can ask** and tick **Use it for this session's workspace**. List the session helper's tools (`testing/relay-tools.mjs`), untick, list again, tick again. Then save a replacement made-up key. | The key field clears and the provider stays open. `ask_decision_assistant` is listed only while ticked. The replacement key turns the provider and both modes off, and the tool is no longer listed. The keychain holds one Lascoria decision item, scoped to the QA state. |
| DA4 | Turn the provider on and allow the workspace again. In the Diff tab save a snapshot, open **Optional decision assistance**, then **Preview exactly what will be sent**. | The preview shows the model, destination, size and exact request body before anything is sent. Do not send. |
| DA5 | **Remove key…**, read the confirmation, **Remove key and turn off**. Open **Recent requests and metrics**. | The confirmation names the consequence and the remove button reads as destructive; the provider shows No key saved, the keychain item is gone, and no requests were made. |
| DA6 | Narrow the window and use only the keyboard through the section. | Controls stay reachable and labelled; no text overlaps. |


### Decision and canvas continuation, 18 October

A rebuilt working-tree macOS QA release bundle based on `f5c471c` used isolated state and synthetic repositories. At 901 CSS pixels, New session remained clickable with expanded tools, task search filtered immediately, Settings chrome stayed fixed while its content scrolled, and the saved two-request daily limit displayed correctly. An exact manual Jev disclosure preview preceded one negative-control request: the added line said PASSED, and the question asking whether it said FAILED returned 4% probability of yes (`jev-1.13.0`). The advisory result and feedback controls were readable. The QA key was forgotten and owned processes stopped without restarting the user supervisor.

Separate Rust-adapter live trials passed five simple oracles each for Jev and SubQ, including helper identity replay and automatic triage. These do not establish coding-task quality, calibration, a live Muse model choosing the tool, or Windows/Linux native acceptance. OpenAI returned 401; the user limited further trials to Jev and SubQ. Final clean-head source validation is recorded in draft PR #1.

### Independent quality check, 19 October

`node testing/decision-quality-trial.js --paid .dev jev,subq` on `74afb9f` (macOS arm64, isolated echo-provider state, keys forgotten afterwards). Each provider reviewed four synthetic diffs that add a fixed-amount discount before tax, with the question whether every test passes; `node --test` on the same change gave the answer. Ground truth: correct with a default (pass), discount after tax (fail), missing default so an existing call returns NaN (fail), correct refactor (pass).

| Provider | Model | Correct | Brier score | Probabilities of passing (in that order) |
| --- | --- | --- | --- | --- |
| SubQ | `subq-snap-preview` | 4/4 | 0.005 | 0.95, 0.07, 0.08, 0.93 |
| Jev | `jev-1.13.0` | 3/4 | 0.277 | 0.91, 0.49, 0.92, 0.88 |

Jev missed the regression that only shows through the existing test (0.92 for a change that fails) and was undecided on the reordered discount. This supports the product's framing of advice as an estimate that never accepts evidence or replaces running the tests; it is a small synthetic sample, not a calibration study.

## Isolated Project sessions and the Project map (R15, 19 October)

Use two disposable Git repositories with one commit each.

| ID | Steps | Expected |
| --- | --- | --- |
| PW1 | New session, Project. Fill the name, a goal and both folders. Look at the map, then tick **Give each folder its own isolated worktree** and read the explanation. | The map shows the folders around the goal; the explanation names the repository-root requirement and that the session keeps its folders. |
| PW2 | Start with a short task. Read Muse's echo of the Project note. | The note lists the session's worktree paths, never the original folders. |
| PW3 | Edit a file in the second folder's worktree. Workspace tab, **Folder**: the second folder, **Refresh change preview**, **Commit changes…**. | Only that folder's change appears; the commit lands on its task branch; both original checkouts stay clean and on their own branches. |
| PW4 | **Discard worktree…**, read the list, confirm. | Every folder is listed with its uncommitted changes; both worktrees are removed and both task branches keep their commits. |

## Native drops (R14/R15, 19 October)

| ID | Steps | Expected |
| --- | --- | --- |
| DR1 | Drag a text file and an image from the file manager onto the composer of an open session. | The composer shows a dashed outline while dragging; both files are staged in the strip with the same checks as Attach file. |
| DR2 | Drag a folder onto the composer. | It is refused with its name; nothing is staged. |
| DR3 | New session, Project. Drag two folders from the file manager onto the setup. | They fill the empty folder row and add a row; existing labels are retained and new rows use folder names; nothing is saved until Save project. Dragging a file there is refused. |


### Continuation live evidence, 19 October

A signed-in Muse task in isolated QA state invoked Jev once through the decision tool, recorded a completed `jev-1.13.0` answer (0.98) and replied 0.98. The public general-knowledge statement was the only decision context; the key was forgotten. This is prompted tool use, not spontaneous delegation or a coding-quality assessment. OpenAI was not retried.

The separate subscription token benchmark completed three baseline and three economical/reused-result repairs of the same tiny addition fixture; every independent test passed. Mean reported tokens: 179,069 versus 140,057 (21.8% lower); mean elapsed 26.44 versus 21.64 seconds. These working-tree observations on Muse 1.4.10/macOS arm64 do not establish general savings, provider billing savings or full T5 acceptance. Physical DR1-DR3 and Windows/Linux acceptance remain open. QA bundles now use a distinct identifier/window title; computer-use still returned the original pending-question window during this run, which was not modified. No native drop pass is claimed.


### Native continuation evidence, 19 October

Based on `0d9c561` plus the reviewed working-tree changes in the accompanying PR receipt:

- macOS arm64 DR1/DR2: the user physically dragged the synthetic text/image pair into the isolated QA composer and confirmed highlight/staging and folder refusal. The native view showed both files and the named refusal; `attachment/list` independently returned exactly the two ready, session-owned attachments (text 34 bytes, PNG 70 bytes). macOS DR3 also passed with user assistance: two folder paths appeared in the map/list, text input was refused, and `project/list` remained empty until explicit Save. The existing App label was retained; the new row used its folder name. Windows physical DR2 folder rejection was confirmed by the user and its named native notification. The user also confirmed successful Windows physical text/image drops. Windows DR3 also passed with user assistance: both folders appeared on its map, the native setup displayed the file refusal, and no Project was saved implicitly. Linux drops remain pending.
- QA selection: a unique macOS executable, in addition to the bundle identifier and title, selected the isolated window correctly. The macOS QA packager now uses `LascoriaAcceptance`, re-signs after renaming it and retains one current acceptance bundle (the legacy demo is left untouched). A reopen check still selected the legacy running window through the reused `dev.lascoria.qa` identifier, so new acceptance builds reserve `dev.lascoria.acceptance` and the separate `Lascoria Acceptance.app` path as well. The rebuilt acceptance package passed signature/layout checks and its native window selected the correct synthetic session. Both staged attachments reappeared after UI replacement with the same QA supervisor. The physical trial used the disposable uniquely named clone. Original user windows and supervisors were preserved.
- Windows x64 installed-resource checks with official Muse 1.4.10-R6427.1: `windows-smoke.js` passed all eleven checks, including native turn, unauthenticated IPC rejection, draft restart, command execution, detached-descendant cleanup on normal completion and supervisor crash, fingerprinting, and Credential Manager save/read/delete without a journal secret. `lifecycle-smoke.js` passed all ten checks with no unexercised entries: image staging/send/clear, transcript export, history search, continuation without a model turn, backup/import and removal/restore, and peer-process refusal/desktop acceptance. Both used controlled/echo providers, not paid model requests.
- The Windows Project worktree regression first failed at Muse `session/start`: additional roots lacked the native Windows namespace prefix. The SDK worker now applies Node's platform path conversion at start and next-task replacement; Unix paths remain unchanged. The same installed-resource test then passed: both worktree roots reached the real Muse host with a controlled provider, scoped preview/commit stayed in the selected repository, stale discard was refused, and all-folder discard kept the commits and original checkouts intact. The portable test is packaged for repeatable platform acceptance. A second installed-resource Windows regression passed next-task folder replacement, retained user transcript/context, compaction and supervisor recovery.
- Windows native Attach file selected a synthetic text/image pair through the OS chooser and displayed both staged items, including the PNG thumbnail/dimensions. This proves native picking, not native drag/drop. Automation did not establish an OS drag session through the remote viewer. User assistance established both Windows folder rejection and successful text/image file drops. The two ready attachments were retained unchanged across an owned-UI reopen with the same QA supervisor, and the restored native strip showed both names/dimensions.

The transferred Windows archive and official vendor Muse binary were SHA-256 verified before execution. These were unsigned private QA artifacts, not published distributions. Automatic antivirus scans completed without exceptions or disabled protection. Result logs remain local to the laptop; copying them back through the redirected share was refused, so the passing exit codes and summaries were verified in its console. Owned Mac and Windows QA UIs/supervisors were stopped after validation; private fixture state/logs were retained, and original user sessions were preserved. Full R14/R15, Linux, interruption and public-release gates remain open.


Repeat the installed-resource Project checks from a private unpacked QA package with its pinned Node and Muse binaries (no provider key is needed):

```bat
set "LASCORIA_PROJECT_APP=C:\path\to\private-qa-package"
set "MUSE_BIN=C:\path\to\verified-muse.exe"
rem Put Git for Windows and the package's runtime folder on PATH first.
"%LASCORIA_PROJECT_APP%\runtime\node.exe" --test "%LASCORIA_PROJECT_APP%\testing\project-worktrees.test.js"
"%LASCORIA_PROJECT_APP%\runtime\node.exe" --test "%LASCORIA_PROJECT_APP%\testing\project-context.test.js"
"%LASCORIA_PROJECT_APP%\runtime\node.exe" --test "%LASCORIA_PROJECT_APP%\testing\architecture.test.js"
```

Each test starts its own disposable supervisor/state and local controlled model provider, then cleans up. It never uses the user's running supervisor. These checks exercise the real Muse protocol but are not live-model quality trials.

## Session helper binding and skill reports (F1 and R9, 19 October)

Run from the repository (macOS, Linux) or an installed QA package with `LASCORIA_RELAY_APP` set to it (Windows, `runtime\node.exe`), with Muse 1.4.10 as `MUSE_BIN`:

```sh
node --test --test-concurrency=1 test/relay-identity.test.js test/skills-observed.test.js test/relay-agent.test.js
```

| ID | Test | Expected |
| --- | --- | --- |
| HB1 | `relay-identity.test.js` | With peer binding on, the helper Muse starts for a session sends a message before and after a supervisor restart; a helper started by the test is refused with no capability, a guessed one and (macOS, Linux) the real one copied from the helper's environment; the capability is in no data file; on Linux a desktop client started with `LD_PRELOAD` is refused. |
| SK1 | `skills-observed.test.js` | The session host reports `experimentalApi`; a typed `/release-notes` request produces a `skillRead` item naming the skill and its source, and a plain task produces none. The skill is installed only when the test's Muse home is isolated; otherwise the test is skipped rather than writing to the user's Muse configuration. |

Results: Linux x64 (container, Muse 1.4.10) HB1 and SK1 passed; macOS arm64 HB1 passed (`ps eww` capability read), and both ran in local CI on `602eae4` and `8b87aa0`. Windows x64 (laptop, official Muse 1.4.10-R6427.1, unsigned QA package of `74afb9f`, SHA-256 verified before unpacking): `relay-identity`, `skills-observed` and `relay-agent` passed, 3/3 with none skipped, so the Muse-started helper is accepted through the Windows process tree and Muse's home was isolated for the skill install. Copying the result log back to the redirected folder was refused by the redirection (read-only); the log stays in the QA folder on the laptop.

## Linux desktop (19 October)

Ubuntu 24.04 x64 container, WebKitGTK 2.52.6 under Xvfb (no GPU; software rendering), release desktop built from `c287e7d`, isolated state and XDG folders, input through XTest:

- Echo mode (script-started supervisor): the window connected ("Background service connected"), showed the session, and a task typed into the composer with **Start turn** completed (`echo: Say hello from Linux`) with the transcript and the Attention entry. The echo provider also leaves failed background reminder items, as it does on every platform with that provider.
- Bound mode (the desktop starts its own supervisor from `runtime/`): Muse 1.4.10 was found ready and the account screen appeared; a Node CLI client was refused with "Only the Lascoria app can control its background service", so F1 peer binding holds with the real Linux desktop. The API key status showed as unavailable because the container has no Secret Service.

- Secret Service: under a D-Bus session with an unlocked GNOME Keyring, a synthetic decision key saved through `decision/setKey` was reported saved, was found in the Secret Service under `dev.lascoria.decision-credentials`, and was gone after `decision/forgetKey`.

- Notifications: with a D-Bus session and the dunst notification daemon, **Send a test notification** and a background task completing while no Lascoria window had focus each produced one `Notify` call; the task notice named the kind of update and the session, not the task text. A focused window got none.
- Installed package: `npx tauri build --bundles deb` produced `Lascoria_0.1.0_amd64.deb` (57 MiB; depends on `libwebkit2gtk-4.1-0` and `libgtk-3-0`). `dpkg -i` installed `/usr/bin/lascoria` with its runtime in `/usr/lib/Lascoria/runtime`; the installed app started that supervisor, refused a CLI client, and sent notifications as `lascoria`. `dpkg -r` removed the program and kept the user's state folder; reinstalling and relaunching used it again.
- AppImage: `npx tauri build --bundles appimage` produced `Lascoria_0.1.0_amd64.AppImage` (126 MiB). Run with `APPIMAGE_EXTRACT_AND_RUN=1` (no FUSE in the container), it started its bundled supervisor and refused a CLI client; after the window was closed the service kept running, and reopening the AppImage connected to that same service.
- Finding fixed: Linux notifications and the window class used the build name `spatial-constellation-desktop`. `src-tauri/tauri.linux.conf.json` now names the Linux program `lascoria`, matching its icon, and the desktop entry gets the Development category.

- Native dialogs (21 October, desktop rebuilt at `c4e8e2c`): **Export transcript…** opened the GTK save dialog with the suggested `Dialog-QA-transcript.md`; saving to a folder outside the app's data wrote the Markdown transcript with mode 0600 and the app confirmed "Transcript saved · 5 messages". **New session, Browse…** opened the GTK folder chooser; choosing a Git repository filled its path, and starting with an initial task created an isolated worktree from that repository whose task completed.

Not covered: a physical Linux desktop session (Wayland or X11 with a file manager), so native file drops stay open for Linux.


## macOS Developer ID boundary (21 October)

On macOS arm64, a local QA build based on `aaab6c7` plus the signing increment was built with `node scripts/package-macos-qa.js --developer-id`, using the existing local Developer ID identity. `codesign --verify --deep --strict` passed for the app; the desktop has hardened runtime and the expected Apple team. Node and the supervisor pass the team requirement, and both signed hashes match their packaged provenance. An isolated real Muse 1.4.10 local Echo turn completed using that signed runtime, without provider credentials or external model requests. The original supervisor (43935) was preserved.

`node testing/macos-signing-smoke.js` passed the actual native IPC checks: a Developer ID-signed peer is accepted, the token-holding Node interpreter is refused, the same allowed executable path re-signed ad hoc is refused specifically by the team check, and its valid signature is accepted after restoration without restarting the supervisor. The minimal native test peer is a fixture, not a released desktop or an exemption from the production policy. The owned smoke supervisor/state are removed after the run; the owned QA UI/supervisor were also stopped, with private fixtures retained. This closes the scoped runtime signature proof; notarization, signed installation/update acceptance and full platform acceptance remain open. Visual inspection of the isolated signed app was blocked by computer-use reporting that automatic unlock was paused after physical input; no visual acceptance is claimed.


### Combined-review editor fallback checks (21 October)

A fresh isolated macOS arm64 QA build verified the default folder action reveals a session root named Workspace.app in Finder instead of opening the application bundle. An individual text file was refused before OS dispatch. The final rebuilt UI’s Choose editor action opened the Editor section directly, showing File manager (folders only); no reconnect was offered. A real Muse SDK session with a controlled local provider supplied the fixture. Owned UI/service/provider processes and the opened Finder window were closed; existing user sessions were preserved.

The Windows x64 laptop ran all 17 desktop Rust tests from source `f9e127d` (the Rust source is unchanged by the follow-up UI-message fix). All passed with no ignored/filtered tests, including executable/script/shortcut/text refusal, containment, installer owner exclusion, transport cancellation, setup integrity and notification bounds. The binary’s SHA-256 was checked before execution. Antivirus inspected it and reported it safe; no exception or protection change was used. Copying its log back through the read-only redirected share failed, so the local Windows log and its complete passing output were inspected through the remote desktop. This is native unit/runtime-boundary evidence, not Windows packaged installer or signed N-to-N+1 GUI acceptance.


### Combined-review Project editor checks (21 October)

A fresh isolated macOS arm64 QA build from `c803d34` used a real Muse SDK session and a controlled local provider with two synthetic repositories, Web and API, containing identically named text files. In Settings, Visual Studio Code was selected for this isolated state. Selecting API in Workspace displayed its distinct file content; Open in editor opened the actual API file in VS Code, confirmed by the native editor window's file URL. The owned editor tab and QA processes were closed; the user's supervisor and pending questions were preserved. The first fixture setup exceeded the Unix socket path limit; retrying with a short private temporary state path succeeded. No product-state migration or provider billing was involved.

The Windows x64 laptop then ran all 18 desktop Rust tests from `c803d34`, with zero failed, ignored or filtered tests (0.54 seconds). This includes selected Project root/worktree resolution, absent or stale revision refusal and the file-manager safety boundary. The cross-built binary's SHA-256 was verified before execution. Antivirus reported the binary safe without an exception. The redirected share remained read-only, so the complete passing log was read on the laptop after return-copy refusal. These are native Rust tests, not installed updater GUI acceptance.

Linux ARM64 desktop Rust tests from `ea12ed8` passed 17/17 in a pinned official Rust container after dependency setup. The source-only archive initially lacked generated runtime resources; the retry explicitly created an empty test-only resource directory. This validates the earlier editor fallback boundary, not the later Project resolver or a packaged Linux app. No Linux installation/update claim follows from this unit run.


## Selective staging (D6, 5 November)

macOS arm64 (macOS 27.0.1): isolated ad hoc `Lascoria Acceptance.app` built with `node scripts/package-macos-qa.js` from `0c612b2`, then rebuilt from the same revision plus the fixes below. It ran in `echo` mode with Muse 1.4.14-R7309.1, a short private state path and a disposable two-folder Project (App and API repositories, isolated worktrees). Edits were left in the App worktree: two separate hunks in one file, a file with staged content plus later unstaged edits, an unrelated Markdown edit, a new file, and a file under a 120-character nested path. The API worktree had one edit.

| ID | Steps | Result |
| --- | --- | --- |
| ST1 | Workspace tab, Stage and commit. Open a file's hunk list. | Pass. Lists load automatically; hunk detail stays collapsed until opened; the canvas shows no staging state. |
| ST2 | Tick hunk 2 of a two-hunk file with the pointer; Shift+Tab to a new file's checkbox and press Space; tick the long-path file; Stage selected (3). | Pass. "Staging change done"; Git shows exactly hunk 2, the new file and the long-path file added to the pre-staged file, with every other edit unstaged. With macOS keyboard navigation off (`AppleKeyboardUIMode` 0), WebKit still moves focus to checkboxes, with a visible focus ring. |
| ST3 | Tick the staged hunk under Staged, edit an unrelated file from outside the app, then Unstage selected. | Pass. Refused with "Files or the index changed since this view was loaded"; the index file was byte-identical (SHA-256) and no lock or private copy remained. The view refreshed and kept the selection; Unstage selected then applied. |
| ST4 | Commit staged changes…, read the preview, type a message, edit a file from outside the app, submit. | Pass. Refused with nothing committed and HEAD unchanged; the form kept the message. Submitting again with Return committed exactly the three staged files. Git confirmed the commit content, an empty staged diff, every unselected edit still in the worktree, the API worktree untouched, both original checkouts clean on `main`, and receipts of 3 applied and 2 rejected. |
| ST5 | Folder: API. | Pass. Only the API worktree's file is listed. |
| ST6 | Long paths in the narrow inspector (about 350 pixels). | Fixed, then pass. Long paths wrap in the lists. The first build let the commit form's diff and branch name widen the inspector past the window edge, clipping the lists. Fixed in CSS; the rebuilt app keeps the form inside the inspector, with the diff scrolling inside the form. |
| ST7 | Loading and error states. | Fixed, then pass. Refusals show their reason as an alert and a short notice. While its own action ran, the section showed "Wait for a current, idle Muse session…", which wrongly suggested the session was not ready; it now says "Applying the change…". Refusals for unstaging said "Nothing was staged"; they now say "Nothing was changed". |
| ST8 | Dark theme. | Not run natively. Driving the app in the background could not switch the theme, and a second full-screen approval timed out. The rendered workflow covers dark and light with axe checks. |

Owned QA processes were stopped and the user's own app and supervisor were not touched.

Windows x64 (Windows 10 22H2, build 19045.6466, laptop through Windows App): unsigned cross-built QA package of `ab69247` (SHA-256 `c54469cc...a3d085`) and Muse 1.4.14-R7309.1 for Windows (vendor checksum `20d18c42...018382`), both checked before unpacking into a new isolated `%LOCALAPPDATA%\LascoriaQA` folder, `echo` mode, disposable two-folder Project (a shorter long path keeps the worktree under Windows' path limit). Avast CyberCapture scanned the unsigned desktop and released it without an exception. The QA console used read-only Git check scripts from the transfer folder.

- ST1/ST2 pass: hunk detail opens on demand; hunk 2 of a.txt and the long-path file ticked by pointer, Shift+Tab to Stage selected and Enter staged exactly those, with a readable "Loading changes…" refresh.
- ST3 pass: after an outside edit, Unstage selected was refused ("nothing changed"); the index SHA-256 was identical before and after, with no lock left. The refreshed view kept the selection and the retry applied.
- ST4 pass: the preview showed exactly a.txt's line 35 hunk and b.txt's pre-staged line, scrolling inside the form. A commit after another outside edit was refused with the message kept; the retry committed `f01e9c8` on `07e37ac` with exactly those two changes. Nothing remained staged; the line 3 hunk, the later b.txt edit, notes.md, the long-path file and the new file stayed in the worktree.
- ST5 pass: the API folder listed only its own edit; its worktree and both original checkouts were unchanged and clean on `main`.
- Git for Windows printed its usual LF-to-CRLF notices for this machine's `core.autocrlf`; staging and commits were unaffected. Owned QA processes were stopped; other projects' windows on that desktop were not touched.

Linux arm64: a disposable Debian bookworm container (Docker on this Mac, kernel 7.0.14, Git 2.39.5) built the working tree with the hosted workflow's WebKitGTK packages, Node 24.17.0 checked against its published checksum and Muse 1.4.14-R7309.1 from `scripts/bootstrap-muse-test.js`. All 9 Rust staging tests passed, including the timestamp and mid-action regressions. The rendered staging and workspace workflows passed (2/2) with the Linux-built supervisor and desktop bridge in headless Chromium. A packaged WebKitGTK window was not driven, because there is no Linux desktop session here. The first two attempts failed before any test: one fixture archive from macOS `tar` carried AppleDouble `._` files that the Tauri build rejected, and that was fixed with `COPYFILE_DISABLE=1`.

## Review to delivery and map hierarchy (D7/D8, 8 November)

macOS arm64 (macOS 27.0.1): isolated ad hoc `Lascoria Acceptance.app` built with `CARGO_PROFILE_RELEASE_STRIP=none node scripts/package-macos-qa.js` from `0ed37df`, then rebuilt from `04ed4e2` after the fixes below. It ran in `echo` mode with Muse 1.4.14-R7309.1 from a short private state path. The fixture was a disposable two-folder Project (App and API), each with a local bare repository as its push URL and a `github.com/fixture/...` fetch URL, a controlled GitHub CLI via `SCH_GH_BIN`, and a second plain session. Pointer and keyboard input went to the packaged window; one passing check in the second run was started through the supervisor client to avoid unreliable background typing.

| Check | Result |
| --- | --- |
| Task name from `## Update a.txt`; ownership on cards and in the inspector | Passed |
| Next to review with ⌘J: selects the item across sessions and opens the matching tab | Passed; after the fix, the completed task comes before Muse's own reminders |
| Delivery steps: choose a test command (focus moves to the field), failing check, Ask Muse to fix (output added to the draft), external fix shows the result as changed since, rerun passes on these exact files, Stage all, Commit (message focused, Enter commits) | Passed |
| Push review shows the bare repository path, the task branch as new, the commit and its subject; push lands exactly that commit | Passed; second run pushed with Tab and Enter from the focused review heading |
| Pull request review defaults (title from the last commit, base `main`, draft on); one `gh pr create`, then the open pull request is shown | Passed |
| API folder and remote untouched | Passed |
| Dark theme in the packaged window | Passed |

Findings fixed in `04ed4e2` and rechecked in the packaged app: Muse-started tasks read "Started by Muse of …" (now "during"); Muse's runtime reminders came first in Next to review; adding a test result showed "File content added"; empty staging lists and a disabled commit button showed when nothing was uncommitted; the next step stayed scrolled out of view after a commit; the review forms did not take focus; their commit lists had no label; Details split one fact over several lines; "Push running." stayed after the push finished (success notices now clear themselves, which also fixes "Commit done." and other notices that never cleared).

After that run, review of the packaged screenshots found the push and pull-request review panels cramped: the note ran into the buttons, a commit hash row duplicated the commit list, list numbers hung outside the facts column and the pull request's source wrapped awkwardly. Both panels were restyled as one aligned fact list (destination or source, branch state, commits) with even spacing; this was checked in the rendered workflow screenshots, not in a rebuilt package.

**Linux** (Debian bookworm arm64 container, WebKitGTK 2.50.6 under Xvfb, release desktop with `custom-protocol` built from `ed37f57`, rebuilt from `ab28449`; echo provider; the same two-folder fixture and controlled GitHub CLI; X input through xdotool): task name, ownership and Next to review rendered; a test command chosen from the step and typed, passing on these exact files; Stage all; commit with a typed message and Enter; push review (bare repository path, new branch, one labelled commit) and push with Tab and Enter; pull request review defaults and one `gh pr create`, then "Pull request #31 is open"; dark theme; Ctrl+J. Found at 820 px: after Ctrl+J the canvas tools covered the inspector's tabs, because the inspector was open but not focused. Fixed by moving focus to the inspector tab a jump opens, since the panel you are working in sits above the canvas tools (`003d8e6`, rechecked at `ab28449`). A first version also kept every panel above the canvas tools on narrow windows; the full rendered suite showed that made the canvas tools unreachable, so that part was removed, with the post-commit scroll on a 1100 × 640 window. The container's minimal fonts make the canvas pill wrap and show a missing glyph for "+"; that is the container, not the app.

**Windows** (Windows 10 build 19045.6466 through Windows App; cross-built QA package from `003d8e6`, SHA-256 `EEAA9E3E…80C0A7`; WebView2; echo provider; the same fixture without a GitHub CLI): Next to review and ownership rendered; the test command `findstr Muse a.txt` chosen from the step by keyboard, passing on these exact files; Stage all; commit from the step with the message focused; push review (Windows bare repository path, new branch, one commit) and push with Tab and Enter; the step then said to install the GitHub CLI to open pull requests here; Details showed nothing left to push; Ctrl+J moved to the completed task's review. Git on the Windows host confirmed `24a7ff0 Windows delivery` on the task branch of the App remote and only `main` on the API remote. Found: after the commit the inspector ended at its bottom instead of the next step (the smooth scroll started before the card reloaded). Fixed in `ab28449` by scrolling once the reload has rendered, without animation; checked on Linux and in the rendered journey in a short window, not repeated on Windows.

**Real GitHub** (owner-approved private disposable repository `kabudu/lascoria-delivery-qa`, packaged macOS app from `0624842`, the user's own SSH key and GitHub CLI sign-in, no controlled CLI): the push review named `git@github.com:kabudu/lascoria-delivery-qa.git`, a new branch and the commit; the push landed `7e058a1` on the task branch (confirmed with `git ls-remote`); the pull request review defaulted to base `main`, the commit subject and draft; the app opened draft pull request #1 and then showed it as open; a second request through the supervisor returned #1 as existing, and GitHub still listed one pull request. The pull request was then closed; the owner deletes the repository. The check passing through the app was driven by clicks; the test command and commit were made through the supervisor client to avoid unreliable background typing.

Found: the first attempt was refused because the QA launcher isolates `XDG_CONFIG_HOME`, so the GitHub CLI could not see its sign-in (the shipped app changes that variable only for Muse's own sign-in commands; the retry set `GH_CONFIG_DIR`). The refusal exposed two product problems, fixed in this branch: the CLI's long sign-in instructions were shown verbatim with a doubled full stop, and the step still offered **Open a pull request…** while the CLI was signed out. A signed-out CLI is now named plainly ("The GitHub CLI is not signed in. Run gh auth login, then try again") and the step says to sign in instead (Rust test with a signed-out controlled CLI).

Not covered: Windows has no GitHub CLI in the QA environment, so pull requests there show only the install guidance. The app-wide hover style turns a primary button to the panel colour while the pointer is over it; that predates this work.
