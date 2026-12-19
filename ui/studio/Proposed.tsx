import { useState } from 'react';
import type { proposal } from './proposal';
export default function Proposed({
  edit,
  ready,
  reject,
  apply,
}: {
  edit: NonNullable<ReturnType<typeof proposal>>;
  ready: boolean;
  reject: () => void;
  apply: (text: string) => void;
}) {
  const [text, refine] = useState(edit.after);
  return (
    <details className="studio-analysis">
      <summary>Suggested edit from Muse · Review</summary>
      <small>Original selection</small>
      <pre>{edit.before}</pre>
      <label>
        Replacement
        <textarea
          aria-label="Replacement"
          spellCheck={false}
          maxLength={12000}
          value={text}
          onChange={(e) => refine(e.target.value)}
        />
      </label>
      <div>
        <button
          className="primary"
          disabled={!ready || text === edit.before}
          onClick={() => apply(text)}
        >
          Apply to editor
        </button>
        <button onClick={reject}>Reject</button>
        <small>
          {ready
            ? 'Review the result before saving.'
            : 'Choose Edit file to apply this suggestion.'}
        </small>
      </div>
    </details>
  );
}
