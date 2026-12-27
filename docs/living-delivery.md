# Living Delivery · v0.21.0

## Goal and build order

Trace work from its owner to a verified deployment and back. Keep the map primary. Enter Delivery from canvas controls or the selected folder, open detail on selection, and preview consequential actions before approval.

1. Extend the Rust supervisor's existing workspace scope, Studio admission, task lanes and SQLite receipts. Bind previews to immutable objects, dirty state and operation inputs. Keep branch changes away from managed task identities.
2. Connect comparisons, review notes and conflict resolution to the source task. Draft selected feedback through the existing composer. Keep remote content untrusted.
3. Use the existing GitHub CLI identity and repository workflows. Reconcile requests by immutable revision and a unique operation identifier. An absent acknowledgement is never a reason to dispatch again.
4. Compose the Delivery perspective and exercise keyboard, light, dark, long data, errors, small windows and footer clearance. No new background polling.
5. Validate two overlapping changes, conflicts, failed CI, staging, lost acknowledgements and verified rollback in disposable repositories. Run Neon reviews, security and resource checks, local CI and hosted validation.

## Acceptance checklist

- [x] 01 Branch and commit map
- [x] 02 Task and agent ownership
- [x] 03 Guarded branch lifecycle
- [x] 04 Worktree activity and management
- [x] 05 Stash, inspect and restore
- [x] 06 Compare arbitrary revisions
- [x] 07 Inline and split review
- [x] 08 Filter history by agent, task and time
- [x] 09 Explain change impact
- [x] 10 Revision-bound inline comments
- [x] 11 Delegate reviewed findings
- [x] 12 Overlap prediction
- [x] 13 Three-way conflict editor
- [x] 14 Muse conflict draft
- [x] 15 Merge, rebase and cherry-pick
- [x] 16 Selective file recovery
- [x] 17 Recovery checkpoints
- [x] 18 Check state on task nodes
- [x] 19 Inspect failed steps and logs
- [x] 20 Explain failures with source references
- [x] 21 Delegate CI investigation
- [x] 22 Rerun and verify corrected revision
- [x] 23 Trusted hooks and signing
- [x] 24 Semantic version advice
- [x] 25 Editable release notes and changelog
- [x] 26 Multi-repository readiness
- [x] 27 Artifact and signature review
- [x] 28 Approved GitHub release
- [x] 29 Environment configuration
- [x] 30 Dispatch existing workflows
- [x] 31 Deployment progress and history
- [x] 32 Verify deployed revision
- [x] 33 Browser smoke checks
- [x] 34 Rehearse rollback
- [x] 35 Verify rollback without duplicate dispatch

## Scope and evidence

Checked items refer to the implementation and controlled evidence. Production deployment, live release publication and changes to a user's GitHub permissions are outside this build.

- The supervisor owns scope, branch guards and action receipts. Read-only scans have three shared slots, a 512 KiB per Git command ceiling and a 60-commit history. The first 600 review rows are interactive. The existing workspace fingerprint budget applies to mutations. Large, binary, special-file and external conflicts may need a Git client. Save additional edits before using Git's abort command.
- An ordinary staged commit keeps existing behaviour. The one-time trust option in Delivery runs executable repository code with user permissions. Inspect its dependencies before confirming. Recheck the committed tree and message after hooks. Checkpoints protect committed data only. Applying a stash leaves it available.
- Release suggestions use conventional commit subjects on a recent first-parent path. Review the version, commit range, required checks and actual artifacts before publication. A signature file is not proof that its signature is valid.
- No polling, persistent job logs or auto-retrying remote writes. Recent failure text is filtered on a best-effort basis. Review the draft before sending it. The browser check tests the selected local project preview only.

## GitHub workflow contract

Use an active workflow on the default branch and at the release commit, with a filename such as `site.yml`. Configure an existing GitHub environment and review its protection rules and workflow code. Delivery sends a published stable version tag as the workflow ref. Use the following header and supply the jobs in your own repository.

```yaml
run-name: ${{ inputs.request_id }}
on:
  workflow_dispatch:
    inputs:
      request_id:
        type: string
        required: true
      revision:
        type: string
        required: true
      environment:
        type: environment
        required: true
      mode:
        type: choice
        options: [deploy, rehearse, rollback]
        required: true
```

The workflow must reject a mismatch between the actual commit and `inputs.revision`, enforce destination permissions and deduplicate requests. A rehearsal must validate without deploying. On deployment or rollback, verify the running revision before posting a successful GitHub deployment status. The deployment must name the exact environment and SHA and include a JSON payload with `request_id` and numeric `run_id`. Lascoria checks that record against the completed workflow run, including for previously deployed commits. This is workflow-reported evidence, not an independent production probe.

Refresh history to reconcile an interrupted request. An unknown or unverified outcome blocks the environment. Check GitHub before explicitly stopping tracking. Stopping tracking does not cancel a run. Rehearsal is required before reverting to a previous verified release. History retains up to 120 requests per repository.

## Validation checklist

- [x] Supervisor test with two conflicting branches, merge, detached rebase continuation, stale approval, comment, checkout recovery and receipt replay.
- [x] Controlled GitHub CLI with failing job, rerun, publication, restart, lost dispatch, rehearsal, stale success rejection and verified rollback.
- [x] Disposable trusted hook trial with modified hook rejection and post-commit tree change detection. Signing program overrides are blocked.
- [x] Three Neon passes covering design, supervisor and visual review. Addressed branch history, signing policy, deployment correlation, query isolation, diff focus and control spacing.
- [x] Chromium and WebKit checks for three widths, keyboard-accessible controls, contrast and scroll-end clearance on synthetic data.
- [x] Native macOS light and dark screenshots for all five views. Verified focus and spacing when opening browser verification from a completed task on a synthetic staging profile.
- [x] Local CI and hosted platform checks passed at 4e65eb8. See the pull request for validation of subsequent changes.
- [x] Private GitHub sandbox with two synthetic versions. Verified both deployments, blocked rollback before rehearsal, confirmed rehearsal left the active revision unchanged and verified a fresh rollback receipt against the restored revision.

Final review follow-up. Integration sessions remain reserved even after a new rehearsal replaces them. An oversized or non-text first diff no longer prevents choosing a different file. Packaged acceptance seeds a completed turn before restarting Muse. Unused installed filter drivers no longer block a trusted commit. Driver commands remain disabled, including when the commit uses the restricted execution environment.
