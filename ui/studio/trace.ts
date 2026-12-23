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
