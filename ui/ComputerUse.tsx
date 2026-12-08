import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

type WindowStatus = {
  supported: boolean;
  enabled: boolean;
  sessionId: string | null;
  name: string | null;
  preview: string | null;
  interacts: boolean;
  accessibilityAllowed: boolean;
};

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
    } catch (e) {
      setError(String(e));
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
    share: (sessionId: string, generation: number, interacts: boolean) =>
      run('computer_use_share', { sessionId, generation, interacts }),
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
          ? 'Let Muse observe or interact with one desktop window you choose to share. When Muse requests a screenshot, it is sent to your selected model provider. Turning this off stops any current share.'
          : 'Desktop window sharing is available on macOS 15.2 or later.'}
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
  trustWorkspace?: () => Promise<unknown>;
  canTrust: boolean;
}) {
  const [choosing, setChoosing] = useState(false);
  const [trusting, setTrusting] = useState(false);
  const [trustError, setTrustError] = useState('');
  if (!computer.status?.enabled || !computer.status.supported) return null;
  const { status, working, error } = computer;
  if (status.sessionId && status.sessionId !== sessionId) return null;
  return (
    <section className="computer-window-card" aria-label="Computer Use">
      <div className="computer-window-heading">
        <div>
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
          <button
            onClick={() => setChoosing(!choosing)}
            disabled={!ready || working}
            aria-expanded={choosing}
            aria-controls="window-share-options"
          >
            {working ? 'Choosing window…' : toolsReady ? 'Share a window' : 'Set up…'}
          </button>
        )}
      </div>
      {!status.name && choosing && !toolsReady && (
        <div id="window-share-options" className="computer-window-options">
          {trustWorkspace ? (
            <>
              <p className="setting-help">
                Trust {workspace} to load Muse tools. This also lets Muse load the folder’s hooks,
                skills and tool servers, which can run code or make network requests.
              </p>
              {!canTrust && (
                <p className="setting-help">Finish a task before restarting this session.</p>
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
      {!status.name && choosing && toolsReady && (
        <div id="window-share-options" className="computer-window-options">
          <p className="setting-help">Choose what Muse can do in this window.</p>
          <div className="computer-window-actions">
            <button
              disabled={working || !ready}
              onClick={() => void computer.share(sessionId, generation, false)}
            >
              Observe
            </button>
            {!observeOnly && (
              <button
                disabled={working || !ready || !status.accessibilityAllowed}
                onClick={() => void computer.share(sessionId, generation, true)}
              >
                Interact
              </button>
            )}
          </div>
          {!observeOnly && !status.accessibilityAllowed && (
            <p className="setting-help">
              To interact, allow Lascoria in System Settings → Privacy &amp; Security →
              Accessibility.
            </p>
          )}
        </div>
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
