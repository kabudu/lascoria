# Living Agents, v0.17.0

Goal: intervene in one agent, compare a different path and return to the original task without losing work. Put the controls beside the selected task and keep the canvas clear.

## Implementation and acceptance

- [x] Probe the pinned Muse Code 1.5.1 host in an isolated workspace. The controlled provider admitted goals, recaps, task and helper lists, external waits, forks and side chats. Releasing ownership before resume is necessary. A side conversation starts empty.
- [x] Route explicit, generation-bound actions through the Rust command journal and official SDK. Reject stale targets and avoid automatic replay on ambiguous outcomes.
- [x] Agent control. Message a helper, assign follow-up work, interrupt, stop, resume, reopen, close and request its result. Keep the parent task visible.
- [x] Conversation branching. Fork through a finished turn or open a side chat. Record the source session and turn. Transfer ownership to a new durable lane without stopping the parent or granting new workspace trust.
- [x] Workflow intelligence. Pause, resume or cancel a run. Retry or skip a specific child attempt. Set, edit, pause, resume and clear a native goal, including a reviewed mission objective. Declare and clear external waits.
- [x] Continuity. Request or cancel a recap. Queue a later instruction and withdraw it before launch. Inspect, background or stop individual tools. Offer clarification with structured questions.
- [x] Exercise command admission, session isolation, failure and reconnect paths. Check narrow and wide layouts, keyboard navigation, accessibility and both themes. Review resource and permission boundaries.
- [x] Review handoff failure, command safety during recovery, concurrent edits, bounded worker state and the accessibility of inspector actions.
- [x] Exercise the native inspector on macOS and Linux in both themes using a controlled provider. Check the fork and goal forms, create and open a side chat, return to its source and request a recap.
- [x] Confirm Windows cold-start handoff in the packaged app. After correcting the timeout, a side chat opened empty, the original task remained accessible, a recap completed and a fork retained the task. Review both themes.
- [x] Check failed and pending handoffs, wait visibility, queue races, recap expiry and Studio protection with focused tests. Track final local and hosted checks in the PR.

## Scope

Use the existing session worker and durable receipts. Acknowledgement means Muse received the request. Completion comes from the observed session. A fork copies conversation history, not files or Git history. Plugin administration and standalone model calls remain separate proposals. Do not change the installed Muse binary or auto-update the user's hosts.

## Using the controls

Select a task on the canvas, then expand **Agent controls** in the inspector. A selected helper or workflow has its own controls in the same place. Review the target and confirm before sending. To explain why none of the answers to a question fit, choose **None of these fit?**.

**Fork here** copies the conversation through a completed turn. **Side chat** starts empty. Open the new conversation from the confirmation or Sessions. Use **Return to** in the new conversation to go back. Both conversations see the same files. For isolated worktrees use Explore alternatives. The original worktree owner must retain sole control of its lifetime.

## Validation and limits

- The pinned SDK and a local controlled provider exercised durable fork and side chat handoff, replay of a duplicate request, parent continuity, recap, external waits, queued instruction withdrawal, clarification and goal changes. A separate controlled workflow probe observed a pause and a resume acknowledgement with a new turn. These trials used synthetic work.
- A controlled workflow accepted a message to its running helper and a result-read request. An isolated shell trial identified a release target missing from the task list. With both sources checked, the same tool moved to the background, stopped and produced a cancelled terminal event. The inspector uses the recorded step outcome when its lifecycle status is terminal.
- Rust guards check session generation, folder identity, worktree ownership and unexpected fields. Worker tests exercise wrong targets, wrong source, outdated attempts, data minimisation, recap cancellation and immediate queue launch.
- Playwright exercises keyboard review, target selection, layout overflow and accessibility at 390, 820 and 1440 pixels across light and dark themes. No roster request occurs while collapsed.
- Inventories return up to 100 entries of each kind. Queue previews cover up to 16 instructions admitted here. Queue previews, recap and wait indicators are local to the current worker. Check the conversation and command receipts after reconnecting. Never automatically repeat a request with uncertain delivery.
- [x] Reproduce and distinguish a successful browser approval followed by a macOS Keychain save timeout. Check that the account screen explains recovery, the SDK message stays private and API billing stays inactive. Test retry with the controlled account host.
- [x] Live subscription on macOS. A fork recalled the parent's test phrase, a linked side chat started empty and answered independently, and a recap preserved the phrase. The parent generation and turn count were unchanged and no project files changed.
- [x] Staged macOS desktop runtime with the pinned Muse host and a controlled provider. Disconnect the client before receiving the fork response. The same request returned the same branch before and after a supervisor restart, with exactly two sessions. A foreground shell command moved to the background, was stopped and ended cancelled. A workflow helper returned its result while its lifecycle still said in progress. Show **Result ready** on the node and expand **Helper result** locally without sending another command. Only offer **Request result** if the local answer is missing.
