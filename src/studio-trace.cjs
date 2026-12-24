// Explicit local Node launch. Observe HTTP diagnostics without patching the
// application's handlers, propagating headers or capturing bodies and paths.
const dc = require('node:diagnostics_channel');
const { AsyncLocalStorage } = require('node:async_hooks');
const { pathToFileURL, fileURLToPath } = require('node:url');
const { relative, isAbsolute } = require('node:path');
const { writeSync } = require('node:fs');
const active = new AsyncLocalStorage();
const outgoing = new WeakMap();
let sequence = 0,
  second = 0,
  count = 0;
function observe(name, cb) {
  dc.subscribe(name, (data) => {
    try {
      cb(data);
    } catch {
      /* Observability must never throw into the application. */
    }
  });
}
function port(n) {
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined;
}
function emit(row) {
  const now = Math.floor(performance.now() / 1000);
  if (second !== now) {
    second = now;
    count = 0;
  }
  if (++count > 32) return;
  try {
    writeSync(1, '\n[runtime] ' + JSON.stringify(row) + '\n');
  } catch {}
}
function source() {
  for (const { scriptName, lineNumber } of require('node:util').getCallSites(30)) {
    if (!scriptName.startsWith('file:') && !isAbsolute(scriptName)) continue;
    const path = relative(
      process.cwd(),
      scriptName.startsWith('file:') ? fileURLToPath(scriptName) : scriptName,
    ).replaceAll('\\', '/');
    if (
      !isAbsolute(path) &&
      !path.startsWith('..') &&
      !path.includes('node_modules/') &&
      path.length <= 180 &&
      /^[\w./ -]+\.[cm]?js$/.test(path)
    )
      return path + ':' + lineNumber;
  }
}
observe('tracing:net.server.listen:asyncEnd', ({ server }) => {
  const address = server.address();
  if (
    address &&
    ['127.0.0.1', '::1', 'localhost', '::', '0.0.0.0'].includes(address.address) &&
    port(address.port)
  )
    emit({ kind: 'listen', port: address.port, ipv6: address.address === '::1' });
});
observe('http.server.request.start', ({ request, response }) => {
  const id = ++sequence,
    start = performance.now(),
    local = port(request.socket.localPort);
  const context = { id, closed: false };
  active.enterWith(context);
  const method = /^(POST|GET|PUT|DELETE|PATCH|HEAD|OPTIONS)$/.test(request.method)
    ? request.method
    : 'Other';
  response.once('close', () => {
    context.closed = true;
    emit({
      kind: 'serve',
      id,
      port: local,
      method,
      status: response.writableFinished ? response.statusCode : 0,
      ms: Math.round(performance.now() - start),
    });
  });
});
observe('undici:request:create', ({ request }) => {
  const url = new URL(request.origin);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return;
  outgoing.set(request, {
    id: ++sequence,
    parent: active.getStore()?.closed ? undefined : active.getStore()?.id,
    port: port(Number(url.port || (url.protocol === 'https:' ? 443 : 80))),
    source: count < 32 || Math.floor(performance.now() / 1000) !== second ? source() : undefined,
    start: performance.now(),
  });
});
function finish({ request, response }) {
  const record = outgoing.get(request);
  if (!record) return;
  outgoing.delete(request);
  const { start, ...span } = record;
  emit({
    kind: 'fetch',
    ...span,
    status: response?.statusCode ?? 0,
    ms: Math.round(performance.now() - start),
  });
}
observe('undici:request:headers', finish);
observe('undici:request:error', finish);
const entry = process.argv[1];
process.argv = [process.execPath, entry];
void import(pathToFileURL(entry).href);
