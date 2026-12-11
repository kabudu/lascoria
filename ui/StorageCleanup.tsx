import { useEffect, useState } from 'react';
import { request } from './api';

type Item = {
  id: string;
  kind: 'worktrees' | 'browser' | 'muse';
  label: string;
  path: string;
  bytes: number;
};
type Scan = {
  items: Item[];
  keptWorktrees: number;
  offset: number;
  nextOffset?: number | null;
  restorePending?: boolean;
};
type Receipt = { removed: Item[]; skipped: number; recordUpdatePending?: boolean };

const groups: [Item['kind'], string][] = [
  ['worktrees', 'Retired worktrees'],
  ['browser', 'Browser check files'],
  ['muse', 'Muse Code downloads'],
];

function storage(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const exponent = Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)));
  const amount = bytes / 1024 ** exponent;
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(amount)} ${['B', 'KB', 'MB', 'GB'][exponent]}`;
}

function total(items: Item[]) {
  return items.reduce((sum, item) => sum + item.bytes, 0);
}

export function StorageCleanup({
  close,
  onCleaning,
}: {
  close: () => void;
  onCleaning: (busy: boolean) => void;
}) {
  const [revision, setRevision] = useState({ attempt: 0, offset: 0 });
  const [scan, setScan] = useState<Scan>();
  const [selected, setSelected] = useState<string[]>([]);
  const [receipt, setReceipt] = useState<Receipt>();
  const [error, setError] = useState('');
  const [cleaning, setCleaning] = useState(false);

  useEffect(() => {
    let current = true;
    void request<Scan>('storage/scan', { offset: revision.offset }).then(
      (result) => {
        if (!current) return;
        setScan(result);
        setSelected(result.items.map(({ id }) => id));
      },
      (failure) => {
        if (current) setError(String(failure));
      },
    );
    return () => {
      current = false;
    };
  }, [revision]);

  function refresh(offset = 0) {
    setError('');
    setScan(undefined);
    setReceipt(undefined);
    setSelected([]);
    setRevision(({ attempt }) => ({ attempt: attempt + 1, offset }));
  }

  async function clean() {
    setCleaning(true);
    onCleaning(true);
    setError('');
    try {
      setReceipt(
        await request<Receipt>('storage/clean', { ids: selected, offset: scan?.offset ?? 0 }),
      );
    } catch {
      setError('Cleanup could not confirm the result. Scan again to see what is still on disk.');
      setScan(undefined);
      setSelected([]);
    } finally {
      setCleaning(false);
      onCleaning(false);
    }
  }

  const chosen = scan?.items.filter(({ id }) => selected.includes(id)) ?? [];
  return (
    <section className="storage-cleanup" aria-busy={cleaning || (!scan && !error)}>
      {error ? (
        <p role="alert" className="storage-summary">
          {error}
        </p>
      ) : receipt ? (
        <div className="storage-summary" role="status">
          <strong>{storage(total(receipt.removed))} removed</strong>
          <span>
            {receipt.removed.length === 1 ? '1 item' : `${receipt.removed.length} items`} removed.
            {receipt.skipped > 0
              ? ` ${receipt.skipped} skipped because they changed, were in use or could not be removed.`
              : ''}
          </span>
          {receipt.recordUpdatePending && (
            <span>Restart Lascoria to refresh the archived workspace reference.</span>
          )}
          <details>
            <summary>View cleanup details</summary>
            <ul>
              {chosen.map((item) => (
                <li key={item.id}>
                  {receipt.removed.some(({ id }) => id === item.id) ? 'Removed' : 'Kept'} ·{' '}
                  {item.label}
                </li>
              ))}
            </ul>
          </details>
        </div>
      ) : !scan ? (
        <p className="storage-summary" role="status">
          Scanning local storage…
        </p>
      ) : (
        <>
          <div className="storage-summary" aria-live="polite">
            <strong>
              {scan.items.length ? `${storage(total(chosen))} selected` : 'Nothing to clean'}
            </strong>
            <span>
              {scan.items.length
                ? 'Review the files below. Lascoria checks them again before removing them.'
                : 'Lascoria found no eligible files in this scan.'}
            </span>
          </div>
          {groups.map(([kind, name]) => {
            const items = scan.items.filter((item) => item.kind === kind);
            if (!items.length) return null;
            return (
              <fieldset className="storage-group" key={kind} disabled={cleaning}>
                <legend>{name}</legend>
                {items.map((item) => (
                  <label className="storage-item" key={item.id}>
                    <input
                      type="checkbox"
                      checked={selected.includes(item.id)}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setSelected((ids) =>
                          checked ? [...ids, item.id] : ids.filter((id) => id !== item.id),
                        );
                      }}
                    />
                    <span className="storage-item-info">
                      <strong>{item.label}</strong>
                      <small title={item.path}>{item.path}</small>
                    </span>
                    <span className="storage-item-size">{storage(item.bytes)}</span>
                  </label>
                ))}
              </fieldset>
            );
          })}
          {scan.restorePending && (
            <p className="muted">Worktrees are kept while a backup restore is pending.</p>
          )}
          {scan.keptWorktrees > 0 && (
            <p className="muted">
              {scan.keptWorktrees === 1 ? '1 worktree was' : `${scan.keptWorktrees} worktrees were`}{' '}
              kept because Lascoria could not verify safe removal.
            </p>
          )}
        </>
      )}
      <div className="storage-actions">
        {receipt && <button onClick={close}>Done</button>}
        {(scan || error || receipt) && (
          <button onClick={() => refresh()} disabled={cleaning}>
            Scan again
          </button>
        )}
        {scan?.nextOffset != null && !receipt && (
          <button onClick={() => refresh(scan.nextOffset ?? 0)} disabled={cleaning}>
            Check more worktrees
          </button>
        )}
        {scan && !receipt && scan.items.length > 0 && (
          <button
            className="primary"
            onClick={() => void clean()}
            disabled={cleaning || !chosen.length}
          >
            {cleaning ? 'Cleaning…' : 'Clean selected'}
          </button>
        )}
      </div>
    </section>
  );
}
