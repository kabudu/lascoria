import { useState, useEffect } from 'react';
import { request } from './api';

export type Decision = { path: string; note: string };
type Memory = { revision: number; pins: string[]; decisions: Decision[] };
type Props = {
  sessionId: string;
  projectRevision?: number;
  folderId?: string;
  selected: string[];
  paths: Set<string>;
  restore: (paths: string[]) => void;
  included: Decision[];
  include: (notes: Decision[]) => void;
};

export function ArchitectureMemory({
  sessionId,
  projectRevision,
  folderId,
  selected,
  paths,
  restore,
  included,
  include,
}: Props) {
  const [memory, set] = useState<Memory>();
  const [busy, wait] = useState(true);
  const [error, fail] = useState(false);
  const [attempt, retry] = useState(0);
  const [edit, change] = useState<Decision>();
  useEffect(() => {
    let active = true;
    wait(true);
    void request<Memory>('architecture/memory', { sessionId, folderId, projectRevision })
      .then(
        (value) => {
          if (active) {
            set(value);
            fail(false);
          }
        },
        () => {
          if (active) fail(true);
        },
      )
      .finally(() => {
        if (active) wait(false);
      });
    return () => {
      active = false;
    };
  }, [sessionId, folderId, projectRevision, attempt]);
  const save = async (patch: Partial<Memory>) => {
    if (!memory || busy || error) return;
    wait(true);
    try {
      const updated = await request<Memory>('architecture/save', {
        sessionId,
        folderId,
        projectRevision,
        ...memory,
        ...patch,
      });
      set(updated);
      if (patch.decisions) {
        include(
          included.filter((old) =>
            updated.decisions.some((n) => n.path === old.path && n.note === old.note),
          ),
        );
        change(undefined);
      }
    } catch {
      // Other windows may have updated or removed a selected decision.
      include([]);
      fail(true);
    } finally {
      wait(false);
    }
  };
  const pins = memory?.pins ?? [];
  const notes = memory?.decisions ?? [];
  const live = pins.filter((p) => paths.has(p));
  const choices = Array.from(new Set([...selected, ...notes.map((n) => n.path)]));
  const noteFor = (path: string) => notes.find((n) => n.path === path);
  return (
    <details className="arch-memory">
      <summary>
        Saved context
        {pins.length || notes.length
          ? ' · ' +
            pins.length +
            ' pinned · ' +
            notes.length +
            (notes.length === 1 ? ' decision' : ' decisions')
          : ''}
      </summary>
      <p>
        Saved locally for this {folderId ? 'project folder' : 'session'}. Only selected files and
        decisions you include go into the prompt.
      </p>
      {error && (
        <div role="alert">
          Couldn’t sync saved context. Reload and review before saving again.
          <button
            disabled={busy}
            onClick={() => {
              include([]);
              retry(attempt + 1);
            }}
          >
            Reload
          </button>
        </div>
      )}
      {busy && <small role="status">Syncing…</small>}
      <fieldset disabled={busy || error || !memory}>
        {pins.map((path) => (
          <div key={path}>
            <span>
              {path}
              {!paths.has(path) && ' · Unavailable'}
            </span>
            <button
              aria-label={'Unpin ' + path}
              onClick={() => void save({ pins: pins.filter((p) => p !== path) })}
            >
              Unpin
            </button>
          </div>
        ))}
        {live.length > 0 && <button onClick={() => restore(live)}>Use pinned files</button>}
        {selected.some((p) => !pins.includes(p)) && (
          <button
            disabled={new Set([...pins, ...selected]).size > 12}
            onClick={() => void save({ pins: Array.from(new Set([...pins, ...selected])) })}
          >
            Pin selection
          </button>
        )}
        {new Set([...pins, ...selected]).size > 12 && (
          <small>Unpin a file first. You can pin up to 12.</small>
        )}
        {choices.map((path) => {
          const note = noteFor(path);
          const checked = included.some((n) => n.path === path);
          return (
            <section key={path}>
              <strong>{path}</strong>
              {note && <p>{note.note}</p>}
              <div>
                {note && selected.includes(path) && (
                  <button
                    aria-pressed={checked}
                    onClick={() =>
                      include(
                        checked ? included.filter((n) => n.path !== path) : [...included, note],
                      )
                    }
                  >
                    {checked ? 'Included in prompt' : 'Include in prompt'}
                  </button>
                )}
                <button
                  disabled={!!edit || (!note && notes.length >= 32)}
                  onClick={() => change(note ?? { path, note: '' })}
                >
                  {note ? 'Edit decision' : 'Add decision'}
                </button>
              </div>
            </section>
          );
        })}
        {!choices.length && <small>Select a file to pin it or record a decision.</small>}
        {notes.length >= 32 && <small>Remove a decision before adding another.</small>}
        {edit && (
          <section>
            <label>
              Decision for {edit.path}
              <textarea
                maxLength={800}
                rows={4}
                value={edit.note}
                onChange={(e) => change({ ...edit, note: e.target.value })}
              />
            </label>
            <div>
              <button
                disabled={!edit.note.trim()}
                onClick={() =>
                  void save({ decisions: [...notes.filter((n) => n.path !== edit.path), edit] })
                }
              >
                Save decision
              </button>
              {noteFor(edit.path) && (
                <button
                  onClick={() =>
                    void save({ decisions: notes.filter((n) => n.path !== edit.path) })
                  }
                >
                  Remove decision
                </button>
              )}
              <button onClick={() => change(undefined)}>Cancel</button>
            </div>
          </section>
        )}
      </fieldset>
    </details>
  );
}
