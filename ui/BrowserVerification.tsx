import { PreviewRecording, type BrowserReproduction, type Recording } from './BrowserReproduction';
import { invoke } from '@tauri-apps/api/core';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { request } from './api';
import type { BrowserCheck, Json, SessionRow, Task } from './types';

export function BrowserVerification({
  session,
  canEnable,
  disabled,
  read,
  mutate,
  launch,
  previous,
  journeys,
  owner,
}: {
  session: SessionRow;
  canEnable: boolean;
  previous?: BrowserCheck;
  disabled: boolean;
  journeys: boolean;
  owner?: { id: string; label: string };
  read: (sessionId: string) => Promise<Json>;
  mutate: (operation: string, params: Json) => Promise<Json>;
  launch: (
    url: string,
    criteria: string,
    folderId?: string,
    manual?: boolean,
    steps?: string[],
  ) => Promise<unknown>;
}) {
  const [setup, setSetup] = useState<{ setup: string; message?: string; refused?: string }>();
  const [manual, setManual] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [url, setUrl] = useState(previous?.url ?? 'http://localhost:');
  const [criteria, setCriteria] = useState(previous?.criteria ?? '');
  const [steps, setSteps] = useState(previous?.steps?.join('\n') ?? '');
  const savedJourneys = journeys
    ? (session.browserChecks ?? []).filter((check) => check.steps?.length)
    : [];
  const folders = session.projectContext?.folders;
  const [folder, setFolder] = useState(
    folders?.find((entry) => entry.id === previous?.folderId)?.id ?? folders?.[0]?.id,
  );
  const unavailable =
    session.state.browserSetupSupported !== true || setup?.setup === 'unavailable';
  const enabled = canEnable && session.browserComputerUseEnabled === true;
  const canOptIn = canEnable && !enabled && session.durability === 'durable' && unavailable;
  const ready = setup?.setup === 'readyForTarget';
  const manualPreview = (unavailable && !canOptIn) || manual;
  const starting = setup?.setup === 'inProgress';
  const restartRequired = setup?.setup === 'restartRequired';
  const setupUnconfirmed = setup?.setup === 'unconfirmed';
  const localSessionRefused = setup?.refused === 'setup.not_local_interactive';

  useEffect(() => {
    let active = true;
    if (session.state.browserSetupSupported === true)
      void read(session.id)
        .then((result) => {
          if (active) setSetup(result);
        })
        .catch((e) => {
          if (active) setError(String(e));
        });
    return () => {
      active = false;
    };
  }, [session.id, session.generation, session.state.browserSetupSupported, read]);

  async function act(action: () => Promise<unknown>) {
    setWorking(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(false);
    }
  }

  async function reconnect(computerUse?: boolean) {
    const reply = await mutate('resume', {
      sessionId: session.id,
      ...(computerUse === undefined ? {} : { computerUse }),
    });
    if (reply?.status !== 'applied' && reply?.status !== 'accepted')
      throw Error(reply?.error?.message ?? 'Muse could not reconnect.');
  }

  return (
    <form
      className="browser-verification-form"
      onSubmit={(event) => {
        event.preventDefault();
        if ((ready || manualPreview) && !working && !disabled)
          void act(() =>
            launch(
              url.trim(),
              criteria.trim(),
              folder,
              manualPreview,
              journeys && !manualPreview
                ? steps
                    .split('\n')
                    .map((step) => step.trim())
                    .filter(Boolean)
                : undefined,
            ),
          );
      }}
    >
      {owner && (
        <p role="status">
          {owner.id === session.id
            ? 'Muse reports that this session has browser control.'
            : `Muse reports browser control in ${owner.label}. Review any handoff request in Attention.`}
        </p>
      )}
      {!ready && !manualPreview ? (
        <>
          {localSessionRefused ? (
            <p role="status">
              Muse could not confirm an interactive Mac session. You can open the preview yourself
              and record the result in Evidence.
            </p>
          ) : (
            <p>
              {canOptIn
                ? 'Enable Muse Computer Use for this session. Lascoria will reconnect the session before setup.'
                : restartRequired
                  ? 'Reconnect this session so Muse can use the macOS permissions you granted.'
                  : starting
                    ? 'Complete the setup in macOS, then refresh the status.'
                    : 'Set up Muse Computer Use while your Mac is unlocked. Muse may ask for permission to see and control the browser.'}
            </p>
          )}
          {!localSessionRefused && setup?.refused && setup.message && (
            <p role="status">{setup.message.slice(0, 500)}</p>
          )}
          <div className="row">
            <button
              className="primary"
              type="button"
              disabled={working || disabled || starting || setupUnconfirmed}
              onClick={() =>
                void act(async () => {
                  if (canOptIn) {
                    await reconnect(true);
                    return;
                  }
                  if (restartRequired) {
                    await reconnect();
                    return;
                  }
                  const reply = await mutate('browserSetupStart', { sessionId: session.id });
                  if (reply?.result?.setup) setSetup(reply.result);
                  else if (!reply || reply.status === 'outcomeUnknown') {
                    setSetup({ setup: 'unconfirmed' });
                    throw Error(
                      'Muse did not confirm setup. Refresh the status before trying again.',
                    );
                  } else throw Error(reply.error?.message ?? 'Muse did not return a setup status.');
                })
              }
            >
              {canOptIn
                ? 'Enable Computer Use'
                : restartRequired
                  ? 'Reconnect session'
                  : 'Set up Computer Use'}
            </button>
            {!canOptIn && (
              <button
                type="button"
                disabled={working || disabled}
                onClick={() =>
                  void act(async () => {
                    setSetup(await read(session.id));
                  })
                }
              >
                Refresh status
              </button>
            )}
            <button type="button" disabled={working || disabled} onClick={() => setManual(true)}>
              Open preview myself
            </button>
          </div>
        </>
      ) : (
        <>
          {unavailable ? (
            <p>
              Computer Use is unavailable in this session. You can open the preview yourself and
              record the result against a saved revision.
            </p>
          ) : manualPreview ? (
            <p>Open the preview yourself and record the result against a saved revision.</p>
          ) : (
            <p>
              Use a local preview and test data. Muse may open a browser window using your signed-in
              profile. Review its requests in Attention.
            </p>
          )}
          {folders && (
            <label>
              Project folder
              <select value={folder ?? ''} onChange={(event) => setFolder(event.target.value)}>
                {folders.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Local preview address
            <input
              type="url"
              required
              value={url}
              maxLength={1024}
              onChange={(event) => setUrl(event.target.value)}
            />
          </label>
          {!manualPreview && (
            <label>
              Expected behaviour
              <textarea
                required
                value={criteria}
                maxLength={2000}
                onChange={(event) => setCriteria(event.target.value)}
              />
            </label>
          )}
          {journeys && !manualPreview && (
            <details className="browser-journey">
              <summary>
                Browser steps <span className="muted">optional</span>
              </summary>
              {savedJourneys.length > 0 && (
                <label>
                  Use steps from an earlier check
                  <select
                    value=""
                    onChange={(event) => {
                      const saved = savedJourneys.find(
                        ({ turnId }) => turnId === event.target.value,
                      );
                      if (!saved) return;
                      setUrl(saved.url);
                      setCriteria(saved.criteria ?? '');
                      setSteps(saved.steps?.join('\n') ?? '');
                    }}
                  >
                    <option value="">Choose a check</option>
                    {[...savedJourneys].reverse().map((saved) => (
                      <option key={saved.turnId} value={saved.turnId}>
                        {saved.criteria?.slice(0, 80) || 'Browser check'} ·{' '}
                        {saved.turnId.slice(0, 8)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Steps, one per line
                <textarea
                  value={steps}
                  maxLength={3840}
                  placeholder={'Open the checkout page\nChoose a delivery option'}
                  onChange={(event) => setSteps(event.target.value)}
                />
              </label>
              <p className="muted">Use up to 12 steps. Muse follows them on each run.</p>
            </details>
          )}
          <button
            className="primary"
            disabled={working || disabled || (!manualPreview && !criteria.trim())}
          >
            {working
              ? 'Preparing preview…'
              : manualPreview
                ? 'Capture revision and open preview'
                : 'Capture revision and verify'}
          </button>
          {manual && (!unavailable || canOptIn) && (
            <button type="button" disabled={working || disabled} onClick={() => setManual(false)}>
              Verify with Muse instead
            </button>
          )}
        </>
      )}
      {enabled && (
        <div>
          <button
            className="quiet-button"
            type="button"
            disabled={working || disabled}
            onClick={() => void act(() => reconnect(false))}
          >
            Turn off Computer Use for this session
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

type ScreenshotScope = { sessionId: string; turnId: string; artifactId: string };
type SavedScreenshot = { id: string; createdAtMillis: number };

async function readScreenshot(scope: ScreenshotScope, screenshotId: string) {
  const image = await request('browser/screenshotRead', { ...scope, screenshotId });
  if (!['image/png', 'image/jpeg'].includes(image.mediaType)) throw Error('Unsupported screenshot');
  return `data:${image.mediaType};base64,${image.base64}`;
}

type TabPairing = { id: string };
type TabObservation = {
  paired: boolean;
  frame: string | null;
  focusResult: 'pending' | 'focused' | 'failed' | null;
  recording: Recording | null;
};

export function BrowserTaskCard({
  check,
  session,
  status,
  ownsBrowser,
  canShowScreenshot,
  linkedControls,
  onEditCheck,
  recordingMode = false,
  previewEnabled,
  openBrowserSettings,
}: {
  check: BrowserCheck;
  session: SessionRow;
  status: Task['status'];
  ownsBrowser: boolean;
  canShowScreenshot: boolean;
  linkedControls?: (linkId: string, observation: TabObservation) => ReactNode;
  onEditCheck?: () => void;
  recordingMode?: boolean;
  previewEnabled: boolean;
  openBrowserSettings: () => void;
}) {
  const card = useRef<HTMLElement>(null);
  const [pairing, setPairing] = useState<TabPairing>();
  const [starting, setStarting] = useState(Boolean(linkedControls && previewEnabled));
  const [tab, setTab] = useState<TabObservation>();
  const [thumbnail, setThumbnail] = useState<{ src: string; createdAtMillis: number }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const active = session.state.current && session.state.activeTurnId === check.turnId;
  const approvals = active
    ? (session.state.approvals ?? []).filter((entry) => entry.requested?.turnId === check.turnId)
    : [];
  // These are the current approval's observations. Discard them when it resolves or the turn changes.
  const facts = approvals.findLast((entry) => entry.requested?.cuaCardFacts?.page)?.requested
    .cuaCardFacts;
  const needsInput =
    active &&
    (approvals.length > 0 ||
      (session.state.userInputs ?? []).some((input) => input.turnId === check.turnId));
  const label = check.observation
    ? linkedOutcome(check.observation.outcome)
    : linkedControls
      ? tab?.paired
        ? 'Preview live'
        : pairing
          ? 'Opening window'
          : 'Ready to open'
      : needsInput
        ? 'Needs input'
        : active
          ? ownsBrowser
            ? 'Browser in use'
            : 'Checking'
          : status === 'completed'
            ? 'Finished'
            : status === 'failed' || status === 'rejected'
              ? 'Failed'
              : status === 'cancelled'
                ? 'Stopped'
                : 'Status unavailable';
  const host = (() => {
    try {
      return new URL(check.url).host;
    } catch {
      return check.url;
    }
  })();
  const reportedHost =
    typeof facts?.page?.hostAscii === 'string' && facts.page.hostAscii.trim().slice(0, 253);
  const frame = thumbnail?.src ?? (tab?.frame ? `data:image/jpeg;base64,${tab.frame}` : null);
  const title = typeof facts?.windowTitle === 'string' && facts.windowTitle.trim().slice(0, 160);

  useEffect(() => {
    if (!pairing) return;
    const id = pairing.id;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    function stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      void invoke('browser_tab_end', { id }).catch(() => {});
    }
    function disconnect() {
      stop();
      setPairing(undefined);
      setTab(undefined);
    }
    async function observe() {
      if (stopped) return;
      try {
        const result = await invoke<TabObservation>('browser_tab_observe', { id });
        if (stopped) return;
        setTab(result);
        timer = setTimeout(() => void observe(), 700);
      } catch (error) {
        if (!stopped) {
          disconnect();
          setMessage(String(error));
        }
      }
    }
    function onVisibility() {
      if (document.visibilityState === 'hidden') disconnect();
    }
    const visibility = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) disconnect();
    });
    // Scrolling or resizing a recording inspector must preserve its reviewed
    // steps. Closing the inspector or hiding the window still ends the link.
    if (!recordingMode && card.current) visibility.observe(card.current);
    document.addEventListener('visibilitychange', onVisibility);
    void observe();
    return () => {
      stop();
      visibility.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [pairing?.id, recordingMode]);

  const beginPairing = useCallback(async () => {
    setMessage('');
    setStarting(true);
    try {
      const next = await invoke<TabPairing>('browser_tab_begin', { url: check.url });
      if (card.current && document.visibilityState !== 'hidden') setPairing(next);
      else await invoke('browser_tab_end', { id: next.id });
    } catch (error) {
      setMessage(String(error));
    } finally {
      setStarting(false);
    }
  }, [check.url]);

  const openOnMount = useRef(Boolean(linkedControls && previewEnabled));
  useEffect(() => {
    if (!openOnMount.current) return;
    openOnMount.current = false;
    // The shorter card can replace a scrolled form outside the inspector viewport.
    // Reveal it once before pairing. Later visibility changes still end sharing.
    card.current?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    void beginPairing();
  }, [beginPairing]);

  useEffect(() => {
    if (!previewEnabled) {
      setPairing(undefined);
      setTab(undefined);
    }
  }, [previewEnabled]);

  async function showScreenshot() {
    setBusy(true);
    setMessage('');
    try {
      const scope = { sessionId: session.id, turnId: check.turnId, artifactId: check.artifactId };
      const { images } = await request<{ images: SavedScreenshot[] }>(
        'browser/screenshotList',
        scope,
      );
      const latest = images.at(-1);
      setThumbnail(
        latest
          ? {
              src: await readScreenshot(scope, latest.id),
              createdAtMillis: latest.createdAtMillis,
            }
          : undefined,
      );
      if (!latest) setMessage('No screenshot saved for this check.');
    } catch (error) {
      setThumbnail(undefined);
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section ref={card} className="browser-task-card" aria-label="Browser">
      <div className="browser-card-heading">
        <strong>{linkedControls ? 'Shared preview' : 'Browser'}</strong>
        <span
          className={needsInput ? 'browser-card-status needs-input' : 'browser-card-status'}
          role="status"
        >
          {label}
        </span>
      </div>
      {pairing && tab?.paired && linkedControls?.(pairing.id, tab)}
      <button
        className={frame ? 'browser-card-target with-preview' : 'browser-card-target'}
        type="button"
        title={check.url}
        onClick={() => {
          setMessage('');
          const action =
            tab?.paired && pairing
              ? invoke('browser_tab_focus', { id: pairing.id })
              : invoke('open_browser_preview', { url: check.url });
          void action.catch((error) => setMessage(String(error)));
        }}
      >
        <span className="browser-card-target-bar">
          <span className="browser-card-page">
            {title && <strong>{title}</strong>}
            <span>{reportedHost || host}</span>
          </span>
          <span className="browser-card-action">
            {tab?.paired ? 'Focus preview window' : 'Open in browser'}{' '}
            <span aria-hidden="true">↗</span>
            {reportedHost && reportedHost !== host && <small>{host}</small>}
          </span>
        </span>
        {frame && (
          <span className="browser-card-preview">
            <img src={frame} alt={thumbnail ? 'Saved browser screenshot' : 'Live tab preview'} />
          </span>
        )}
      </button>
      {tab?.focusResult === 'failed' && <p role="status">Could not focus the linked tab.</p>}
      {pairing && !tab?.paired && <p role="status">Opening the preview window…</p>}
      {tab?.paired && !tab.frame && (
        <small className="browser-card-caption">Waiting for the preview</small>
      )}
      {thumbnail && (
        <small className="browser-card-caption">
          Saved screenshot · {new Date(thumbnail.createdAtMillis).toLocaleString()}
        </small>
      )}
      <div className="row browser-card-controls">
        {pairing ? (
          <button
            className="quiet-button"
            type="button"
            onClick={() => {
              setPairing(undefined);
              setTab(undefined);
              setMessage('');
            }}
          >
            {tab?.paired ? 'Close preview' : 'Cancel'}
          </button>
        ) : (
          <button
            className="quiet-button"
            type="button"
            disabled={starting}
            onClick={previewEnabled ? () => void beginPairing() : openBrowserSettings}
          >
            {starting
              ? 'Opening preview…'
              : previewEnabled
                ? 'Open preview window'
                : 'Browser settings…'}
          </button>
        )}
        {canShowScreenshot && (
          <>
            <button
              type="button"
              className="quiet-button"
              disabled={busy}
              onClick={() => void showScreenshot()}
            >
              {busy
                ? 'Loading screenshot…'
                : thumbnail
                  ? 'Refresh screenshot'
                  : 'Show saved screenshot'}
            </button>
            {thumbnail && (
              <button
                type="button"
                className="quiet-button"
                disabled={busy}
                onClick={() => {
                  setThumbnail(undefined);
                  setMessage('');
                }}
              >
                Hide screenshot
              </button>
            )}
          </>
        )}
        {onEditCheck && (
          <button className="text-button" type="button" onClick={onEditCheck}>
            Edit check
          </button>
        )}
      </div>
      {check.observation && (
        <p className="muted">
          Button {check.observation.button} · Expected {check.observation.expected}
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}

type LinkedOutcome = 'matched' | 'notMatched' | 'unavailable' | 'denied';
type LinkedPoll = {
  requestId?: string;
  button?: string;
  expected?: string;
  outcome?: LinkedOutcome;
};
export type LinkedCheck = { id: string; button: string; expected: string };

function linkedOutcome(outcome: LinkedOutcome) {
  switch (outcome) {
    case 'matched':
      return 'Expected text appeared';
    case 'notMatched':
      return 'Expected text did not appear';
    case 'denied':
      return 'Click declined';
    case 'unavailable':
      return 'Result could not be verified';
  }
}

function LinkedCheckControls({
  id,
  disabled,
  start,
}: {
  id: string;
  disabled: boolean;
  start: () => Promise<void>;
}) {
  const [started, setStarted] = useState(false);
  const [working, setWorking] = useState(false);
  const [poll, setPoll] = useState<LinkedPoll>();
  const [error, setError] = useState('');
  const [answered, setAnswered] = useState<string>();
  useEffect(() => {
    return () => {
      void request('browser/linkedEnd', { linkId: id }).catch(() => {});
    };
  }, [id]);
  useEffect(() => {
    if (!started) return;
    let mounted = true;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const next = await request<LinkedPoll>('browser/linkedPoll', { linkId: id });
        if (!mounted) return;
        setPoll(next);
        if (!next.outcome) timer = setTimeout(() => void check(), 800);
      } catch {
        if (mounted) setError('The linked check ended. Reopen the preview for a new check.');
      }
    }
    void check();
    return () => {
      mounted = false;
      clearTimeout(timer);
    };
  }, [id, started]);
  async function approve(requestId: string, approval: boolean) {
    setAnswered(requestId);
    try {
      await invoke('browser_tab_check', { id, requestId, approve: approval });
    } catch (error) {
      setError(String(error));
    }
  }
  return (
    <div className="linked-check-controls">
      {!started && (
        <button
          className="primary"
          type="button"
          disabled={working || disabled}
          onClick={() => {
            setWorking(true);
            setError('');
            void start()
              .then(
                () => setStarted(true),
                (error: unknown) => setError(String(error)),
              )
              .finally(() => setWorking(false));
          }}
        >
          {working ? 'Capturing revision…' : 'Run check with Muse'}
        </button>
      )}
      {started && !poll?.requestId && !poll?.outcome && !error && (
        <p role="status">Waiting for Muse to request the click.</p>
      )}
      {poll?.requestId && answered !== poll.requestId && (
        <div className="linked-check-approval">
          <p role="status">
            Muse wants to click <strong>{poll.button}</strong> and check for{' '}
            <strong>{poll.expected}</strong>.
          </p>
          <div className="row">
            <button
              className="primary"
              type="button"
              onClick={() => void approve(poll.requestId!, true)}
            >
              Approve click
            </button>
            <button type="button" onClick={() => void approve(poll.requestId!, false)}>
              Decline
            </button>
          </div>
        </div>
      )}
      {poll?.requestId && answered === poll.requestId && !poll.outcome && !error && (
        <p role="status">Waiting for the browser result…</p>
      )}
      {poll?.outcome && <p role="status">{linkedOutcome(poll.outcome)}</p>}
      {error && <p role="status">{error}</p>}
    </div>
  );
}

export function LinkedPreviewCheck({
  session,
  sourceTurnId,
  disabled,
  launch,
  prepareFix,
  previewEnabled,
  openBrowserSettings,
}: {
  session: SessionRow;
  sourceTurnId: string;
  disabled: boolean;
  launch: (url: string, linked: LinkedCheck) => Promise<void>;
  prepareFix?: (draft: BrowserReproduction) => void;
  previewEnabled: boolean;
  openBrowserSettings: () => void;
}) {
  const [url, setUrl] = useState('');
  const [button, setButton] = useState('');
  const [expected, setExpected] = useState('');
  const [ready, setReady] = useState<string>();
  const [record, setRecord] = useState(!session.state.relayToolsAvailable);
  const [expanded, setExpanded] = useState(false);
  const [saved, setSaved] = useState<BrowserReproduction[]>([]);
  const [loadError, setLoadError] = useState('');
  useEffect(() => {
    if (!expanded || !prepareFix || ready) return;
    let current = true;
    setLoadError('');
    void request<{ checks: BrowserReproduction[] }>('browser/reproductionList', {
      sessionId: session.id,
      sourceTurnId,
    }).then(
      ({ checks }) => {
        if (current) setSaved(checks);
      },
      (failure) => {
        if (current) setLoadError(String(failure));
      },
    );
    return () => {
      current = false;
    };
  }, [expanded, ready, session.id, sourceTurnId, Boolean(prepareFix)]);
  const [error, setError] = useState('');
  return (
    <details
      className="layout-controls linked-preview"
      onToggle={(event) => {
        setExpanded(event.currentTarget.open);
        if (!event.currentTarget.open) setReady(undefined);
      }}
    >
      <summary>Check a shared preview</summary>
      <div className="linked-preview-body">
        {!ready && saved.length > 0 && (
          <details className="saved-browser-drafts">
            <summary>Saved browser checks ({saved.length})</summary>
            <ul>
              {saved.map((check) => (
                <li key={check.id}>
                  <span>{check.problem}</span>
                  <button
                    className="quiet-button"
                    type="button"
                    disabled={disabled}
                    onClick={() => prepareFix?.(check)}
                  >
                    Prepare Muse session
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        {loadError && <p role="alert">{loadError}</p>}
        {!previewEnabled ? (
          <div className="linked-preview-settings">
            <p>Enable browser previews to run this check in a separate browser window.</p>
            <button type="button" onClick={openBrowserSettings}>
              Browser settings…
            </button>
          </div>
        ) : ready ? (
          <BrowserTaskCard
            check={{ turnId: '', sourceTurnId, url: ready, artifactId: '' }}
            session={session}
            status="draft"
            ownsBrowser={false}
            canShowScreenshot={false}
            onEditCheck={() => setReady(undefined)}
            recordingMode={record}
            previewEnabled={previewEnabled}
            openBrowserSettings={openBrowserSettings}
            linkedControls={(id, observation) =>
              record ? (
                <PreviewRecording
                  key={id}
                  id={id}
                  recording={observation.recording}
                  disabled={disabled}
                  sessionId={session.id}
                  sourceTurnId={sourceTurnId}
                  prepareFix={prepareFix}
                />
              ) : (
                <LinkedCheckControls
                  key={id}
                  id={id}
                  disabled={disabled}
                  start={() =>
                    launch(ready, { id, button: button.trim(), expected: expected.trim() })
                  }
                />
              )
            }
          />
        ) : (
          <form
            className="linked-preview-form"
            onSubmit={(event) => {
              event.preventDefault();
              setError('');
              try {
                const target = new URL(url);
                if (
                  !['http:', 'https:'].includes(target.protocol) ||
                  !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
                  target.username ||
                  target.password ||
                  target.search ||
                  target.port === '0'
                ) {
                  throw Error('Use a local address without credentials or a query string.');
                }
                setReady(target.href);
              } catch (error) {
                setError(error instanceof Error ? error.message : String(error));
              }
            }}
          >
            <p>
              {record
                ? 'Show the interaction in a separate preview window, then review the recorded steps.'
                : 'Open a local preview. You approve the click here when Muse asks.'}
            </p>
            {!record && !session.state.relayToolsAvailable && (
              <p>Enable Muse tools in Connect sessions before starting a shared click check.</p>
            )}
            <div className="linked-preview-fields">
              <label className="linked-preview-address">
                Local preview address
                <input
                  type="url"
                  required
                  maxLength={1024}
                  placeholder="http://localhost:3000"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                />
              </label>
              {!record && (
                <>
                  <label>
                    Button text
                    <input
                      required
                      maxLength={160}
                      value={button}
                      onChange={(event) => setButton(event.target.value)}
                    />
                  </label>
                  <label>
                    Expected text
                    <input
                      required
                      maxLength={160}
                      value={expected}
                      onFocus={(event) => {
                        const action =
                          event.currentTarget.form?.querySelector('button[type="submit"]');
                        requestAnimationFrame(() => action?.scrollIntoView({ block: 'nearest' }));
                      }}
                      onChange={(event) => setExpected(event.target.value)}
                    />
                  </label>
                </>
              )}
            </div>
            {error && <p role="alert">{error}</p>}
            <div className="row preview-recording-actions">
              <button
                className="primary"
                type="submit"
                disabled={
                  disabled ||
                  (!record &&
                    (!session.state.relayToolsAvailable || !button.trim() || !expected.trim()))
                }
              >
                Open preview
              </button>
              <button
                className="quiet-button"
                type="button"
                onClick={() => {
                  setError('');
                  setRecord(!record);
                }}
              >
                {record ? 'Enter button and result' : 'Record clicks instead'}
              </button>
            </div>
          </form>
        )}
      </div>
    </details>
  );
}

export function BrowserScreenshots({
  sessionId,
  turnId,
  artifactId,
  onChange,
}: ScreenshotScope & { onChange: () => void }) {
  const scope = { sessionId, turnId, artifactId };
  const [images, setImages] = useState<{ id: string; createdAtMillis: number }[]>();
  const [shown, setShown] = useState<{ id: string; src: string }>();
  const [removing, setRemoving] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const reload = async () => setImages((await request('browser/screenshotList', scope)).images);
  useEffect(() => {
    let current = true;
    void request('browser/screenshotList', { sessionId, turnId, artifactId }).then(
      (reply) => {
        if (current) setImages(reply.images);
      },
      (failure) => {
        if (current) setError(String(failure));
      },
    );
    return () => {
      current = false;
    };
  }, [sessionId, turnId, artifactId]);
  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="browser-screenshots">
      <summary>Screenshots{images?.length ? ` (${images.length})` : ''}</summary>
      <p className="muted">
        Choose a PNG or JPEG to keep with this check. Screenshots stay in Lascoria and its backups.
      </p>
      <button
        type="button"
        disabled={busy || (images?.length ?? 0) >= 3}
        onClick={() =>
          void act(async () => {
            const saved = await invoke('save_browser_screenshot', {
              ...scope,
              id: crypto.randomUUID(),
            });
            if (saved) {
              onChange();
              await reload();
            }
          })
        }
      >
        Add screenshot
      </button>
      {images?.map(({ id, createdAtMillis }, index) => (
        <div className="browser-screenshot" key={id}>
          <span>
            Screenshot {index + 1} · {new Date(createdAtMillis).toLocaleString()}
          </span>
          <div className="row">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  if (shown?.id === id) return setShown(undefined);
                  setShown({ id, src: await readScreenshot(scope, id) });
                })
              }
              aria-label={`${shown?.id === id ? 'Hide' : 'View'} screenshot ${index + 1}`}
            >
              {shown?.id === id ? 'Hide' : 'View'}
            </button>
            {removing === id ? (
              <>
                <button
                  className="danger"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await request('browser/screenshotRemove', { ...scope, screenshotId: id });
                      if (shown?.id === id) setShown(undefined);
                      setRemoving(undefined);
                      onChange();
                      await reload();
                    })
                  }
                >
                  Remove screenshot {index + 1}
                </button>
                <button type="button" disabled={busy} onClick={() => setRemoving(undefined)}>
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                aria-label={`Remove screenshot ${index + 1}…`}
                disabled={busy}
                onClick={() => setRemoving(id)}
              >
                Remove…
              </button>
            )}
          </div>
          {shown?.id === id && (
            <img alt={`Screenshot ${index + 1} from this browser check`} src={shown.src} />
          )}
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}

export function ComputerUseFacts({ approval }: { approval: Json }) {
  const facts = approval.cuaCardFacts;
  const holder = approval.subject?.holder;
  const clip = (value: unknown) => (typeof value === 'string' ? value.slice(0, 500) : '');
  return (
    <>
      {holder && (
        <p>
          Browser or desktop in use by <strong>{clip(holder.sessionLabel)}</strong>. Approving a
          takeover may interrupt that session.
        </p>
      )}
      {facts?.browser?.firstUse && (
        <p>Muse will use {clip(facts.browser.name)} with your existing sign-in.</p>
      )}
      {facts?.browser?.windowConsent && (
        <p>Muse will open its own {clip(facts.browser.name)} window and bring it to the front.</p>
      )}
      {facts?.page && (
        <p>
          Page <strong>{clip(facts.page.hostAscii || facts.page.host)}</strong>
          {facts.page.hostAscii && facts.page.host !== facts.page.hostAscii && (
            <> ({clip(facts.page.host)})</>
          )}
        </p>
      )}
      {facts?.windowTitle && <p>Window “{clip(facts.windowTitle)}”</p>}
      {facts?.steps?.length > 0 && (
        <ol>
          {facts.steps.map((step: Json, index: number) => (
            <li key={index}>
              {clip(step.action)} {clip(step.roleWord)}{' '}
              {step.label
                ? `“${clip(step.label)}”`
                : clip(step.chord) || (step.point ? `at ${step.point.x}, ${step.point.y}` : '')}
              . {clip(step.effect)}
            </li>
          ))}
        </ol>
      )}
      {facts?.data?.length > 0 && (
        <>
          <p>Muse reports data will be sent.</p>
          <ul>
            {facts.data.map((data: Json, index: number) => (
              <li key={index}>
                {data.kind === 'secret' ? `Sensitive data ${clip(data.secretKind)}` : 'Other data'}
                {data.mask && (
                  <>
                    {' '}
                    ({clip(data.mask.prefix)}…{clip(data.mask.last4)}
                    {Number.isInteger(data.mask.chars) ? `, ${data.mask.chars} characters` : ''})
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
