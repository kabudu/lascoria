# Explore alternatives

From an unstarted task on a saved Project Mission, explore two approaches from one committed baseline. Each approach gets a named Muse session and its own worktree. Compare their changes against the baseline, run the same developer-approved check in both worktrees, and record which approach to carry forward and why. If neither qualifies, leave the decision open.

## Implementation checklist

- [x] Store a bounded decision on the mission task with two named briefs, a pinned Git commit, shared criteria and check, and durable start and turn identities.
- [x] Start isolated Muse sessions from the pinned commit using the existing startup and turn lanes. Each session can be started independently. Preserve the user's original checkout, the losing branch and ordinary permission and Attention behaviour.
- [x] Compare committed changes, current check results and optional reviewer notes. Changes to criteria invalidate previous checks. Changed commits make the affected evidence require a fresh check.
- [x] Treat either approach as stale when it used older upstream evidence. Require a fresh Muse turn and check on that approach before selection. If both checks fail, keep the decision open and explain the available next actions.
- [x] Require an explicit choice and rationale. Adopt only a current passing result after both approaches have current definitive checks. Reuse mission evidence and the existing independent review and delivery gate.
- [x] Verify the whole flow with the controlled Muse provider and a temporary Git repository. Cover restart, an advanced source HEAD, criteria changes, stale evidence, rejected adoption and the original checkout. Check desktop and narrow accessibility and layout. Assemble only the chosen commit in the integration worktree.
- [x] Check the side-by-side comparison and record a choice at 820 pixels in a packaged macOS WebKit app with the controlled Muse provider. Keep the decision action fully visible with a long approach brief, and verify the full brief expands on request. Return to the mission and verify accepted evidence.
- [x] Run the native workflow with live Muse Wonder. Answer a real question, verify the same checks and restart recovery, send a finding back to its owner, review the corrected commit and deliver it to a disposable local remote.

The draft PR records final-head local CI and hosted status. Publication has a separate gate.

## Boundaries and recovery

The first increment supports one repository per decision and two approaches per saved task. The Rust supervisor owns the saved decision, validates the project and pins the original checkout's committed HEAD. Muse receives each approach's brief in its own session, without another approach's transcript or uncommitted files. The worktrees isolate Git changes. Local checks run with the existing developer test runner's access and limits.

Open **Explore alternatives** from the task inspector, then name both approaches and enter the shared check you want to run. Start each session explicitly. Commit changes from its Workspace, then return to Project Mission to compare. If Muse asks for input, open the question from the approach card or the existing Attention queue.

Session and turn requests use stable identities. An uncertain request is reconciled with the existing journal rather than replayed. Results bind the exact commit, file fingerprint and shared criteria version. In a dependent task, both arms must have used the current accepted upstream evidence. A change to those inputs requires a fresh Muse turn for each affected arm. The full decision and both branches remain inspectable after the choice. The check must finish with an exit status on unchanged files. A comparison displays at most 28 KB of diff per approach and gives a link back to the worktree for larger diffs. It shows an excerpt of the existing, bounded local check output. Review notes are entered by the developer against a specific compared revision. The chosen work becomes task evidence, and later edits invalidate that evidence through the normal Mission path. Delivery still goes through a tested integration and independent review.

## Live macOS acceptance

An isolated packaged macOS app used a Muse subscription with Muse Code and the official SDK at 1.4.25. Two Muse Wonder sessions edited a synthetic normalizer from the same baseline. One raised a native question and continued when answered from the comparison. The shared check failed for one approach and passed for the other. Uncommitted edits blocked adoption, revised criteria required fresh checks, and the exact comparison survived a supervisor restart.

An independent Muse Wonder reviewer identified that the selected implementation removed more whitespace than intended. The finding reached the owning session's draft. The corrected implementation passed additional newline and non-breaking-space checks and received a fresh independent review. The disposable local remote contained the exact approved revision, while the original checkout and other approach were preserved. This acceptance used the macOS app and a synthetic repository. Windows and Linux have hosted checks recorded separately.
