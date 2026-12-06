import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import { request } from './api';
import type { BrowserCheck, Json, SessionRow } from './types';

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
          <p>
            {canOptIn
              ? 'Enable Muse Computer Use for this session. Lascoria will reconnect the session before setup.'
              : restartRequired
                ? 'Reconnect this session so Muse can use the macOS permissions you granted.'
                : starting
                  ? 'Complete the setup in macOS, then refresh the status.'
                  : 'Set up Muse Computer Use while your Mac is unlocked. Muse may ask for permission to see and control the browser.'}
          </p>
          {setup?.refused && setup.message && <p role="status">{setup.message.slice(0, 500)}</p>}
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
              This Muse host does not offer Computer Use for this session. You can open the preview
              yourself and record the result against a saved revision.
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

export function BrowserScreenshots({
  sessionId,
  turnId,
  artifactId,
}: {
  sessionId: string;
  turnId: string;
  artifactId: string;
}) {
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
            await invoke('save_browser_screenshot', { ...scope, id: crypto.randomUUID() });
            await reload();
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
                  const image = await request('browser/screenshotRead', {
                    ...scope,
                    screenshotId: id,
                  });
                  if (!['image/png', 'image/jpeg'].includes(image.mediaType))
                    throw Error('Unsupported screenshot');
                  setShown({ id, src: `data:${image.mediaType};base64,${image.base64}` });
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
