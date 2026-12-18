import type { SessionRow } from '../types';
import type { DocumentState } from './document';

export function proposal(
  doc: DocumentState,
  items: SessionRow['state']['items'],
  session: string,
  folderId?: string,
) {
  for (const item of items.slice(-64).reverse()) {
    if (
      item.kind !== 'agentMessage' ||
      item.status !== 'completed' ||
      (item.sourceSessionId && item.sourceSessionId !== session)
    )
      continue;
    const body = item.text ?? item.displayText;
    if (typeof body !== 'string' || body.length > 64000) continue;
    const block = body.match(/(?:^|\n)```(?:json|lascoria)\r?\n([\s\S]*?)\r?\n```(?=\r?\n|$)/);
    try {
      const edit = JSON.parse(block?.[1] ?? body);
      if (
        edit?.path !== doc.path ||
        edit.revision !== doc.revision ||
        edit.folderId !== folderId ||
        typeof edit.before !== 'string' ||
        typeof edit.after !== 'string' ||
        !edit.before.trim() ||
        edit.after === edit.before ||
        edit.before.length > 8000 ||
        edit.after.length > 12000 ||
        edit.after.includes('\0')
      )
        continue;
      const before = edit.before.replace(/\r\n/g, '\n');
      const base = doc.base.replace(/\r\n/g, '\n');
      const from = base.indexOf(before);
      if (from < 0 || base.indexOf(before, from + 1) !== -1) continue;
      return {
        from,
        to: from + before.length,
        before,
        after: edit.after.replace(/\r\n/g, '\n'),
        id: JSON.stringify([item.id, item.turnId, doc.revision, from]),
      };
    } catch {
      continue;
    }
  }
}

export function observedWrite(path: string, root: string, session: SessionRow) {
  const absolute = root.replaceAll('\\', '/').replace(/\/+$/, '') + '/' + path;
  return session.state.items.slice(-80).some((i) => {
    if (
      i.kind !== 'toolCall' ||
      i.status !== 'completed' ||
      (i.sourceSessionId && i.sourceSessionId !== session.id) ||
      !['write', 'edit', 'write_file', 'edit_file'].includes(String(i.tool).toLowerCase())
    )
      return false;
    try {
      const args = JSON.parse(i.args ?? '');
      const file = args?.file_path ?? args?.path;
      return typeof file === 'string' && file.replaceAll('\\', '/') === absolute;
    } catch {
      return false;
    }
  });
}
