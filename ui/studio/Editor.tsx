import { useEffect, useRef } from 'react';
import { basicSetup } from 'codemirror';
import { EditorView } from '@codemirror/view';
import { EditorState, Compartment, type Extension } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import type { DocumentState } from './document';
async function language(path: string): Promise<Extension> {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  if (/^[cm]?[jt]sx?$/.test(ext))
    return (await import('@codemirror/lang-javascript')).javascript({
      typescript: ext.includes('ts'),
      jsx: ext.endsWith('x'),
    });
  if (ext === 'rs') return (await import('@codemirror/lang-rust')).rust();
  if (ext === 'py') return (await import('@codemirror/lang-python')).python();
  if (ext === 'json') return (await import('@codemirror/lang-json')).json();
  if (ext === 'css') return (await import('@codemirror/lang-css')).css();
  if (ext === 'html') return (await import('@codemirror/lang-html')).html();
  if (ext === 'md') return (await import('@codemirror/lang-markdown')).markdown();
  return [];
}
const modeOf = (locked: boolean) => [
  EditorState.readOnly.of(locked),
  EditorView.contentAttributes.of({ 'aria-readonly': String(locked) }),
];
type Props = {
  file: DocumentState;
  readonly: boolean;
  onChange: (patch: Partial<DocumentState>, selection: string) => void;
  register: (view: EditorView | null) => void;
};
export default function Editor(props: Props) {
  const container = useRef<HTMLDivElement>(null),
    live = useRef(props);
  live.current = props;
  const view = useRef<EditorView | null>(null),
    mode = useRef(new Compartment());
  useEffect(() => {
    const { file } = live.current;
    const lang = new Compartment();
    const eol = file.text.includes('\r\n') ? '\r\n' : '\n';
    const editor = new EditorView({
      parent: container.current!,
      doc: file.text,
      extensions: [
        basicSetup,
        lang.of([]),
        mode.current.of(modeOf(live.current.readonly)),
        EditorState.lineSeparator.of(eol),
        EditorView.contentAttributes.of({
          'aria-label': file.path,
          spellcheck: 'false',
          tabindex: '0',
        }),
        ...(document.documentElement.dataset.theme === 'dark' ? [oneDark] : []),
        EditorView.lineWrapping,
        EditorView.updateListener.of((u) => {
          if (!u.docChanged && !u.selectionSet) return;
          const { from, to, head } = u.state.selection.main;
          const patch: Partial<DocumentState> = {
            line: u.state.doc.lineAt(from).number,
            cursor: head,
          };
          if (u.docChanged) patch.text = u.state.sliceDoc();
          live.current.onChange(patch, u.state.sliceDoc(from, Math.min(to, from + 4000)));
        }),
      ],
    });
    view.current = editor;
    live.current.register(editor);
    const pos = Math.min(
      file.cursor ??
        editor.state.doc.line(Math.max(1, Math.min(editor.state.doc.lines, file.line))).from,
      editor.state.doc.length,
    );
    editor.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    void language(file.path)
      .then((ext) => {
        if (view.current === editor) editor.dispatch({ effects: lang.reconfigure(ext) });
      })
      .catch(() => {
        /* Plain text remains editable offline. */
      });
    return () => {
      view.current = null;
      live.current.register(null);
      editor.destroy();
    };
  }, []);
  useEffect(() => {
    view.current?.dispatch({
      effects: mode.current.reconfigure(modeOf(props.readonly)),
    });
  }, [props.readonly]);
  return <div className="studio-editor" ref={container} />;
}
