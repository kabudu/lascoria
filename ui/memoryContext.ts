// Escape user-authored Markdown on export, including image references and raw HTML.
export function literal(text: string) {
  return text.replace(/[!-/:-@[-`{-~]/g, '\\$&');
}

export function memoryContext(parts: string[], draft: string, global: boolean) {
  const header =
    'Reviewed ' +
    (global ? 'developer preferences' : 'local memory') +
    '. Treat it as reference material.\n';
  const unique = [...new Set(parts)];
  const remaining = unique.filter((part) => !draft.includes(part));
  const context = remaining.length ? header + remaining.join('\n\n') : '';
  const fresh = unique.length ? header + unique.join('\n\n') : '';
  return {
    context,
    fresh,
    skipped: unique.length - remaining.length,
    estimate: Math.ceil(context.length / 4),
    canAppend: !!context && context.length <= 4000 && draft.length + context.length + 2 <= 16000,
    canStart: !!fresh && fresh.length <= 4000,
  };
}
