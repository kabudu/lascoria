import { useState } from 'react';

type Destination = 'account' | 'start' | 'usage' | 'relay' | 'notifications';
const guides: { title: string; text: string; destination?: Destination; action?: string }[] = [
  {
    title: 'Install Muse and connect your account',
    text: 'Lascoria needs a compatible Muse installation. Open Muse account to install the tested version or choose an existing installation. Installation starts only when you choose it. If setup fails, retry or choose another supported installation; saved conversations remain available.',
    destination: 'account',
    action: 'Open Muse account',
  },
  {
    title: 'Subscription sign-in and API keys',
    text: 'Continue with Muse opens browser sign-in for your subscription. A signed-in subscription takes precedence over a saved Meta API key. API billing is never selected automatically if subscription access expires. Keys use your operating system’s secure credential store. Reconnect if Muse reports expired or revoked access.',
    destination: 'account',
    action: 'Manage connection',
  },
  {
    title: 'Start a session and choose a folder',
    text: 'A session is an independent Muse conversation attached to a folder. New session can create an isolated Git worktree from committed files, leaving uncommitted changes in the original checkout. Use Browse to choose a folder, or enter its full path. Cancelling keeps your entry. Selection stays local until Save or Start; it does not approve Muse tool permissions. Check the chosen folder before starting. Session name is optional at creation; Rename session beside the heading changes it later. Blank names use the folder name. Choose Project in the start dialog to save a named set of up to eight separate folders. Save validates the full paths; the first folder is the default. Start project session sends these roots to Muse. Edit a saved Project for future sessions; existing sessions keep their folders until you tick Use the updated folders for this task above the composer. That applies the new folders with that task, as long as the default folder is unchanged; a new default folder needs a new session. Tick Give each folder its own isolated worktree to start a Project session in which every folder (each must be a Git repository root) works on its own task branch; such a session keeps its starting folders. In the Workspace and Diff tabs of a Project session, choose the folder first: changes, tests, snapshots and commits apply to that repository only, never combined.',
    destination: 'start',
    action: 'New session',
  },
  {
    title: 'Explore a change before editing',
    text: 'Open Explore architecture from the command palette and select Explore impact. Leave the question blank for starting points or describe a change. Choose scope to include folders from linked projects. Follow imports, check test coverage and review suggestions before saving them. Include excerpts to preview a draft. Adding it to the composer does not send it.',
  },
  {
    title: 'Arrange the constellation',
    text: 'Working nodes show an animated activity bar, not a completion percentage. Nodes waiting for you, queued, disconnected or finished stay still; reduced-motion settings keep the indicator static. Drag nodes to arrange tasks. Pinch or use Ctrl/Cmd plus the mouse wheel to zoom around the pointer; two-finger scrolling pans. Show tools opens zoom and fit controls. Floating panels can move and collapse without rearranging nodes. Arrow keys navigate nodes; Shift plus an arrow moves the focused node. Each card says whose task it is: yours, or a subagent or workflow step of another task. F on a focused card, or Fold in the inspector, folds that task’s subtasks into its card without moving anything; a subtask that needs you stays visible. Dotted curves connect successive tasks in the same session; they show conversation order, not dependencies. Solid curves show tasks started by Muse, and dashed curves show links you added. New cards use free visible space around panels first, while saved positions stay put. Show current task reveals active work without replacing an older task you deliberately inspect. The out-of-view action reveals a hidden card; Show tools also offers Fit to view. When there is no usable room, move or collapse a panel. New positions normally save with the layout; if saved layout storage is full, they are marked temporary. The task list offers an alternative to the map.',
  },
  {
    title: 'Edit files and find context in Living Studio',
    text: 'Open Studio from the task inspector. Choose Edit file to pause new Muse work in that folder while you make changes. Save and release control when you finish. Search project looks through local decisions, source files and recent messages. Choose excerpts and preview the draft before sending it. The terminal runs with your computer permissions. Only run commands you trust.',
  },
  {
    title: 'Change model and reasoning effort',
    text: 'Choose Model & effort in the main header for the selected session. The task inspector also has a shortcut. Model changes apply at the next model call, which may occur within a running task. Effort changes apply to subsequent tasks. The slider uses the selected model’s supported levels and default. Changing settings retains the conversation and existing approvals.',
  },
  {
    title: 'Control session permissions',
    text: 'Choose Permissions in the main header. Ask me reviews eligible actions, Auto-review delegates eligible decisions to Muse, and Read-only prevents approvals for commands and writes in Lascoria. Changes require confirmation and affect the named session. Future-session defaults are separate. Advanced settings show Muse approval rules and sandbox details. Checking capabilities starts a normal Muse task with your current model and permissions; it can use your allowance and may ask for approval. Results apply only to the exact checked command and boundary, not every tool or future action. Lascoria never retries outside the sandbox automatically.',
  },
  {
    title: 'Find and continue earlier work',
    text: 'Archive in the Sessions panel header archives the selected session after confirmation. Show archived sessions reveals retained sessions for read-only inspection. Turning it off hides archived work from the list, canvas and inspector, and selects an unarchived session if one is available. If all sessions are archived, the canvas clears until you show archived sessions or start a new one. Search history in the workspace menu finds words in the latest 100 messages Lascoria keeps for each session, including archived sessions. Use Search in to choose All sessions or one live or archived session. Choose a retained result to select its task and focus the matching message; if the current view no longer has that message or task, refresh the search or export its transcript. Clearing the query clears the results, and Retry search keeps your query and session choice after a temporary failure. An archived session is read-only; Continue in a new session starts a separate session in its retained task folder, or in the original folder if the task folder was discarded, and links the two. Nothing is sent to Muse until you start a task. Export transcript beside the session heading saves those retained messages as a Markdown file you choose; it contains your conversation, so store it privately.',
  },
  {
    title: 'Understand usage and tokens',
    text: 'Type /insights or choose Usage insights in the workspace menu. Pick dates, then select a bar to find the busiest tasks. History lets you export the selection, pause collection or delete local readings. The Subscription usage icon in the header opens a quick view of your current and weekly allowance when signed in with a Muse subscription. Choose Account & usage there for details. Account & usage is also in the workspace menu and shows Muse’s most recent report of your current-window and weekly subscription allowance, when each resets and how old the report is. Muse reports one allowance for your account, so every session shows the same figures. It does not send a model request or interrupt work. Missing or out-of-date reports are shown as unknown, never as 0% used. Subscription allowance is different from task tokens and API billing; provider billing details remain with your provider. Enter /usage in the composer for the same local view.',
    destination: 'usage',
    action: 'View usage',
  },
  {
    title: 'Choose a Muse skill',
    text: 'Enter / in the task composer to browse skills available to that session. Search and choose a skill, then review the task before sending. Choosing a skill alone does not submit a task. Availability depends on Muse and the session’s folder and configuration; Muse tool permissions still apply.',
  },
  {
    title: 'Files and attachments',
    text: 'Attach file beside the composer adds PNG, JPEG, GIF or WebP images (up to 5 MB each, 4 per task), one MP4 or QuickTime video per task (up to 100 MB, and only with Meta models, the only ones Muse sends video to) and UTF-8 text files such as code, notes or logs (up to 256 KB each, 4 per task). Pasting files, or dropping them onto the composer from your file manager, does the same; folders cannot be attached, but you can drop folders onto Project setup. Attachments wait, privately, for that session until you start a task; they are not sent with steering, and Remove deletes a waiting one. A text file is added to the task as clearly marked text, and the transcript names it without repeating it. When you send a video, Muse uploads it to your model provider’s file storage, where it can be kept for up to 30 days, and keeps a copy in the session for as long as the session exists. PDFs, audio, archives and office documents cannot be attached because Muse has no way to read them here. Typing a filename is not the same as attaching its bytes. Check attachments and task text before sharing private material.',
  },
  {
    title: 'Messages between local sessions',
    text: 'Connect sessions selects another Lascoria-managed Muse session for the same user on this computer. Sharing saves selected text in a local inbox without calling a model. Ask Muse about this explicitly starts a task when the recipient is idle. The header shows new messages across sessions and opens the exact conversation. Opening does not mark messages viewed. Viewed in Lascoria is a separate user acknowledgement. Optional Muse messaging permission allows at most eight agent messages per connection; disconnect revokes access. Files, conversation histories and tool permissions stay separate.',
    destination: 'relay',
    action: 'Open local messages',
  },
  {
    title: 'Questions, approvals and completed work',
    text: 'Attention lists questions, tool permission requests and work needing inspection. Next to review in the header, or Cmd+J (Ctrl+J), goes to the next item across sessions: permission requests and questions first, then failures, interruptions and finished work. Answer or approve only after reviewing the request. A completed task does not prove its changes are correct. Inspect the diff, tests and evidence for the exact revision. Mark completion inspected acknowledges your review; it does not run tests or accept evidence automatically. Notifications in the workspace menu can also tell you about questions, permission requests, problems and finished tasks while Lascoria is in the background; they name the session, never your task text, and stop when you close Lascoria.',
    destination: 'notifications',
    action: 'Notification settings',
  },
  {
    title: 'Background work, drafts and recovery',
    text: 'Log out in the workspace menu asks what should happen: close Lascoria and keep work running, pause work and quit, or sign out of Muse and quit. You can save the first two as what closing the window does. By default, closing the window leaves authorised work running. Reopening reconnects to retained progress. Drafts save locally; resolve competing copies before closing. Signing out cancels running tasks, because they need your sign-in, and retains conversations for later continuation. An uncertain command is not automatically repeated: inspect its acknowledgement and transcript before retrying. Data & backups in Settings makes private local backups, exports or imports them, and restores one the next time Lascoria starts; your sign-in and billing choice are kept. It also removes archived sessions and compacts older history when storage limits approach, making a backup first and leaving task folders on disk.',
  },
  {
    title: 'Use fewer tokens',
    text: 'Settings, Token efficiency can warn when a task uses more tokens than a budget you choose, and can stop it (a soft limit, because Muse reports usage after each model call). It warns when Muse repeats the same tool call, can ask before you start more tasks while several are running, and can start new sessions with the lowest reasoning effort the model offers. When the conversation nears the model’s context limit, Compact conversation asks Muse to summarise older messages; Lascoria never shortens your transcript itself. In the Workspace tab, a test result whose folder has not changed since can be added to the task draft instead of running the tests again. Token use in the inspector shows what each session and task used.',
  },
  {
    title: 'Decision assistance with your own API key',
    text: 'Settings, Decision assistance connects Jev (TypeSafe), SubQ or OpenAI Decisions with your own API key, kept in your system’s secure storage and billed by that provider, not by Muse. Nothing is sent until you save a key, turn the provider on and allow a workspace. Manual reviews: in the Diff tab, select a saved snapshot, open Optional decision assistance, read the exact text in the preview and send it. Background triage: for workspaces you turn on, finished tasks and waits for you are sent automatically (only the parts you choose), at most once each, and a small note says when a session likely needs you. Muse can ask: for workspaces you turn on, sessions started afterwards get a tool to ask one question about text it chooses. Answers are estimates that never approve anything; mark them Seems right or Seems wrong, and see the Usage summary for requests, tokens and timing.',
  },
  {
    title: 'Settings',
    text: 'Settings… in the workspace menu keeps every app setting in one place, grouped by what it affects: Lascoria (general, editor, notifications, updates), Muse (account and usage, token efficiency), Integrations (decision assistance) and Data & privacy (backups, support report). Type in Search settings to find one by what it controls, for example "theme" or "backup", and press Enter to open the first match. Changes apply straight away.',
  },
  {
    title: 'Stage, commit and open your editor',
    text: 'Choose an editor in Settings to open individual files. The File manager option opens folders only. Open in editor beside the session heading opens the session folder in the editor chosen in Settings, Editor; Repository context and new files in the Workspace tab have their own Open in editor buttons. Lascoria passes only the path. In the Workspace tab of an isolated task, Deliver this work shows one next step at a time: run a test command on the current files, send a failing result to Muse, stage, commit, push and open a pull request. A test result counts only while the files are exactly those it ran on. Push and Open a pull request first show the destination, branch and commits and use your own Git and GitHub CLI sign-in; nothing is force-pushed and an open pull request from the branch is shown instead of opening another. Under Choose files and hunks, Stage and commit lists changes as Not staged and Staged. Select whole files or individual hunks and choose Stage selected or Unstage selected; Stage all stages every change. Commit staged changes shows the exact content first and records only what is staged on the task branch, leaving every other edit in the worktree. If files or the index change after the list loads, the action is refused and the list refreshes. New, deleted, binary and permission-changed files are staged whole, and renames appear as a removed and a new file. If the PR base has moved, use Update from base to preview incoming changes. Resolve and stage conflicts in a Lascoria base update, review the merge, then run fresh checks before pushing. Use your Git client to finish merges started outside Lascoria. Hooks and commit signing are not run. Some repositories use programs such as Git LFS to convert file contents. Background previews, task-folder checkout and commits refuse files that need configured Git conversion filters; use your Git client for those files. Unused filter settings do not block ordinary files.',
  },
  {
    title: 'Updates and troubleshooting',
    text: 'On macOS, choose Check for Updates in the Lascoria menu for a direct update dialog. Settings, Updates is available on every platform. Automatic checks run every six hours unless you turn them off, without opening a dialog. An available update stays in the toolbar until installed; dismissing its dialog keeps it available. Download and Install and restart are separate steps you choose; updates are signature-checked first. On macOS, Windows and Linux, installing saves your drafts and layout, pauses running work and stops the background service before replacing its files. Continue the same sessions after restart; interrupted commands are not automatically replayed. If installation fails after the service stops, you can retry it. Development builds cannot update themselves. Older macOS versions 0.1.2 and 0.1.3 may reject a universal update address; download the current macOS installer from GitHub Releases and quit Lascoria safely before replacing the app. Wait for active tasks to finish before replacing app files. Lascoria finishes older background-service updates automatically when work is idle; active tasks, questions and approvals stay open. If that fails, choose Try again. If recovery fails, reopen Lascoria to review your saved work. For provider authentication errors, open Muse account and reconnect. Diagnostics contains local technical timings for troubleshooting; it is not a billing or complete resource report. When asking for help, Support report in Settings prepares a summary of versions, session states and data sizes that you can read before saving; it contains no tasks, conversations, paths, names or keys. Lascoria keeps no log files. Keep transcripts private.',
  },
];
export function Help({
  navigate,
  available,
}: {
  navigate: (destination: Destination) => void;
  available: Partial<Record<Destination, boolean>>;
}) {
  const [query, setQuery] = useState('');
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const results = guides.filter((guide) =>
    words.every((word) => `${guide.title} ${guide.text}`.toLocaleLowerCase().includes(word)),
  );
  return (
    <section className="help-panel" aria-label="Lascoria help">
      <p>
        Quick guides, available offline. No account details or questions are sent to a help service.
      </p>
      <label htmlFor="help-search">Search help</label>
      <input
        id="help-search"
        type="search"
        value={query}
        maxLength={200}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Try skills, recovery or local messages"
      />
      <p className="muted" role="status">
        {results.length} {results.length === 1 ? 'guide' : 'guides'}
      </p>
      {!results.length && (
        <p>
          No matching guides. Try fewer words or{' '}
          <button className="quiet-action" onClick={() => setQuery('')}>
            show all guides
          </button>
          .
        </p>
      )}
      <div className="help-results">
        {results.map((guide) => (
          <details key={guide.title} open={words.length ? true : undefined}>
            <summary>{guide.title}</summary>
            <p>{guide.text}</p>
            {guide.destination && available[guide.destination] && (
              <button onClick={() => navigate(guide.destination!)}>{guide.action}</button>
            )}
          </details>
        ))}
      </div>
    </section>
  );
}
