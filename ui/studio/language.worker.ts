// A private TypeScript language service over just the open documents. No plugins,
// project config, filesystem, network or inherited workspace executables.
import ts from 'studio-typescript';
import lib from 'studio-typescript/lib/lib.es5.d.ts?raw';
import dom from 'studio-typescript/lib/lib.dom.d.ts?raw';
export type Analysis = {
  errors: { path: string; line: number; offset: number; message: string }[];
  suggestions: string[];
  definitions: { path: string; line: number; offset: number }[];
};
type Query = { files: { path: string; text: string }[]; path: string; cursor: number };
function inspect({ files, path, cursor }: Query): Analysis {
  const input = new Map(files.map((f) => ['/project/' + f.path, f.text.replace(/\r\n/g, '\n')]));
  const sources = new Map(input);
  sources.set('/lib.es5.d.ts', lib);
  sources.set('/lib.dom.d.ts', dom);
  const server = ts.createLanguageService({
    getCompilationSettings: () => ({
      allowJs: true,
      checkJs: true,
      noLib: true,
      skipLibCheck: true,
      jsx: ts.JsxEmit.Preserve,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    }),
    getDefaultLibFileName: () => '/lib.es5.d.ts',
    getScriptFileNames: () => Array.from(sources.keys()),
    getScriptVersion: () => '1',
    getScriptSnapshot: (n) =>
      sources.has(n) ? ts.ScriptSnapshot.fromString(sources.get(n)!) : undefined,
    getCurrentDirectory: () => '/project',
    fileExists: (n) => sources.has(n),
    readFile: (n) => sources.get(n),
  });
  const name = '/project/' + path;
  const location = (file: string, offset: number) => ({
    path: file.slice('/project/'.length),
    offset,
    line: server.getProgram()!.getSourceFile(file)!.getLineAndCharacterOfPosition(offset).line + 1,
  });
  try {
    const syntax = server.getSyntacticDiagnostics(name);
    const issues = syntax.length ? syntax : server.getSemanticDiagnostics(name);
    const prefix =
      input
        .get(name)!
        .slice(0, cursor)
        .match(/[\w$]+$/)?.[0] ?? '';
    return {
      errors: issues.slice(0, 20).map((d) => ({
        ...location(name, d.start ?? 0),
        message: ts.flattenDiagnosticMessageText(d.messageText, ' ').slice(0, 300),
      })),
      definitions: (server.getDefinitionAtPosition(name, cursor) ?? [])
        .filter((d) => input.has(d.fileName))
        .slice(0, 6)
        .map((d) => location(d.fileName, d.textSpan.start)),
      suggestions: (server.getCompletionsAtPosition(name, cursor, {})?.entries ?? [])
        .map((e) => e.name)
        .filter((s) => s.startsWith(prefix) && s !== prefix && s.length <= 120)
        .slice(0, 10),
    };
  } finally {
    server.dispose();
  }
}
self.onmessage = ({ data }: MessageEvent<Query>) => self.postMessage(inspect(data));
