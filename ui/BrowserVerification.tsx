import { useEffect, useState } from 'react';
import type { BrowserCheck, Json, SessionRow } from './types';

export function BrowserVerification({
  session,
  disabled,
  read,
  mutate,
  launch,
  previous,
}: {
  session: SessionRow;
  previous?: BrowserCheck;
  disabled: boolean;
  read: (sessionId: string) => Promise<Json>;
  mutate: (operation: string, params: Json) => Promise<Json>;
  launch: (url: string, criteria: string, folderId?: string, manual?: boolean) => Promise<unknown>;
}) {
  const [setup, setSetup] = useState<string>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [url, setUrl] = useState(previous?.url ?? 'http://localhost:');
  const [criteria, setCriteria] = useState(previous?.criteria ?? '');
  const folders = session.projectContext?.folders;
  const [folder, setFolder] = useState(
    folders?.find((entry) => entry.id === previous?.folderId)?.id ?? folders?.[0]?.id,
  );
  const unavailable = session.state.browserSetupSupported !== true || setup === 'unavailable';
  const ready = setup === 'readyForTarget';

  useEffect(() => {
    let active = true;
    if (session.state.browserSetupSupported === true)
      void read(session.id)
        .then((result) => {
          if (active) setSetup(result.setup);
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

  return (
    <form
      className="browser-verification-form"
      onSubmit={(event) => {
        event.preventDefault();
        if ((ready || unavailable) && !working && !disabled)
          void act(() => launch(url.trim(), criteria.trim(), folder, unavailable));
      }}
    >
      {!ready && !unavailable ? (
        <>
          <p>
            {setup === 'restartRequired'
              ? 'Muse needs a restart to apply its macOS permissions. Reconnect this session, then check again.'
              : 'Muse may ask for macOS permissions to see and control the browser.'}
          </p>
          <div className="row">
            <button
              type="button"
              disabled={working || disabled}
              onClick={() =>
                void act(async () => {
                  const reply = await mutate('browserSetupStart', { sessionId: session.id });
                  if (reply?.result?.setup) setSetup(reply.result.setup);
                  else if (reply?.error?.message) throw Error(reply.error.message);
                })
              }
            >
              Set up Computer Use
            </button>
            <button
              type="button"
              disabled={working || disabled}
              onClick={() =>
                void act(async () => {
                  setSetup((await read(session.id)).setup);
                })
              }
            >
              Check setup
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
          {!unavailable && (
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
          <button
            className="primary"
            disabled={working || disabled || (!unavailable && !criteria.trim())}
          >
            {working
              ? 'Preparing preview…'
              : unavailable
                ? 'Capture revision and open preview'
                : 'Capture revision and verify'}
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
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
