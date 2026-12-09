import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

type WindowStatus = {
  supported: boolean;
  windowList?: boolean;
  interactionSupported?: boolean;
  enabled: boolean;
  sessionId: string | null;
  name: string | null;
  preview: string | null;
  interacts: boolean;
  accessibilityAllowed: boolean;
};

type WindowTarget = { id: string; title: string };

export function useComputerUse(
  featureAvailable: boolean,
  includePreview: boolean,
  settingsOpen: boolean,
) {
  const [status, setStatus] = useState<WindowStatus>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(0);

  async function read(preview: boolean) {
    const version = ++request.current;
    try {
      const value = await invoke<WindowStatus>('computer_use_status', { includePreview: preview });
      if (version === request.current) setStatus(value);
    } catch {
      if (version === request.current) setStatus(undefined);
    }
  }

  useEffect(() => {
    if (!featureAvailable) return;
    void read(includePreview);
    const refresh = () => void read(includePreview);
    window.addEventListener('focus', refresh);
    const timer = status?.sessionId || settingsOpen ? window.setInterval(refresh, 1500) : undefined;
    return () => {
      window.removeEventListener('focus', refresh);
      if (timer !== undefined) clearInterval(timer);
    };
  }, [featureAvailable, includePreview, status?.sessionId, settingsOpen]);

  async function run(command: string, args?: Record<string, unknown>) {
    setWorking(true);
    setError('');
    try {
      await invoke(command, args);
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      await read(includePreview);
      setWorking(false);
    }
  }

  return {
    status,
    working,
    error,
    enable: (enabled: boolean) => run('computer_use_set_enabled', { enabled }),
    requestAccessibility: () => run('computer_use_request_accessibility'),
    share: (sessionId: string, generation: number, interacts: boolean, target?: string) =>
      run('computer_use_share', { sessionId, generation, interacts, ...(target && { target }) }),
    focus: () => run('computer_use_focus'),
    stop: () => run('computer_use_stop'),
  };
}

export function ComputerUseSettings({ computer }: { computer: ReturnType<typeof useComputerUse> }) {
  return (
    <section className="settings-group" aria-label="Computer Use settings">
      <label className="toggle-switch">
        <input
          type="checkbox"
          role="switch"
          checked={computer.status?.enabled ?? false}
          disabled={!computer.status?.supported || computer.working}
          onChange={(event) => void computer.enable(event.currentTarget.checked)}
          aria-describedby="computer-use-help"
        />
        <span>Allow Computer Use</span>
      </label>
      <p className="setting-help" id="computer-use-help">
        {computer.status?.supported
          ? `${
              computer.status.interactionSupported === false
                ? 'Let Muse observe one desktop window you choose to share.'
                : 'Let Muse observe or interact with one desktop window you choose to share.'
            } When Muse requests a screenshot, it is sent to your selected model provider. Turning this off stops any current share.`
          : 'Window sharing is unavailable on this desktop.'}
      </p>
      {computer.error && <p role="alert">{computer.error}</p>}
    </section>
  );
}

export function ComputerWindowCard({
  computer,
  sessionId,
  generation,
  ready,
  observeOnly,
  toolsReady,
  workspace,
  project,
  projectChangePending,
  trustWorkspace,
  canTrust,
}: {
  computer: ReturnType<typeof useComputerUse>;
  sessionId: string;
  generation: number;
  ready: boolean;
  observeOnly: boolean;
  toolsReady: boolean;
  workspace: string;
  project: boolean;
  projectChangePending: boolean;
  trustWorkspace?: () => Promise<unknown>;
  canTrust: boolean;
}) {
  const [choosing, setChoosing] = useState(false);
  const [trusting, setTrusting] = useState(false);
  const [trustError, setTrustError] = useState('');
  const [windows, setWindows] = useState<WindowTarget[]>();
  const [windowId, setWindowId] = useState('');
  const [loadingWindows, setLoadingWindows] = useState(false);
  const [windowListError, setWindowListError] = useState('');
  const [listRevision, setListRevision] = useState(0);
  const status = computer.status;
  const listOpen =
    choosing &&
    toolsReady &&
    !!status?.windowList &&
    status.enabled &&
    status.supported &&
    !status.sessionId;
  useEffect(() => {
    if (!listOpen) return;
    let closed = false;
    let firstTarget: string | undefined;
    const discard = () => {
      if (firstTarget)
        void invoke('computer_use_discard_targets', { id: firstTarget }).catch(() => {});
    };
    setWindowId('');
    setWindows(undefined);
    setWindowListError('');
    setLoadingWindows(true);
    void invoke<WindowTarget[]>('computer_use_targets').then(
      (choices) => {
        firstTarget = choices[0]?.id;
        if (closed) discard();
        else {
          setWindows(choices);
          setLoadingWindows(false);
        }
      },
      (error) => {
        if (!closed) {
          setWindowListError(String(error));
          setLoadingWindows(false);
        }
      },
    );
    return () => {
      closed = true;
      discard();
    };
  }, [listOpen, listRevision]);

  if (!status?.enabled || !status.supported) return null;
  const { working, error } = computer;
  if (status.sessionId && status.sessionId !== sessionId) return null;

  async function share(interacts: boolean) {
    const target = status?.windowList ? windowId : undefined;
    if (await computer.share(sessionId, generation, interacts, target)) setChoosing(false);
  }

  const canInteract = !observeOnly && status.interactionSupported !== false;
  const disclose = !toolsReady || status.windowList;
  const cannotShare = working || !ready || (status.windowList && (!windowId || loadingWindows));
  const interactionButton = canInteract && (
    <button
      disabled={cannotShare}
      onClick={() =>
        void (status.accessibilityAllowed ? share(true) : computer.requestAccessibility())
      }
    >
      {status.accessibilityAllowed
        ? status.windowList
          ? 'Share for interaction'
          : 'Share for interaction…'
        : 'Allow interaction…'}
    </button>
  );
  return (
    <section className="computer-window-card" aria-label="Computer Use">
      <div className="computer-window-heading">
        <div className="computer-window-title">
          <strong>{status.name ?? 'Desktop window'}</strong>
          <span className="muted">
            {status.name
              ? status.interacts
                ? 'Observe and interact'
                : 'Observe only'
              : 'Computer Use'}
          </span>
        </div>
        {status.name ? (
          <div className="computer-window-actions">
            {status.interacts && (
              <button disabled={working} onClick={() => void computer.focus()}>
                Focus window
              </button>
            )}
            <button onClick={() => void computer.stop()} disabled={working}>
              Stop sharing
            </button>
          </div>
        ) : (
          <div className="computer-window-actions">
            <button
              onClick={() => (disclose ? setChoosing(!choosing) : void share(false))}
              disabled={!ready || working}
              aria-expanded={disclose ? choosing : undefined}
              aria-controls={disclose ? 'window-share-options' : undefined}
            >
              {working
                ? 'Choosing window…'
                : !toolsReady
                  ? choosing
                    ? 'Close setup'
                    : 'Set up…'
                  : choosing && disclose
                    ? 'Close picker'
                    : 'Share a window'}
            </button>
            {!disclose && interactionButton}
          </div>
        )}
      </div>
      {!status.name && choosing && !toolsReady && (
        <div id="window-share-options" className="computer-window-options">
          {trustWorkspace ? (
            <>
              <p className="setting-help">
                Trust {project ? 'this Project session’s primary workspace' : 'this workspace'}{' '}
                <strong>{workspace}</strong> to load Muse tools. This can also run hooks, skills and
                tool servers from the workspace or its enclosing repository.
                {project && ' Extra Project folders keep their existing trust settings.'}
              </p>
              {!canTrust && (
                <p className="setting-help">
                  {projectChangePending
                    ? 'Apply or discard the pending Project folder changes first.'
                    : 'Finish a task before restarting this session.'}
                </p>
              )}
              <div className="computer-window-actions">
                <button
                  disabled={!canTrust || trusting}
                  onClick={async () => {
                    setTrusting(true);
                    setTrustError('');
                    try {
                      await trustWorkspace();
                    } catch (error) {
                      setTrustError(String(error));
                    } finally {
                      setTrusting(false);
                    }
                  }}
                >
                  {trusting ? 'Restarting Muse…' : 'Trust workspace and restart Muse'}
                </button>
              </div>
              {trustError && <p role="alert">{trustError}</p>}
            </>
          ) : (
            <p className="setting-help">
              This session’s Muse host has not made workspace tools available.
            </p>
          )}
        </div>
      )}
      {!status.name && listOpen && (
        <div id="window-share-options" className="computer-window-options">
          <div className="computer-window-picker">
            <div className="computer-window-picker-label">
              <label htmlFor="computer-window-target">Window to share</label>
              <button
                onClick={() => setListRevision((revision) => revision + 1)}
                disabled={working || loadingWindows}
              >
                Refresh list
              </button>
            </div>
            <select
              id="computer-window-target"
              value={windowId}
              onChange={(event) => setWindowId(event.currentTarget.value)}
              disabled={!windows?.length || working || loadingWindows}
            >
              <option value="">{loadingWindows ? 'Finding windows…' : 'Choose a window'}</option>
              {windows?.map(({ id, title }) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>
          </div>
          {windows?.length === 0 && (
            <p className="setting-help">Open a visible app window with a unique title.</p>
          )}
          {windowListError && <p role="alert">{windowListError}</p>}
          <div className="computer-window-actions">
            <button disabled={cannotShare} onClick={() => void share(false)}>
              Share for observation
            </button>
            {interactionButton}
          </div>
        </div>
      )}
      {!status.name && !disclose && (
        <p className="setting-help">
          {canInteract && !status.accessibilityAllowed
            ? 'To interact, allow Lascoria to control apps in macOS Privacy & Security.'
            : 'Share a window lets Muse view it. Screenshots requested by Muse go to your model provider.'}
        </p>
      )}
      {status.preview && (
        <img
          src={`data:image/jpeg;base64,${status.preview}`}
          alt="Last screenshot of the shared window"
        />
      )}
      {error && (
        <p className="setting-help" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
