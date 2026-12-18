import { useVideoUrl } from '../useVideoUrl';
import { useEffect, useId, useState, useRef } from 'react';
import type { Scope } from './document';
import { request } from '../api';

type Asset = { path: string; digest: string; mime: string; data: string; revision: number };
type Decision = { asset: Asset; action: string; note: string; at?: number };
type Inventory = { paths: string[]; history: Decision[]; revision: number; partial: boolean };
type Job = { state?: string; id?: string; path?: string; brief?: string };
type Props = { scope: Scope; place: (url: string) => void; writable: boolean; sources: string[] };
export default function Assets({ scope, place, writable, sources }: Props) {
  const destinationId = useId();
  const player = useRef<HTMLVideoElement>(null);
  const [list, show] = useState<Inventory>();
  const [job, receipt] = useState<Job>();
  const [asset, select] = useState<Asset>();
  const [destination, to] = useState('');
  const [error, fail] = useState('');
  const [message, report] = useState('');
  const [busy, wait] = useState(false);
  const video = useVideoUrl(asset, () => fail('Could not open this video.'));
  useEffect(() => {
    if (!video || !player.current) return;
    const panel = player.current.closest('.studio-assets');
    const preview = panel?.closest('.studio-preview');
    const target =
      panel && preview && panel.clientHeight <= preview.clientHeight ? panel : player.current;
    target.scrollIntoView({ block: 'nearest' });
  }, [video]);
  const sequence = useRef(0);
  const latest = list?.history[0];
  const choice = latest?.action === 'approve' ? latest : undefined;
  const approvedAt = typeof choice?.at === 'number' && choice.at > 0 ? new Date(choice.at) : null;
  const approved =
    !!asset &&
    choice?.asset.digest === asset.digest &&
    choice?.asset.path === asset.path &&
    list?.revision === asset.revision;
  async function load() {
    const id = ++sequence.current;
    wait(true);
    fail('');
    select(undefined);
    place('');
    report('');
    try {
      const inventory = await request<Inventory>('creative/assets', { ...scope, action: 'list' });
      if (id !== sequence.current) return;
      show(inventory);
      const job = await request<Job>('creative/job', { ...scope, action: 'status' });
      if (id === sequence.current) receipt(job);
    } catch (e) {
      if (id === sequence.current) fail(String(e));
    } finally {
      if (id === sequence.current) wait(false);
    }
  }
  async function preview(path: string) {
    const id = ++sequence.current;
    wait(true);
    fail('');
    report('');
    select(undefined);
    place('');
    try {
      const a = await request<Asset>('creative/assets', { ...scope, action: 'preview', path });
      if (id !== sequence.current) return;
      select(a);
      to('public/' + path.split('/').pop());
      if (a.mime.startsWith('image/')) place('data:' + a.mime + ';base64,' + a.data);
    } catch (e) {
      if (id === sequence.current) fail(String(e));
    } finally {
      if (id === sequence.current) wait(false);
    }
  }
  async function insert() {
    if (!asset || !approved) return;
    wait(true);
    fail('');
    report('');
    try {
      await request('studio/insert', {
        ...scope,
        path: asset.path,
        digest: asset.digest,
        revision: asset.revision,
        destination,
      });
      report('Added ' + destination + '. Source files are unchanged.');
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    void load();
    return () => {
      sequence.current++;
    };
  }, []);
  const options = Array.from(
    new Set([...(choice ? [choice.asset.path] : []), ...(list?.paths ?? [])]),
  );
  const missing = asset && !sources.some((s) => s.includes(asset.path.split('/').pop()!));
  return (
    <section className="studio-assets" aria-label="Project assets">
      <div className="asset-picker">
        <select
          aria-label="Preview asset"
          disabled={busy}
          value={asset?.path ?? ''}
          onChange={(e) => (e.target.value ? void preview(e.target.value) : void load())}
        >
          <option value="">Try an asset…</option>
          {options.map((p) => (
            <option value={p} key={p}>
              {p === choice?.asset.path ? 'Approved · ' : ''}
              {p}
            </option>
          ))}
        </select>
        <button className="quiet" disabled={busy} onClick={() => void load()}>
          Reset
        </button>
      </div>
      {list && !options.length && <small>No generated assets in this folder.</small>}
      {choice && list && !list.partial && !list.paths.includes(choice.asset.path) && (
        <p role="alert">The approved file is missing.</p>
      )}
      {asset && (
        <>
          {!approved && (
            <small>
              {asset.path === choice?.asset.path
                ? 'File changed since approval.'
                : 'Preview only. Approve in Creative Workspace before inserting.'}
            </small>
          )}
          {asset.mime.startsWith('image/') ? (
            <small>Preview only. Choose another image to compare.</small>
          ) : (
            <video
              ref={player}
              controls
              playsInline
              preload="metadata"
              src={video || undefined}
              aria-label={asset.path}
              onError={() => fail('Could not play this video.')}
            />
          )}
          {!approved && missing && <small>No reference to this filename in the open files.</small>}
          {approved && choice && (
            <section className="asset-approval">
              <details
                onToggle={(event) => {
                  const panel = event.currentTarget;
                  if (!panel.open) return;
                  const assets = panel.closest('.asset-approval');
                  const preview = panel.closest('.studio-preview');
                  const target =
                    assets && preview && assets.clientHeight + 32 <= preview.clientHeight
                      ? assets
                      : panel;
                  target.scrollIntoView({ block: 'nearest' });
                }}
              >
                <summary>
                  Approval details
                  {approvedAt && Number.isFinite(approvedAt.getTime()) && (
                    <time dateTime={approvedAt.toISOString()}>
                      {approvedAt.toLocaleDateString(undefined, {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </time>
                  )}
                </summary>
                <dl>
                  <dt>Note</dt>
                  <dd>{choice.note || 'Approved without a note.'}</dd>
                  {job?.path === asset.path && job.state === 'complete' && (
                    <>
                      <dt>Prompt</dt>
                      <dd>{job.brief || 'No prompt recorded.'}</dd>
                      {job.id && (
                        <>
                          <dt>Receipt</dt>
                          <dd>
                            <code>{job.id.slice(0, 8)}</code>
                          </dd>
                        </>
                      )}
                    </>
                  )}
                </dl>
              </details>
              <section className="asset-destination">
                <label htmlFor={destinationId}>Save a copy to</label>
                <div>
                  <input
                    id={destinationId}
                    value={destination}
                    onChange={(e) => to(e.target.value)}
                  />
                  <button
                    className="primary"
                    disabled={!writable || !destination || busy}
                    onClick={() => void insert()}
                  >
                    Insert copy
                  </button>
                </div>
                {missing && <small>No reference to this filename in the open files.</small>}
              </section>
            </section>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
