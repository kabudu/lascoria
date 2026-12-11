import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { request } from './api';
import { PromoteBrowserCheck } from './ProjectBrowserChecks';

export type Recording = {
  phase: 'starting' | 'recording' | 'finishing' | 'finished' | 'interrupted';
  steps: string[];
};
type ReplayResult =
  | { outcome: 'passed' | 'failed'; completed: number }
  | {
      outcome: 'blocked';
      completed: number;
      reason:
        | 'previewChanged'
        | 'invalidCheck'
        | 'pageTooComplex'
        | 'resultAlreadyVisible'
        | 'buttonUnavailable';
    };

function replayOutcome(result: ReplayResult) {
  if (result.outcome === 'passed') return 'Passed';
  if (result.outcome === 'failed') return 'Failed';
  return 'Could not check';
}

function replaySummary(result: ReplayResult) {
  if (result.outcome === 'passed') return 'Expected text appeared after the recorded steps.';
  if (result.outcome === 'failed') return 'All steps ran, but the expected text did not appear.';
  if (result.outcome !== 'blocked') return '';
  switch (result.reason) {
    case 'buttonUnavailable':
      return `Step ${result.completed + 1} needs a single available button with the recorded label.`;
    case 'resultAlreadyVisible':
      return 'The expected text is already visible before the first step.';
    case 'pageTooComplex':
      return 'The preview has too many elements to check reliably.';
    case 'previewChanged':
      return 'The preview changed or took too long to respond.';
    case 'invalidCheck':
      return 'Review the recorded steps and expected text.';
  }
}

export type BrowserReproduction = {
  id: string;
  url: string;
  recipe: { steps: string[]; expected: string };
  problem: string;
};

type ReproductionReceipt = { url: string; result: ReplayResult };
type VerifiedComparison = {
  folder: string;
  before: { commit: string; result: ReplayResult };
  after: { commit: string; result: ReplayResult };
};
type ReproductionComparison = {
  check: BrowserReproduction;
  after: ReproductionReceipt | null;
  verified: VerifiedComparison | null;
};

export function SavedBrowserCheck({
  sessionId,
  disabled,
  projectChecksEnabled,
  previewEnabled,
  openBrowserSettings,
}: {
  sessionId: string;
  disabled: boolean;
  projectChecksEnabled: boolean;
  previewEnabled: boolean;
  openBrowserSettings: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [comparison, setComparison] = useState<ReproductionComparison>();
  const [url, setUrl] = useState('');
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState<'manual' | 'commits'>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    let current = true;
    setError('');
    void request<ReproductionComparison>('browser/reproductionCompare', { sessionId }).then(
      (value) => {
        if (current) {
          setComparison(value);
          setUrl(value.after?.url ?? value.check.url);
          setFolder(value.verified?.folder ?? '');
        }
      },
      (failure) => {
        if (current) setError(String(failure));
      },
    );
    return () => {
      current = false;
    };
  }, [sessionId, open]);

  async function replay() {
    setError('');
    setBusy('manual');
    try {
      const after = await invoke<ReproductionReceipt>('browser_reproduction_replay', {
        sessionId,
        url,
      });
      setComparison((current) => current && { ...current, after });
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(undefined);
    }
  }

  async function verify() {
    setError('');
    setBusy('commits');
    try {
      const verified = await invoke<VerifiedComparison>('browser_reproduction_verify', {
        sessionId,
        folder: folder.trim(),
      });
      setComparison((current) => current && { ...current, verified });
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <details className="layout-controls" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Replay the browser issue</summary>
      <div className="saved-browser-check">
        {comparison ? (
          <>
            <p>{comparison.check.problem}</p>
            <details className="saved-browser-steps">
              <summary>Compare committed previews</summary>
              {comparison.verified && (
                <div className="saved-browser-results" aria-live="polite">
                  <section className="preview-recording-result" aria-label="Original commit">
                    <strong>Original</strong>
                    <code>{comparison.verified.before.commit.slice(0, 12)}</code>
                    <p>
                      <b>{replayOutcome(comparison.verified.before.result)}</b>
                    </p>
                    <p>{replaySummary(comparison.verified.before.result)}</p>
                  </section>
                  <section className="preview-recording-result" aria-label="Fix commit">
                    <strong>Fix</strong>
                    <code>{comparison.verified.after.commit.slice(0, 12)}</code>
                    <p>
                      <b>{replayOutcome(comparison.verified.after.result)}</b>
                    </p>
                    <p>{replaySummary(comparison.verified.after.result)}</p>
                  </section>
                </div>
              )}
              {comparison.verified ? (
                <small>Checked folder · {comparison.verified.folder}</small>
              ) : (
                <p>Choose the same static site folder in both commits.</p>
              )}
              {previewEnabled ? (
                <form
                  className="preview-recording-review"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void verify();
                  }}
                >
                  <label>
                    Committed site folder
                    <input
                      type="text"
                      required
                      placeholder="public or ."
                      maxLength={240}
                      value={folder}
                      onChange={(event) => setFolder(event.target.value)}
                      disabled={Boolean(busy)}
                    />
                  </label>
                  <button
                    type="submit"
                    className="primary"
                    disabled={disabled || Boolean(busy) || !folder.trim()}
                  >
                    {busy === 'commits' ? 'Comparing…' : 'Compare commits'}
                  </button>
                </form>
              ) : (
                <button type="button" onClick={openBrowserSettings}>
                  Enable browser previews…
                </button>
              )}
            </details>
            {projectChecksEnabled && comparison.verified?.after.result.outcome === 'passed' && (
              <PromoteBrowserCheck
                reproductionId={comparison.check.id}
                fixSessionId={sessionId}
                committedFolder={comparison.verified.folder}
              />
            )}
            <details className="saved-browser-steps">
              <summary>Recorded steps</summary>
              <ol>
                {comparison.check.recipe.steps.map((step, index) => (
                  <li key={index}>{step}</li>
                ))}
              </ol>
              <p>Expected text · {comparison.check.recipe.expected}</p>
            </details>
            <details className="saved-browser-steps">
              <summary>Replay on a local server</summary>
              <div className="saved-browser-results" aria-live="polite">
                <section className="preview-recording-result" aria-label="Before the fix">
                  <strong>Before</strong>
                  <p>Expected text missing</p>
                </section>
                <section className="preview-recording-result" aria-label="After the fix">
                  <strong>After</strong>
                  {comparison.after ? (
                    <>
                      <code>{comparison.after.url}</code>
                      <p>
                        <b>{replayOutcome(comparison.after.result)}</b>
                      </p>
                      <p>{replaySummary(comparison.after.result)}</p>
                    </>
                  ) : (
                    <p>Awaiting replay</p>
                  )}
                </section>
              </div>
              <small>This replay uses your local server. Its Git revision is unverified.</small>
              {previewEnabled ? (
                <form
                  className="preview-recording-review"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void replay();
                  }}
                >
                  <label>
                    Fix worktree preview address
                    <input
                      type="url"
                      required
                      maxLength={1024}
                      value={url}
                      onChange={(event) => setUrl(event.target.value)}
                      disabled={Boolean(busy)}
                    />
                  </label>
                  <button
                    type="submit"
                    className="quiet-button"
                    disabled={disabled || Boolean(busy) || !url.trim()}
                  >
                    {busy === 'manual'
                      ? 'Replaying…'
                      : comparison.after
                        ? 'Replay again'
                        : 'Replay after fix'}
                  </button>
                </form>
              ) : (
                <button type="button" onClick={openBrowserSettings}>
                  Enable browser previews…
                </button>
              )}
            </details>
          </>
        ) : (
          !error && <p role="status">Loading the saved check…</p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </details>
  );
}

export function PreviewRecording({
  id,
  recording,
  disabled,
  sessionId,
  sourceTurnId,
  prepareFix,
}: {
  id: string;
  recording: Recording | null;
  disabled: boolean;
  sessionId: string;
  sourceTurnId: string;
  prepareFix?: (draft: BrowserReproduction) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [removed, setRemoved] = useState<number[]>([]);
  const stepList = useRef<HTMLOListElement>(null);
  const discardButton = useRef<HTMLButtonElement>(null);
  const [expected, setExpected] = useState('');
  const [problem, setProblem] = useState('');
  const [result, setResult] = useState<ReplayResult>();
  const selected =
    recording?.steps.flatMap((_, index) => (removed.includes(index) ? [] : [index])) ?? [];
  async function run() {
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      setResult(
        await invoke<ReplayResult>('browser_tab_replay', {
          id,
          selected,
          expected: expected.trim(),
        }),
      );
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(false);
    }
  }
  async function prepare() {
    if (!prepareFix || busy) return;
    setBusy(true);
    setError('');
    try {
      const draft = await invoke<BrowserReproduction>('browser_reproduction_save', {
        id,
        sessionId,
        sourceTurnId,
        problem: problem.trim(),
      });
      prepareFix(draft);
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(false);
    }
  }
  async function control(action: 'start' | 'finish' | 'discard') {
    setBusy(true);
    setError('');
    try {
      await invoke('browser_tab_record', { id, control: action });
      if (action !== 'finish') {
        setRemoved([]);
        setExpected('');
        setProblem('');
        setResult(undefined);
      }
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="preview-recording">
      {!recording && (
        <>
          <p>Record up to eight button presses in the preview. Use test data.</p>
          <button
            className="primary"
            type="button"
            disabled={busy || disabled}
            onClick={() => void control('start')}
          >
            Start recording
          </button>
        </>
      )}
      {recording?.phase === 'starting' && <p role="status">Starting recording…</p>}
      {recording?.phase === 'recording' && (
        <p role="status">
          Recording · {recording.steps.length} of 8 presses. Use the preview window.
        </p>
      )}
      {recording?.phase === 'finishing' && <p role="status">Finishing recording…</p>}
      {recording?.phase === 'interrupted' && (
        <>
          <p role="status">The recording ended before it could be reviewed.</p>
          <button
            className="primary"
            type="button"
            disabled={busy || disabled}
            onClick={() => void control('start')}
          >
            Start a new recording
          </button>
        </>
      )}
      {recording?.phase === 'finished' && (
        <>
          <strong>Recorded steps</strong>
          {recording.steps.length === removed.length ? (
            <p>No button presses to review.</p>
          ) : (
            <ol className="preview-recording-steps" ref={stepList}>
              {selected.map((index, position) => {
                const step = recording.steps[index];
                return (
                  <li key={index}>
                    <span>{step}</span>
                    <button
                      className="quiet-button"
                      type="button"
                      aria-label={`Remove press ${position + 1}: ${step}`}
                      disabled={busy}
                      onClick={(event) => {
                        if (event.currentTarget === document.activeElement) {
                          const buttons = stepList.current?.querySelectorAll('button');
                          (
                            buttons?.[position + 1] ??
                            buttons?.[position - 1] ??
                            discardButton.current
                          )?.focus();
                        }
                        setResult(undefined);
                        setRemoved((current) => [...current, index]);
                      }}
                    >
                      Remove
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
          {selected.length > 0 && (
            <form
              className="preview-recording-review"
              onSubmit={(event) => {
                event.preventDefault();
                void run();
              }}
            >
              <label>
                Expected visible text
                <input
                  required
                  maxLength={160}
                  value={expected}
                  disabled={busy}
                  onChange={(event) => {
                    setResult(undefined);
                    setExpected(event.target.value);
                  }}
                />
              </label>
              <p>The check opens a clean preview. Use a local test server.</p>
              <button
                className={result?.outcome === 'failed' && prepareFix ? 'quiet-button' : 'primary'}
                type="submit"
                disabled={busy || !expected.trim()}
              >
                {busy ? 'Replaying…' : 'Replay check'}
              </button>
            </form>
          )}
          {result && (
            <div className="preview-recording-result" role="status">
              <strong>{replayOutcome(result)}</strong>
              <small>Unverified local preview</small>
              <p>{replaySummary(result)}</p>
            </div>
          )}
          {prepareFix && result?.outcome === 'failed' && (
            <form
              className="preview-recording-review"
              onSubmit={(event) => {
                event.preventDefault();
                void prepare();
              }}
            >
              <label>
                What went wrong?
                <textarea
                  rows={2}
                  maxLength={800}
                  required
                  value={problem}
                  disabled={busy}
                  onChange={(event) => setProblem(event.target.value)}
                />
              </label>
              <button
                type="submit"
                className="primary"
                disabled={busy || disabled || !problem.trim()}
              >
                Prepare Muse session
              </button>
              <p>Review the prompt before starting Muse in an isolated worktree.</p>
            </form>
          )}
        </>
      )}
      {recording && recording.phase !== 'interrupted' && (
        <div className="row preview-recording-actions">
          {recording.phase === 'recording' && (
            <button
              className="primary"
              type="button"
              disabled={busy}
              onClick={() => void control('finish')}
            >
              Finish recording
            </button>
          )}
          <button
            className="quiet-button"
            type="button"
            disabled={busy}
            ref={discardButton}
            onClick={() => void control('discard')}
          >
            Discard recording
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
