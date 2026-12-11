import { invoke } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { request } from './api';

type Project = {
  id: string;
  revision: number;
  name: string;
  folders: { id: string; name: string }[];
};

export type ProjectBrowserCheck = {
  id: string;
  projectId: string;
  folderId: string;
  name: string;
  path: string;
  directory: string;
  recipe: { steps: string[]; expected: string };
  version: number;
};

export function PromoteBrowserCheck({
  reproductionId,
  fixSessionId,
  committedFolder,
}: {
  reproductionId: string;
  fixSessionId: string;
  committedFolder: string;
}) {
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<Project[]>();
  const [projectId, setProjectId] = useState('');
  const [folderId, setFolderId] = useState('');
  const [library, setLibrary] = useState<ProjectBrowserCheck[]>([]);
  const [replaceId, setReplaceId] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  const identity = useRef<{ payload: string; id: string } | undefined>(undefined);
  const project = projects?.find((entry) => entry.id === projectId);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setError('');
    void request<{ projects: Project[] }>('project/list').then(
      ({ projects }) => {
        if (!current) return;
        setProjects(projects);
        if (projects.length === 1) {
          setProjectId(projects[0].id);
          setFolderId(projects[0].folders.length === 1 ? projects[0].folders[0].id : '');
        }
      },
      (failure) => {
        if (current) setError(String(failure));
      },
    );
    return () => {
      current = false;
    };
  }, [open]);

  useEffect(() => {
    setReplaceId('');
    setLibrary([]);
    if (!projectId || !open) return;
    let current = true;
    void request<{ checks: ProjectBrowserCheck[] }>('browser/projectCheckList', { projectId }).then(
      ({ checks }) => {
        if (current) setLibrary(checks);
      },
      (failure) => {
        if (current) setError(String(failure));
      },
    );
    return () => {
      current = false;
    };
  }, [open, projectId]);

  async function save() {
    if (!project || !folderId || !name.trim()) return;
    const params = {
      projectId,
      projectRevision: project.revision,
      folderId,
      reproductionId,
      fixSessionId,
      name: name.trim(),
      directory: committedFolder,
    };
    const replaced = library.find((check) => check.id === replaceId && check.folderId === folderId);
    const payload = JSON.stringify(params);
    if (identity.current?.payload !== payload)
      identity.current = { payload, id: crypto.randomUUID() };
    setBusy(true);
    setError('');
    setSaved('');
    try {
      const check = await request<ProjectBrowserCheck>('browser/projectCheckPromote', {
        ...params,
        id: replaced?.id ?? identity.current.id,
        ...(replaced ? { expectedVersion: replaced.version } : {}),
      });
      setLibrary((prior) => [...prior.filter((entry) => entry.id !== check.id), check]);
      setReplaceId('');
      setSaved(`Saved in ${project.name}.`);
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details
      className="saved-browser-steps"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Save as a project check</summary>
      {open &&
        (projects?.length ? (
          <form
            className="preview-recording-review project-browser-save"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label>
              Project
              <select
                value={projectId}
                disabled={busy}
                onChange={(event) => {
                  const next = projects.find((entry) => entry.id === event.target.value);
                  setProjectId(next?.id ?? '');
                  setFolderId(next?.folders.length === 1 ? next.folders[0].id : '');
                  setSaved('');
                }}
              >
                <option value="">Choose a project</option>
                {projects.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </select>
            </label>
            {project && (
              <label>
                Project folder
                <select
                  value={folderId}
                  onChange={(event) => {
                    setFolderId(event.target.value);
                    setReplaceId('');
                  }}
                  disabled={busy}
                >
                  <option value="">Choose a folder</option>
                  {project.folders.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Check name
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                maxLength={100}
                disabled={busy}
              />
            </label>
            {library.some((check) => check.folderId === folderId) && (
              <label>
                Save as
                <select
                  value={replaceId}
                  onChange={(event) => {
                    const selected = library.find((check) => check.id === event.target.value);
                    setReplaceId(selected?.id ?? '');
                    if (selected) setName(selected.name);
                    setSaved('');
                  }}
                  disabled={busy}
                >
                  <option value="">New project check</option>
                  {library
                    .filter((check) => check.folderId === folderId)
                    .map((check) => (
                      <option key={check.id} value={check.id} disabled={check.version >= 8}>
                        {check.version >= 8
                          ? `${check.name} · version limit reached`
                          : `New version of ${check.name}`}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <small>Committed site folder · {committedFolder}</small>
            <button className="primary" type="submit" disabled={busy || !folderId || !name.trim()}>
              {busy ? 'Saving…' : 'Save check'}
            </button>
          </form>
        ) : (
          !error && (
            <p>
              {projects
                ? 'Create a project for this repository to save the check.'
                : 'Loading projects…'}
            </p>
          )
        ))}
      {saved && <p role="status">{saved}</p>}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}

export type BrowserCheckTarget = { id: string; name: string; revision?: string };
export type BrowserCheckOwner = { sessionId: string; turnId: string; label: string };

type CheckReceipt = {
  checkVersion: number;
  commit: string;
  checkedAtMillis?: number;
  result: {
    outcome: 'passed' | 'failed' | 'blocked';
    completed: number;
    reason?: string;
  };
};
type CheckStatus = {
  commit: string;
  receipt: CheckReceipt | null;
  history: CheckReceipt[];
  freshness:
    'current' | 'missing' | 'uncommitted' | 'checkChanged' | 'previewChanged' | 'unconfirmed';
};

const statusNotes: Record<CheckStatus['freshness'], string> = {
  current: 'Matches the current committed preview',
  missing: 'Awaiting a run',
  uncommitted: 'Commit the preview changes to run this check',
  checkChanged: 'The check has a newer version',
  previewChanged: 'The committed preview changed. Run the check again',
  unconfirmed: 'Result saved. Refresh to check the current revision',
};

function label(receipt: CheckReceipt, steps?: string[]) {
  if (receipt.result.outcome === 'passed') return 'Passed';
  if (receipt.result.outcome === 'failed') return 'Expected text missing';
  if (receipt.result.reason === 'buttonUnavailable') {
    const index = receipt.result.completed;
    return `Stopped before step ${index + 1} · ${steps?.[index] ?? 'Button unavailable'}`;
  }
  if (receipt.result.reason === 'resultAlreadyVisible')
    return 'Expected text appeared before replay';
  if (receipt.result.reason === 'pageTooComplex') return 'Preview is too large to check';
  return 'Preview unavailable';
}

function firstDifference(left: CheckReceipt, right: CheckReceipt, steps: string[]) {
  if (
    left.result.outcome === right.result.outcome &&
    left.result.completed === right.result.completed &&
    left.result.reason === right.result.reason
  )
    return 'Both previews showed the same outcome.';
  if (
    [left, right].some(
      ({ result }) => result.outcome === 'blocked' && result.reason !== 'buttonUnavailable',
    )
  ) {
    return 'A preview was blocked. See each result for details.';
  }
  const first = Math.min(left.result.completed, right.result.completed);
  return first < steps.length
    ? `First recorded difference at step ${first + 1} · ${steps[first]}`
    : 'First recorded difference at the expected result.';
}

function CheckCard({
  check,
  libraryOpen,
  targets,
  owners,
  createHandoff,
  previewEnabled,
  openBrowserSettings,
  running,
  startRun,
  endRun,
  removed,
}: {
  check: ProjectBrowserCheck;
  libraryOpen: boolean;
  targets: BrowserCheckTarget[];
  owners?: BrowserCheckOwner[];
  createHandoff?: (owner: BrowserCheckOwner, note: string) => string | undefined;
  previewEnabled: boolean;
  openBrowserSettings: () => void;
  running: boolean;
  startRun: () => boolean;
  endRun: () => void;
  removed: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [statuses, setStatuses] = useState<Record<string, CheckStatus>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [active, setActive] = useState('');
  const [ownerKey, setOwnerKey] = useState('');
  const [handoffError, setHandoffError] = useState('');
  const [code, setCode] = useState('');
  const [exporting, setExporting] = useState(false);
  const [message, setMessage] = useState('');
  const [exportError, setExportError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState('');
  const targetKey = JSON.stringify(targets.map(({ id, revision }) => [id, revision]));
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const base = { projectId: check.projectId, checkId: check.id };
  const read = (sessionId: string) =>
    request<CheckStatus>('browser/projectCheckStatus', { ...base, sessionId });
  useEffect(() => {
    if (!open || !libraryOpen) return;
    let current = true;
    generation.current++;
    setStatuses({});
    setErrors({});
    for (const target of targets) {
      void read(target.id).then(
        (value) => {
          if (current) setStatuses((prior) => ({ ...prior, [target.id]: value }));
        },
        (failure) => {
          if (current) setErrors((prior) => ({ ...prior, [target.id]: String(failure) }));
        },
      );
    }
    return () => {
      current = false;
      generation.current++;
    };
  }, [open, libraryOpen, targetKey, check.id, check.version, refresh]);

  async function runAll() {
    if (!startRun()) return;
    const run = generation.current;
    try {
      for (const target of targets) {
        if (generation.current !== run) break;
        setActive(target.id);
        setErrors((prior) => ({ ...prior, [target.id]: '' }));
        try {
          const receipt = await invoke<CheckReceipt>('browser_project_check_run', {
            ...base,
            sessionId: target.id,
          });
          const status = await read(target.id).catch((): CheckStatus => ({
            commit: receipt.commit,
            receipt,
            freshness: 'unconfirmed',
            history: [receipt],
          }));
          if (generation.current === run)
            setStatuses((prior) => ({ ...prior, [target.id]: status }));
        } catch (failure) {
          if (generation.current === run)
            setErrors((prior) => ({ ...prior, [target.id]: String(failure) }));
        }
      }
    } finally {
      setActive('');
      endRun();
    }
  }

  async function exportTest(save: boolean) {
    setExporting(true);
    setExportError('');
    setMessage('');
    try {
      if (save) {
        const saved = await invoke<boolean>('export_project_browser_test', {
          ...base,
          version: check.version,
        });
        if (saved) setMessage('Playwright test saved.');
      } else {
        const { content } = await request<{ content: string }>(
          'browser/projectCheckExportPreview',
          {
            ...base,
            version: check.version,
          },
        );
        setCode(content);
      }
    } catch (failure) {
      setExportError(String(failure));
    } finally {
      setExporting(false);
    }
  }

  const current = targets.flatMap((target) => {
    const status = statuses[target.id];
    return status?.freshness === 'current' && status.receipt
      ? [{ receipt: status.receipt, target }]
      : [];
  });
  const failed = current.find(
    ({ receipt }) =>
      receipt.result.outcome === 'failed' || receipt.result.reason === 'buttonUnavailable',
  );
  const owner = owners?.find(
    (candidate) => `${candidate.sessionId}:${candidate.turnId}` === ownerKey,
  );
  return (
    <details
      className="saved-browser-steps"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{check.name}</summary>
      <div className="project-browser-check-detail">
        {targets.length > 0 && (
          <>
            <div className="saved-browser-results" aria-live="polite">
              {targets.map((target) => {
                const status = statuses[target.id];
                return (
                  <section
                    className="preview-recording-result"
                    key={target.id}
                    aria-label={target.name}
                  >
                    <strong>{target.name}</strong>
                    {status?.receipt && (
                      <>
                        <p>
                          {status.receipt.checkVersion === check.version
                            ? label(status.receipt, check.recipe.steps)
                            : `Previous result · ${label(status.receipt)}`}
                        </p>
                        <code>
                          {status.receipt.commit.slice(0, 12)} · v{status.receipt.checkVersion}
                        </code>
                      </>
                    )}
                    <small>
                      {active === target.id
                        ? 'Running in a clean browser…'
                        : status
                          ? statusNotes[status.freshness]
                          : errors[target.id]
                            ? 'Preview unavailable'
                            : 'Checking the revision…'}
                    </small>
                    {errors[target.id] && <p role="alert">{errors[target.id]}</p>}
                    {(status?.history?.length ?? 0) > 1 && (
                      <details className="saved-browser-steps">
                        <summary>Earlier versions</summary>
                        <ul>
                          {status.history.slice(1).map((receipt) => (
                            <li key={receipt.checkVersion}>
                              v{receipt.checkVersion} · {label(receipt)} ·{' '}
                              {receipt.commit.slice(0, 12)}
                              {receipt.checkedAtMillis && (
                                <small>
                                  {' · '}
                                  {new Date(receipt.checkedAtMillis).toLocaleString()}
                                </small>
                              )}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </section>
                );
              })}
            </div>
            {current.length === 2 && (
              <p>{firstDifference(current[0].receipt, current[1].receipt, check.recipe.steps)}</p>
            )}
            <div className="row project-browser-actions">
              <button
                className="primary"
                type="button"
                disabled={running}
                onClick={previewEnabled ? () => void runAll() : openBrowserSettings}
              >
                {active
                  ? 'Checking…'
                  : !previewEnabled
                    ? 'Enable browser previews…'
                    : targets.length === 2
                      ? 'Run on both approaches'
                      : 'Run browser check'}
              </button>
              <button
                className="quiet-button"
                type="button"
                disabled={running}
                onClick={() => setRefresh((current) => current + 1)}
              >
                Refresh preview status
              </button>
            </div>
          </>
        )}
        {failed && createHandoff && Boolean(owners?.length) && (
          <details className="saved-browser-steps">
            <summary>Hand off this result</summary>
            <label>
              Owning task
              <select value={ownerKey} onChange={(event) => setOwnerKey(event.target.value)}>
                <option value="">Choose a task</option>
                {owners?.map((candidate) => {
                  const key = `${candidate.sessionId}:${candidate.turnId}`;
                  return (
                    <option key={key} value={key}>
                      {candidate.label}
                    </option>
                  );
                })}
              </select>
            </label>
            <button
              type="button"
              className="quiet-button"
              disabled={!owner}
              onClick={() => {
                if (!owner) return;
                const { receipt, target } = failed;
                const detail = [
                  `Browser check: ${check.name} (version ${check.version})`,
                  `Observed in ${target.name}, commit ${receipt.commit}`,
                  label(receipt, check.recipe.steps),
                  `Expected text: ${check.recipe.expected}`,
                  ...check.recipe.steps.map((step, index) => `${index + 1}. Press ${step}`),
                ].join('\n');
                setHandoffError(createHandoff(owner, detail) ?? '');
              }}
            >
              Prepare handoff
            </button>
            {handoffError && <p role="alert">{handoffError}</p>}
          </details>
        )}
        <details className="saved-browser-steps">
          <summary>Steps and portable test</summary>
          <ol>
            {check.recipe.steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
          <p>Expected text · {check.recipe.expected}</p>
          <button
            type="button"
            className="quiet-button"
            disabled={exporting}
            onClick={() => void exportTest(false)}
          >
            Preview Playwright test
          </button>
          {code && (
            <>
              <label>
                Playwright test
                <textarea readOnly rows={12} value={code} />
              </label>
              <p>The exported test uses the local preview configured in Playwright.</p>
              <button
                type="button"
                className="quiet-button"
                disabled={exporting}
                onClick={() => void exportTest(true)}
              >
                Save Playwright test…
              </button>
            </>
          )}
          {message && <p role="status">{message}</p>}
          {exportError && <p role="alert">{exportError}</p>}
        </details>
        <details className="saved-browser-steps">
          <summary>Manage saved check</summary>
          {confirmRemove ? (
            <>
              <p>Remove this check and its saved results from the project?</p>
              <div className="row project-browser-actions">
                <button type="button" disabled={removing} onClick={() => setConfirmRemove(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={removing || running}
                  onClick={async () => {
                    setRemoving(true);
                    setRemoveError('');
                    try {
                      await request('browser/projectCheckRemove', {
                        ...base,
                        version: check.version,
                      });
                      removed();
                    } catch (failure) {
                      setRemoveError(String(failure));
                      setRemoving(false);
                    }
                  }}
                >
                  {removing ? 'Removing…' : 'Remove check'}
                </button>
              </div>
            </>
          ) : (
            <button
              className="quiet-button"
              type="button"
              disabled={running}
              onClick={() => setConfirmRemove(true)}
            >
              Remove saved check…
            </button>
          )}
          {removeError && <p role="alert">{removeError}</p>}
        </details>
      </div>
    </details>
  );
}

export function ProjectBrowserChecks({
  projectId,
  targets = [],
  selectable = [],
  owners,
  createHandoff,
  previewEnabled,
  openBrowserSettings,
  notice,
}: {
  projectId: string;
  targets?: BrowserCheckTarget[];
  selectable?: BrowserCheckTarget[];
  owners?: BrowserCheckOwner[];
  createHandoff?: (owner: BrowserCheckOwner, note: string) => string | undefined;
  previewEnabled: boolean;
  openBrowserSettings: () => void;
  notice?: string;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const chosen = selectable.find(({ id }) => id === selected);
  const runTargets = targets.length || !chosen ? targets : [chosen];
  const [checks, setChecks] = useState<ProjectBrowserCheck[]>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [running, setRunning] = useState(false);
  const active = useRef(false);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setError('');
    void request<{ checks: ProjectBrowserCheck[] }>('browser/projectCheckList', { projectId }).then(
      ({ checks }) => {
        if (current) setChecks(checks);
      },
      (failure) => {
        if (current) setError(String(failure));
      },
    );
    return () => {
      current = false;
    };
  }, [open, projectId, refresh]);
  return (
    <details
      className="mission-inspector mission-browser-library"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Project browser checks</summary>
      {error && <p role="alert">{error}</p>}
      {notice && <p className="muted">{notice}</p>}
      {open && checks && (
        <button
          className="quiet-button"
          type="button"
          disabled={running}
          onClick={() => setRefresh((value) => value + 1)}
        >
          Refresh saved checks
        </button>
      )}
      {open && !error && !checks?.length && (
        <p>
          {checks
            ? 'Save a recorded browser check from a fix session to use it here.'
            : 'Loading checks…'}
        </p>
      )}
      {open && Boolean(checks?.length) && Boolean(selectable.length) && (
        <label className="project-browser-worktree">
          Run on a project worktree
          <select
            value={selected}
            disabled={running}
            onChange={(event) => setSelected(event.target.value)}
          >
            <option value="">Choose a session</option>
            {selectable.map((target) => (
              <option key={target.id} value={target.id}>
                {target.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="project-browser-checks">
        {checks?.map((check) => (
          <CheckCard
            key={`${check.id}:${check.version}`}
            check={check}
            libraryOpen={open}
            targets={runTargets}
            owners={owners}
            createHandoff={createHandoff}
            previewEnabled={previewEnabled}
            openBrowserSettings={openBrowserSettings}
            running={running}
            startRun={() => {
              if (active.current) return false;
              active.current = true;
              setRunning(true);
              return true;
            }}
            removed={() => {
              setChecks((prior) => prior?.filter((entry) => entry.id !== check.id));
              setRefresh((value) => value + 1);
            }}
            endRun={() => {
              active.current = false;
              setRunning(false);
            }}
          />
        ))}
      </div>
    </details>
  );
}
