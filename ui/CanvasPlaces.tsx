import { useState } from 'react';
import type { Prefs, SessionRow } from './types';
import { tasks } from './model';
export type Place = Pick<
  Prefs,
  'zoom' | 'canvasOffset' | 'viewport' | 'panels' | 'view' | 'selection' | 'canvasControlsCollapsed'
> & { sessionId: string; projectId?: string };
export type Bookmark = { name: string; place: Place };
export function capture(prefs: Prefs, session: SessionRow, selection?: string): Place {
  const { zoom, canvasOffset, viewport, panels, view, canvasControlsCollapsed } = prefs;
  return {
    sessionId: session.id,
    projectId: session.projectContext?.id,
    selection,
    zoom,
    canvasOffset,
    viewport,
    panels,
    view,
    canvasControlsCollapsed,
  };
}
export function reachable(place: Place, sessions: SessionRow[]) {
  const row = sessions.find(
    (s) =>
      s.id === place.sessionId &&
      s.projectContext?.id === place.projectId &&
      s.lifecycle !== 'archived' &&
      !s.workspaceDiscarded,
  );
  return !!row && (!place.selection || tasks(row, {}).some((t) => t.id === place.selection));
}
export function CanvasPlaces({
  current,
  prefs,
  rows,
  visit,
  update,
  travel,
  history,
}: {
  current?: Place;
  prefs: Prefs;
  rows: SessionRow[];
  visit: (place: Place) => void;
  update: (v: Partial<Prefs>) => void;
  travel: (step: -1 | 1) => void;
  history: { past: Place[]; future: Place[] };
}) {
  const [name, edit] = useState('');
  const [error, fail] = useState('');
  const marks = prefs.bookmarks ?? [];
  const save = (bookmarks: Bookmark[]) => {
    if (
      new TextEncoder().encode(JSON.stringify({ ...prefs, bookmarks })).length > 45000 &&
      bookmarks.length > marks.length
    ) {
      fail('Remove a saved view to make space.');
      return;
    }
    update({ bookmarks });
    fail('');
    edit('');
  };
  return (
    <details className="canvas-places">
      <summary>Canvas history and saved views</summary>
      <div className="arch-actions">
        <button disabled={!history.past.length} onClick={() => travel(-1)}>
          Back
        </button>
        <button disabled={!history.future.length} onClick={() => travel(1)}>
          Forward
        </button>
      </div>
      {current && marks.length < 10 && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && !marks.some((m) => m.name === name.trim()))
              save([...marks, { name: name.trim(), place: current }]);
          }}
        >
          <input
            placeholder="Name this view"
            aria-label="Name this view"
            maxLength={48}
            value={name}
            onChange={(e) => edit(e.target.value)}
          />
          <button disabled={!name.trim() || marks.some((m) => m.name === name.trim())}>
            Save view
          </button>
        </form>
      )}
      {marks.length >= 10 && <small>Remove a saved view to save another.</small>}
      {error && <small role="alert">{error}</small>}
      {marks.map(({ name, place }, i) => {
        const available = reachable(place, rows);
        return (
          <div className="arch-actions" key={name}>
            <button disabled={!available} onClick={() => visit(place)}>
              {name}
              {!available ? ' · unavailable' : ''}
            </button>
            <button
              aria-label={'Remove bookmark ' + name}
              onClick={() => save(marks.filter((_, j) => i !== j))}
            >
              Remove
            </button>
          </div>
        );
      })}
    </details>
  );
}
