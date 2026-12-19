import { useEffect, useMemo, useState } from 'react';
import { request } from '../api';
import { impact } from '../ImpactPreview';
import type { Source } from '../ArchitectureMap';
import type { Scope } from './document';

type MapSnapshot = { nodes: Source[]; partial: boolean };
type Props = {
  scope: Scope;
  path: string;
  edits: string[];
  open: (path: string, line: number) => void;
  close: () => void;
};

// Load the existing architecture snapshot once on demand. Keystrokes only
// change the roots of the local traversal when a buffer becomes dirty or clean.
export default function Connections({ scope, path, edits, open, close }: Props) {
  const [map, set] = useState<MapSnapshot>();
  const [error, fail] = useState('');
  const [version, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    set(undefined);
    fail('');
    void request<MapSnapshot>('architecture/read', {
      sessionId: scope.sessionId,
      folderId: scope.folderId,
      projectRevision: scope.projectRevision,
    }).then(
      (value) => {
        if (live) set(value);
      },
      (e) => {
        if (live) fail(String(e));
      },
    );
    return () => {
      live = false;
    };
  }, [scope, version]);
  const roots = JSON.stringify([...new Set([path, ...edits])]);
  const related = useMemo(() => {
    if (!map) return [];
    const { via } = impact(map.nodes, JSON.parse(roots));
    return Array.from(via, ([file, link]) => ({
      file,
      link,
      test: /(?:^|[./_-])(?:__tests__|tests?|specs?)(?:[./_-]|$)/i.test(file),
    })).sort((a, b) => Number(b.test) - Number(a.test));
  }, [map, roots]);
  return (
    <section className="studio-analysis studio-connections" aria-label="Change impact">
      <div>
        <strong>Change impact</strong>
        <button onClick={() => refresh((n) => n + 1)} disabled={!error && !map}>
          Refresh map
        </button>
        <button onClick={close}>Close impact</button>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !map ? (
        <small>Reading local dependencies…</small>
      ) : (
        <>
          <small>
            {map.partial ? 'Partial map · ' : ''}Saved imports for {path}
            {edits.some((e) => e !== path) ? ' and other edited files' : ''}. Unsaved imports and
            dynamic links may be missing.
          </small>
          {!related.length ? (
            <p>No known callers in this map.</p>
          ) : (
            <div>
              {related.slice(0, 12).map(({ file, link, test }) => (
                <button
                  key={file}
                  title={'Imports ' + link.path}
                  onClick={() => open(file, link.line)}
                >
                  {test ? 'Test · ' : ''}
                  {file}:{link.line}
                </button>
              ))}
            </div>
          )}
          {related.length > 12 && <small>Showing 12 of {related.length} related files.</small>}
        </>
      )}
    </section>
  );
}
