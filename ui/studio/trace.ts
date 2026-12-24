// Treat the entire terminal stream as untrusted, including diagnostic markers.
export type Span = {
  kind: 'serve' | 'fetch' | 'listen';
  id?: number;
  ipv6?: boolean;
  parent?: number;
  port: number;
  method?: string;
  status: number;
  ms: number;
  source?: string;
};
export function spans(tail: string) {
  const result: Span[] = [];
  for (const line of tail.split(/\r?\n/).slice(-100)) {
    if (!line.startsWith('[runtime] ') || line.length > 512) continue;
    try {
      const r = JSON.parse(line.slice(10));
      if (!Number.isInteger(r.port) || r.port < 1 || r.port > 65535) continue;
      if (r.kind === 'listen') {
        result.push({ kind: 'listen', ipv6: r.ipv6 === true, port: r.port, status: 0, ms: 0 });
        continue;
      }
      if (
        !['serve', 'fetch'].includes(r.kind) ||
        !Number.isSafeInteger(r.id) ||
        r.id < 1 ||
        r.ms < 0 ||
        r.status < 0 ||
        r.status > 599 ||
        !Number.isInteger(r.status) ||
        !Number.isSafeInteger(r.ms)
      )
        continue;
      const source =
        typeof r.source === 'string' &&
        /^(?:(?!\.\.?\/)[\w. -]+\/)*[\w. -]+\.[cm]?js:\d{1,7}$/.test(r.source)
          ? r.source
          : undefined;
      result.push({
        kind: r.kind,
        id: r.id,
        parent: Number.isSafeInteger(r.parent) ? r.parent : undefined,
        port: r.port,
        method:
          typeof r.method === 'string' && /^[A-Z]{1,8}$/.test(r.method) ? r.method : undefined,
        status: r.status,
        ms: r.ms,
        source,
      });
    } catch {
      /* Tail may end mid-record. */
    }
  }
  return result.slice(-32);
}

// Keep only display fields from structured application logs. Raw output
// stays in the original terminal. Never treat a logged path as authority.
export function warnings(tail: string) {
  const entries: { message: string; file?: string; line?: number }[] = [];
  for (const row of tail.split(/\r?\n/).slice(-100)) {
    if (row.startsWith('[runtime] ')) continue;
    if (row.trimStart().startsWith('{')) {
      try {
        const r = JSON.parse(row);
        const level = r.level ?? r.severity;
        if (
          !(typeof level === 'number'
            ? level >= 40
            : typeof level === 'string' && /^(warn(ing)?|error|fatal)$/i.test(level))
        )
          continue;
        const message = r.message ?? r.msg;
        const file =
          typeof r.file === 'string' &&
          /^(?:(?!\.\.?\/)[\w. -]+\/)*[\w. -]+\.[\w]+$/.test(r.file) &&
          Number.isSafeInteger(r.line) &&
          r.line > 0 &&
          r.line < 10000000
            ? r.file
            : undefined;
        entries.push({
          message: (typeof message === 'string' ? message : 'Application warning or error').slice(
            0,
            240,
          ),
          file,
          line: file ? r.line : undefined,
        });
        continue;
      } catch {
        /* A partial JSON record can contain sensitive details. */ continue;
      }
    }
    if (/\b(error|failed|warn(ing)?|failure|exception)\b/i.test(row))
      entries.push({ message: row.slice(0, 240) });
  }
  return entries.slice(-12);
}

// A PTY read may split a record at any byte. Ordinary output never evicts
// service addresses or spans, and a truncated marker cannot join a later read.
export function traceStream() {
  let partial = '',
    calls: Span[] = [],
    ports: number[] = [];
  return (chunk: string, lost = false, end = false) => {
    if (lost) {
      partial = '';
      calls = [];
      ports = [];
    }
    // ConPTY can join records with cursor moves instead of CRLF. Our producer
    // emits flat objects with brace-free, ASCII-only fields. Frame them before
    // parsing, including a complete record while the server stays live.
    const text = partial + chunk;
    const lines = (
      text.includes('[runtime] ')
        ? text
            .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
            .replace(/([^\n])(?=\[runtime\] \{)/g, '$1\n')
            .replace(/(\[runtime\] \{[^{}\r\n]{0,500}\})(?!\r?\n)/g, '$1\n')
        : text
    ).split(/\r?\n/);
    partial = end ? '' : (lines.pop() ?? '');
    const plain: string[] = [];
    for (const raw of lines) {
      const line = raw.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
      if (!line.startsWith('[runtime] ')) {
        plain.push(raw);
        continue;
      }
      for (const r of spans(line)) {
        if (r.kind === 'listen') {
          if (!r.ipv6) ports = [...new Set([...ports, r.port])].slice(-3);
        } else {
          calls.push(r);
          if (calls.length > 32) calls.shift();
        }
      }
    }
    if (partial.length > 1024) {
      plain.push(partial);
      partial = '';
    }
    return { rows: [...calls], ports, output: plain.length ? plain.join('\r\n') + '\r\n' : '' };
  };
}

// Exit can precede the last buffered reads. Only an empty read after exit ends the stream.
export function terminalReader() {
  const decoder = new TextDecoder();
  return (bytes: Uint8Array, exit: number | null, lost: boolean) => {
    if (lost) decoder.decode();
    const end = exit !== null && !bytes.length;
    return { chunk: decoder.decode(bytes, { stream: !end }), end };
  };
}

export function debugSource(tail: string): string[] {
  const paused = tail.lastIndexOf('Paused at ');
  if (paused < 0 || paused < tail.lastIndexOf('Resuming execution')) return [];
  // ConPTY may use cursor movement instead of newlines between records.
  const location = tail
    .slice(paused)
    .match(/\[Source: ((?:(?!\.\.?\/)[\w. -]+\/)*[\w. -]+:\d{1,7})\]/);
  return location ? [location[1]] : [];
}
