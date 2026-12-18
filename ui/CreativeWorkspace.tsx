import { useMemo, useEffect, useRef, useState } from 'react';
import { request } from './api';
import type { SessionRow } from './types';
import './creative.css';

type Asset = {
  path: string;
  mime: string;
  digest: string;
  bytes: number;
  width: number;
  height: number;
};
type Review = { asset?: Asset; action: 'approve' | 'revoke'; at: number; note: string };
type Book = { revision: number; history: Review[] };
type Preview = Asset & { data: string };
type Inventory = Book & { paths: string[]; partial: boolean };
export type CreativeJob = {
  id?: string;
  state?: 'running' | 'complete' | 'interrupted' | 'stopped';
  path?: string;
  brief?: string;
  error?: string;
  stopping?: boolean;
  kind?: string;
  reference?: string;
  frame?: string;
};
type Props = {
  subscription: boolean;
  onRun: (job: CreativeJob, folder?: string) => void;
  initialFolder?: string;
  onFolder: (id?: string) => void;
  session: SessionRow;
  append: (text: string) => void;
  verify?: () => void;
  delivery: (folder?: string) => void;
  source: (folder?: string) => void;
};
function Media({ asset, ready }: { asset: Preview; ready: (ok: boolean) => void }) {
  const imageUrl = useMemo(
    () =>
      asset.mime.startsWith('image/') ? 'data:' + asset.mime + ';base64,' + asset.data : undefined,
    [asset],
  );
  const [clip, setClip] = useState('MP4');
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!asset.mime.startsWith('video/')) return;
    let closed = false;
    let src = '';
    async function decode() {
      const parts: BlobPart[] = [];
      for (let offset = 0; offset < asset.data.length; offset += 262144) {
        if (closed) return;
        const base = atob(asset.data.slice(offset, offset + 262144));
        const bytes = new Uint8Array(base.length);
        for (let i = 0; i < base.length; i++) bytes[i] = base.charCodeAt(i);
        parts.push(bytes);
        if (offset % 1048576 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (closed) return;
      src = URL.createObjectURL(new Blob(parts, { type: asset.mime }));
      setUrl(src);
    }
    void decode().catch(() => {
      if (!closed) ready(false);
    });
    return () => {
      closed = true;
      if (src) URL.revokeObjectURL(src);
    };
  }, [asset]);
  return (
    <>
      {asset.mime.startsWith('video/') ? (
        url && (
          <video
            aria-label={asset.path}
            controls
            playsInline
            preload="metadata"
            src={url}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              setClip(v.videoWidth + ' × ' + v.videoHeight + ' · ' + v.duration.toFixed(1) + 's');
              ready(v.videoWidth > 0 && Number.isFinite(v.duration));
            }}
            onError={() => ready(false)}
          />
        )
      ) : (
        <img
          src={imageUrl}
          alt={asset.path}
          onLoad={() => ready(true)}
          onError={() => ready(false)}
        />
      )}
      <small>
        {asset.width ? asset.width + ' × ' + asset.height : clip} ·{' '}
        {Math.ceil(asset.bytes / 1024).toLocaleString()} KiB · {asset.digest.slice(0, 8)}
      </small>
    </>
  );
}
export function CreativeWorkspace(props: Props) {
  const folders = props.session.projectContext?.folders;
  const [locked, setLocked] = useState(false);
  const [folder, setFolder] = useState(props.initialFolder ?? folders?.[0]?.id);
  useEffect(() => {
    props.onFolder(folder);
    return () => props.onFolder(undefined);
  }, [folder, props.onFolder]);
  return (
    <div className="creative">
      {!!folders?.length && (
        <label>
          Project folder
          <select disabled={locked} value={folder} onChange={(e) => setFolder(e.target.value)}>
            {folders.map((f) => (
              <option value={f.id} key={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <Studio key={folder ?? 'root'} {...props} lock={setLocked} folder={folder} />
    </div>
  );
}
function Studio({
  subscription,
  lock,
  onRun,
  session,
  folder,
  append,
  verify,
  delivery,
  source,
}: Props & { folder?: string; lock: (value: boolean) => void }) {
  const [list, setList] = useState<Inventory>();
  const [assets, setAssets] = useState<Record<number, Preview | undefined>>({});
  const [loaded, setLoaded] = useState<Record<number, boolean | undefined>>({});
  const [side, setSide] = useState(0);
  const [compare, setCompare] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [editing, setEditing] = useState(true);
  const [brief, setBrief] = useState('');
  const [kind, setKind] = useState('Image');
  const [job, setJob] = useState<CreativeJob>();
  const [sending, setSending] = useState(false);
  const [compact, setCompact] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const generation = session.generation;
  const running = job?.state === 'running';
  const [retry, setRetry] = useState(0);
  const [statusError, setStatusError] = useState(false);
  useEffect(() => lock(running || sending), [running, sending, lock]);

  const [frame, setFrame] = useState('Landscape');
  const alive = useRef(false);
  const ticket = useRef(0);
  const reviewing = useRef(false);
  reviewing.current = busy || !!assets[0] || !!assets[1];
  const scope = {
    sessionId: session.id,
    projectRevision: session.projectContext?.revision,
    folderId: folder,
  };
  const location = session.projectContext?.folders.find((f) => f.id === folder)?.name;
  const active = assets[side];
  const decision = list?.history[0];
  const chosen = decision?.action === 'approve' ? decision.asset : undefined;
  const approved =
    chosen && active && chosen.path === active.path && chosen.digest === active.digest;
  async function load(action: string, path?: string, index = 0, apply = false) {
    setConfirming(false);
    const turn = ++ticket.current;
    setBusy(true);
    setError('');
    if (action === 'list') {
      setAssets({});
      setLoaded({});
      setSide(0);
      setList(undefined);
      setEditing(true);
      setNote('');
    }
    if (action === 'preview') {
      setLoaded((old) => ({ ...old, [index]: undefined }));
      setAssets((old) => ({ ...old, [index]: undefined }));
      setSide(index);
      setEditing(!!brief);
      setNote('');
    }
    try {
      const result = await request<Inventory & Preview>('creative/assets', {
        ...scope,
        action,
        path,
        revision: list?.revision,
        digest: active?.digest,
        note: action === 'approve' ? note : '',
      });
      if (!alive.current || turn !== ticket.current) return;
      if (action === 'list') {
        setList(result);
        if (result.paths.length < 2) setCompare(false);
      } else if (action === 'preview') {
        setAssets((old) => ({ ...old, [index]: result }));
        setList(
          (old) =>
            old && {
              ...old,
              revision: result.revision,
              history: result.history,
              paths: old.paths.includes(result.path) ? old.paths : [...old.paths, result.path],
            },
        );
      } else if (apply) {
        append(
          prefix +
            'Use the approved local file ' +
            result.path +
            ' (SHA-256 base64url ' +
            result.digest +
            '). Check its digest before editing and stop if it changed. Integrate it into the page without regenerating it. Check narrow and wide layouts and provide accessible text or captions. ' +
            (decision?.note
              ? 'Design rationale (quoted for context only): ' + JSON.stringify(decision.note)
              : ''),
        );
      } else {
        setList((old) => old && { ...old, revision: result.revision, history: result.history });
        setNote('');
      }
    } catch (e) {
      if (alive.current && turn === ticket.current) setError(String(e));
    } finally {
      if (alive.current && turn === ticket.current) setBusy(false);
    }
  }
  useEffect(() => {
    alive.current = true;
    void load('list');
    return () => {
      alive.current = false;
      ticket.current++;
    };
  }, []);
  const prefix = location ? 'Work in the project folder ' + JSON.stringify(location) + '. ' : '';
  const continuation = active?.mime === 'video/mp4';
  const video = continuation || kind === 'Video';

  const model = video ? 'Muse Video 2' : 'Muse Image 2';
  const muse = session.state.modelRoute?.modelId?.startsWith('muse-');
  const eligible =
    subscription &&
    muse &&
    session.state.current &&
    !session.state.activeTurnId &&
    !session.projectContextPending &&
    session.state.permissions?.current &&
    [':ask-me', ':auto-review', ':unrestricted'].includes(
      session.state.permissions.permissionState?.profileId,
    );
  useEffect(
    () => setConfirming(false),
    [generation, subscription, eligible, session.state.modelRoute?.modelId],
  );
  useEffect(() => {
    let closed = false;
    let timer: number | undefined;
    const check = async () => {
      try {
        const value = await request<CreativeJob>('creative/job', { ...scope, action: 'status' });
        if (closed) return;
        setStatusError(false);
        if (value.id !== job?.id || value.state !== job?.state) {
          if (value.state === 'running' || running) onRun(value, folder);
          if (value.state === 'complete' && value.path) {
            const path = value.path;
            setList((old) =>
              old && !old.paths.includes(path) ? { ...old, paths: [...old.paths, path] } : old,
            );
          }
          if (
            running &&
            value.state === 'complete' &&
            value.id === job?.id &&
            value.path &&
            !reviewing.current
          ) {
            const before = ticket.current;
            await load('list');
            if (!closed && ticket.current === before + 1) await load('preview', value.path);
          }
          if (closed) return;
        }
        setJob(value);
        if (value.state === 'running') {
          timer = window.setTimeout(check, 2500);
        }
      } catch {
        if (!closed) setStatusError(true);
      }
    };
    void check();
    return () => {
      closed = true;
      window.clearTimeout(timer);
    };
  }, [running, retry, generation]);
  async function submit(action: 'generate' | 'cancel') {
    setSending(true);
    setError('');
    setConfirming(false);
    try {
      const receipt = await request<CreativeJob>(
        'creative/job',
        action === 'generate'
          ? {
              ...scope,
              generation,
              action,
              previous: job?.id,
              confirmed: true,
              frame: continuation ? 'Match source' : frame,
              brief,
              kind: video ? 'video' : 'image',
              path: active?.path,
              digest: active?.digest,
            }
          : { ...scope, action, id: job?.id },
      );
      onRun(receipt, folder);
      if (alive.current)
        setJob((old) => (action === 'cancel' && old?.state !== 'running' ? old : receipt));
    } catch (e) {
      if (alive.current) {
        setError(String(e));
        setRetry((n) => n + 1);
      }
    } finally {
      if (alive.current) setSending(false);
    }
  }
  return (
    <>
      <div className="creative-row">
        <strong>{session.displayName || 'Current session'}</strong>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setRetry((n) => n + 1);
            void load('list');
          }}
        >
          Refresh files
        </button>
      </div>
      {job?.state && (
        <div className="creative-receipt">
          <div className="creative-row">
            <strong role="status">
              {running
                ? 'Generating ' + job.kind + '…'
                : job.state === 'complete'
                  ? 'Generation complete'
                  : job.state === 'interrupted'
                    ? 'Interrupted. Check files before retrying.'
                    : 'Generation stopped'}
            </strong>
            {running && (
              <button
                type="button"
                disabled={sending || job.stopping}
                onClick={() => void submit('cancel')}
              >
                {job.stopping ? 'Finishing…' : 'Stop generation'}
              </button>
            )}
            {job.path && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const existing = [0, 1].find((i) => assets[i]?.path === job.path);
                  const reference =
                    job.reference && [0, 1].find((i) => assets[i]?.path === job.reference);
                  const keep =
                    typeof reference === 'number' ? reference : active ? side : assets[0] ? 0 : 1;
                  const next = existing ?? 1 - keep;
                  if (next || assets[1]) setCompare(true);
                  void load('preview', job.path, next);
                }}
              >
                Review result
              </button>
            )}
          </div>
          {job.error && <p>{job.error}</p>}
          <details>
            <summary>Last brief</summary>
            <p>
              {job.frame} · {job.brief}
            </p>
            {job.reference && <p>Reference · {job.reference}</p>}
            <button
              type="button"
              disabled={running}
              onClick={() => {
                setBrief(job.brief ?? '');
                setEditing(true);
                setFrame(job.frame === 'Match source' ? 'Landscape' : (job.frame ?? 'Landscape'));
                setKind(job.kind === 'video' ? 'Video' : 'Image');
                setConfirming(false);
              }}
            >
              Reuse brief
            </button>
          </details>
        </div>
      )}
      {statusError && (
        <div role="alert" className="creative-row">
          Couldn’t check generation status.
          <button type="button" onClick={() => setRetry((n) => n + 1)}>
            Retry status
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {busy && <small role="status">Checking local files…</small>}
      {list && !!list.paths.length && (
        <>
          <div className="creative-row">
            <span>
              {list.paths.length} local {list.paths.length === 1 ? 'file' : 'files'}
            </span>
            <button
              type="button"
              aria-label="Compare"
              aria-pressed={compare}
              disabled={busy || list.paths.length < 2}
              onClick={() => {
                setConfirming(false);
                if (compare) {
                  setSide(0);
                  setAssets({ 0: assets[side] });
                  setLoaded({ 0: loaded[side] });
                  setNote('');
                }
                setCompare(!compare);
              }}
            >
              Compare
            </button>
            {active && (
              <button
                type="button"
                className="creative-frame"
                aria-pressed={compact}
                onClick={() => setCompact(!compact)}
              >
                Narrow preview
              </button>
            )}
          </div>
          <div className="creative-options" data-compact={compact}>
            {[0, ...(compare ? [1] : [])].map((i) => {
              const asset = assets[i];
              return (
                <div key={i} className="creative-option" data-current={side === i}>
                  <label>
                    {compare ? 'Option ' + (i ? 'B' : 'A') : 'Preview a file'}
                    <select
                      disabled={busy}
                      title={asset?.path}
                      value={asset?.path ?? ''}
                      onChange={(e) => void load('preview', e.target.value, i)}
                    >
                      <option value="" disabled>
                        Choose a file
                      </option>
                      {list.paths.map((path) => (
                        <option key={path} value={path} disabled={assets[1 - i]?.path === path}>
                          {path
                            .split('/')[1]
                            .replace(/^(call_|creative-)([a-z0-9]{8})[a-z0-9-]+\./i, '$2.')}
                        </option>
                      ))}
                    </select>
                  </label>
                  {asset && (
                    <>
                      <Media
                        key={asset.digest + asset.path}
                        asset={asset}
                        ready={(ok) => setLoaded((old) => ({ ...old, [i]: ok }))}
                      />
                      {loaded[i] === false && (
                        <p role="alert">
                          This file couldn’t be displayed. Check the format before continuing.
                        </p>
                      )}
                      {compare && (
                        <button
                          type="button"
                          disabled={busy || !loaded[i]}
                          aria-pressed={side === i}
                          onClick={() => {
                            setConfirming(false);
                            setSide(i);
                            setNote('');
                          }}
                        >
                          {side === i ? 'Selected' : 'Select'} {i ? 'B' : 'A'}
                        </button>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
      {list && !list.paths.length && (
        <div className="creative-empty">
          <strong>Start with a visual brief</strong>
          <p>
            Images in generated_images/ and clips in generated_videos/ appear here when you refresh.
            Preview PNG, JPEG, WebP or MP4 files up to 12 MiB each.
          </p>
        </div>
      )}
      {list?.partial && (
        <small>Some entries were skipped. Only the first 128 entries per folder are checked.</small>
      )}
      {chosen && !approved && (
        <div className="creative-row">
          <span>
            Previous approval · {chosen.path} · {chosen.digest.slice(0, 8)}
          </span>
          <button type="button" disabled={busy} onClick={() => void load('revoke')}>
            Revoke
          </button>
        </div>
      )}
      {active && loaded[side] && (
        <div className="creative-decision">
          {approved ? (
            <>
              <div className="creative-row">
                <strong role="status">Approved revision</strong>
                <button type="button" disabled={busy} onClick={() => void load('revoke')}>
                  Revoke
                </button>
              </div>
              {decision?.note && <p>{decision.note}</p>}
              <div className="creative-row">
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => void load('use', active.path, side, true)}
                >
                  Draft implementation
                </button>
                <button type="button" onClick={() => source(folder)}>
                  Explore source
                </button>
                {verify && (
                  <button type="button" onClick={verify}>
                    Verify in browser
                  </button>
                )}
                <button type="button" onClick={() => delivery(folder)}>
                  Review changes
                </button>
              </div>
            </>
          ) : (
            <>
              {chosen?.path === active.path && (
                <p role="status">This file has changed since approval.</p>
              )}
              <label>
                Review note (optional)
                <input maxLength={150} value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void load('approve', active.path)}
              >
                {chosen ? 'Replace approved choice' : 'Approve this revision'}
              </button>
            </>
          )}
        </div>
      )}
      <details
        className="creative-editor"
        open={editing}
        onToggle={(e) => setEditing(e.currentTarget.open)}
      >
        <summary>
          {continuation ? 'Continue this clip' : active ? 'Create a variation' : 'Create media'}
        </summary>
        <div className="creative-brief" onChange={() => setConfirming(false)}>
          <label>
            {continuation
              ? 'What happens next?'
              : active
                ? 'Describe the change'
                : 'What should Muse create?'}
            <textarea
              rows={3}
              value={brief}
              maxLength={1600}
              placeholder="A paper boat drifting across still water…"
              onChange={(e) => setBrief(e.target.value)}
            />
          </label>
          {continuation ? (
            <small>
              Continues the last frame in the same shape. Use a 24 fps clip at least four seconds
              long.
            </small>
          ) : (
            <div className="creative-fields">
              <label>
                Output
                <select value={kind} onChange={(e) => setKind(e.target.value)}>
                  <option>Image</option>
                  <option>Video</option>
                </select>
              </label>
              <label>
                Shape
                <select value={frame} onChange={(e) => setFrame(e.target.value)}>
                  <option>Landscape</option>
                  <option>Portrait</option>
                  <option>Square</option>
                </select>
              </label>
            </div>
          )}
          {active && (
            <div className="creative-row">
              <small>Reference · {active.path}</small>
              <button
                type="button"
                disabled={busy || sending}
                onClick={() => {
                  setAssets((old) => ({ ...old, [side]: undefined }));
                  setLoaded((old) => ({ ...old, [side]: undefined }));
                  setNote('');
                  setConfirming(false);
                }}
              >
                Clear selection
              </button>
            </div>
          )}
          {!eligible && (
            <small>
              {!subscription
                ? 'Sign in with a Muse subscription to generate media.'
                : !muse
                  ? 'Choose a Muse model to generate media.'
                  : 'Finish the current task and choose a writable session to generate media.'}
            </small>
          )}
          <small>
            {model} · {video ? '4 seconds at 720p' : 'One image'} · Uses your Muse subscription.
            Cost unavailable.
          </small>
          {confirming && (
            <p id="creative-confirm" role="status">
              Send this brief{active ? ' and the selected reference' : ''} to Muse in a separate run
              with Muse auto-review? Your session permissions stay the same. This will use your
              allowance and save a new file in {video ? 'generated_videos/' : 'generated_images/'}.
              Starting a task in this session or closing the service stops generation.
            </p>
          )}
          <div className="creative-row">
            <button
              type="button"
              aria-describedby={confirming ? 'creative-confirm' : undefined}
              className={active ? '' : 'primary'}
              disabled={
                statusError ||
                !job ||
                !eligible ||
                running ||
                sending ||
                busy ||
                !brief.trim() ||
                (!!active && !loaded[side])
              }
              onClick={() => (confirming ? void submit('generate') : setConfirming(true))}
            >
              {confirming
                ? 'Confirm generation'
                : active
                  ? continuation
                    ? 'Continue video…'
                    : video && active.width
                      ? 'Animate image…'
                      : 'Create variation…'
                  : 'Generate ' + kind.toLowerCase() + '…'}
            </button>
            {confirming && (
              <button type="button" onClick={() => setConfirming(false)}>
                Cancel
              </button>
            )}
          </div>
        </div>
      </details>
      {list && list.history.length > 0 && (
        <details>
          <summary>Review history ({list.history.length})</summary>
          {list.history.map((entry, i) => (
            <p key={i}>
              {new Date(entry.at).toLocaleString()} ·{' '}
              {entry.action === 'approve'
                ? entry.asset?.path + ' · ' + entry.asset?.digest.slice(0, 8)
                : 'Approval revoked'}{' '}
              {entry.note && ' · ' + entry.note}
            </p>
          ))}
        </details>
      )}
    </>
  );
}
