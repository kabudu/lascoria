import { parser } from '@lezer/markdown';
import type { SyntaxNode } from '@lezer/common';
import { Fragment, memo, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';

// Notes come from the update feed. Render a small text-only subset as React
// elements. Never interpret HTML, fetch images or navigate to a supplied URL.
export default memo(function UpdateNotes({
  notes,
  version,
  onError,
}: {
  notes: string;
  version: string;
  onError: (message: string) => void;
}) {
  const changelog = 'https://github.com/kabudu/lascoria/blob/v' + version + '/CHANGELOG.md';
  const source = notes.slice(0, 20000);
  function render(node: SyntaxNode, depth: number): ReactNode {
    const raw = () => source.slice(node.from, node.to);
    if (depth > 16) return raw();
    function children() {
      const result: ReactNode[] = [];
      let pos = node.from;
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (pos < child.from) result.push(source.slice(pos, child.from));
        result.push(<Fragment key={child.from}>{render(child, depth + 1)}</Fragment>);
        pos = child.to;
      }
      if (pos < node.to) result.push(source.slice(pos, node.to));
      return result;
    }
    switch (node.name) {
      case 'Document':
        return children();
      case 'Paragraph':
        return <p>{children()}</p>;
      case 'OrderedList':
        return <ol>{children()}</ol>;
      case 'BulletList':
        return <ul>{children()}</ul>;
      case 'ListItem':
        return <li>{children()}</li>;
      case 'StrongEmphasis':
        return <strong>{children()}</strong>;
      case 'Emphasis':
        return <em>{children()}</em>;
      case 'InlineCode':
        return <code>{children()}</code>;
      case 'Link':
        if (raw() === '[CHANGELOG.md](' + changelog + ')') {
          return (
            <button
              type="button"
              className="update-changelog"
              onClick={() => {
                void invoke('open_update_changelog', { version }).catch(() =>
                  onError('Could not open the changelog in your browser.'),
                );
              }}
            >
              CHANGELOG.md
            </button>
          );
        }
        return source.slice(node.from + 1, node.getChildren('LinkMark')[1]?.from ?? node.to);
      case 'Image':
      case 'HTMLTag':
      case 'HTMLBlock':
      case 'ListMark':
      case 'HeaderMark':
      case 'CodeMark':
      case 'EmphasisMark':
        return null;
      default:
        return /^ATXHeading[1-6]$/.test(node.name) ? (
          <p>
            <strong>{children()}</strong>
          </p>
        ) : (
          raw()
        );
    }
  }
  return (
    <div className="update-notes" role="region" aria-label="Release notes">
      {render(parser.parse(source).topNode, 0)}
    </div>
  );
});
