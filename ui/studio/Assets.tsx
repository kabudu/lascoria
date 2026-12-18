import { useEffect, useState } from 'react';
import type { Scope } from './document';
import { request } from '../api';

type Asset = { path: string; digest: string; mime: string; data: string; revision: number };
type Decision = { asset: Asset; action: string; note: string; at: number };
type Inventory = { paths: string[]; history: Decision[]; revision: number; partial: boolean };
type Job = { state?: string; id?: string; path?: string; brief?: string };
type Props = { scope: Scope; place: (url: string) => void; writable: boolean; sources: string[] };
export default function Assets({ scope, place, writable, sources }: Props) {
  const [list, show] = useState<Inventory>();
  const [job, receipt] = useState<Job>();
  const [asset, select] = useState<Asset>();
  const [destination, to] = useState('');
  const [error, fail] = useState('');
  const [message, report] = useState('');
  const [busy, wait] = useState(false);
  const latest = list?.history[0];
  const choice = latest?.action === 'approve' ? latest : undefined;
  const approved =
    !!asset &&
    choice?.asset.digest === asset.digest &&
    choice?.asset.path === asset.path &&
    list?.revision === asset.revision;
  async function load() {
    wait(true);
    fail('');
    select(undefined);
    place('');
    report('');
    try {
      const inventory = await request<Inventory>('creative/assets', { ...scope, action: 'list' });
      show(inventory);
      receipt(await request<Job>('creative/job', { ...scope, action: 'status' }));
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  async function preview(path: string) {
    wait(true);
    fail('');
    report('');
    select(undefined);
    place('');
    try {
      const a = await request<Asset>('creative/assets', { ...scope, action: 'preview', path });
      select(a);
      to('public/' + path.split('/').pop());
      if (a.mime.startsWith('image/')) place('data:' + a.mime + ';base64,' + a.data);
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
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
  }, []);
  const options = Array.from(
    new Set([...(choice ? [choice.asset.path] : []), ...(list?.paths ?? [])]),
  );
  return (
    <section className="studio-assets" aria-label="Project assets">
      <div>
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
        <button disabled={busy} onClick={() => void load()}>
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
            <small>Local overlay only. Select a different asset to compare.</small>
          ) : (
            <video
              controls
              preload="metadata"
              src={'data:' + asset.mime + ';base64,' + asset.data}
            />
          )}
          {!sources.some((s) => s.includes(asset.path.split('/').pop()!)) && (
            <small>
              No filename reference in the open editors. Other files and dynamic imports have not
              been checked.
            </small>
          )}
          {approved && choice && (
            <>
              <details>
                <summary>Approval · {new Date(choice.at).toLocaleDateString()}</summary>
                <p>{choice.note || 'Approved without a note.'}</p>
                {job?.path === asset.path && job.state === 'complete' && (
                  <p>
                    Generation recorded for this path · {job.id?.slice(0, 8)}
                    <br />
                    {job.brief}
                  </p>
                )}
              </details>
              <div>
                <input
                  aria-label="New asset path"
                  value={destination}
                  onChange={(e) => to(e.target.value)}
                />
                <button disabled={!writable || !destination || busy} onClick={() => void insert()}>
                  Insert copy
                </button>
              </div>
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
