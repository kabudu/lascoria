import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

// Runs in a fresh isolated world without access to Lascoria. Locations are
// untrusted hints. The desktop reopens only validated, project-relative files.
function pick(x, y) {
  const node = document.elementFromPoint(x, y);
  if (!node) return null;
  const source = node.closest('[data-lascoria-source],[data-source]');
  const hint = source?.getAttribute('data-lascoria-source') ?? source?.getAttribute('data-source');
  const r = node.getBoundingClientRect();
  return {
    tag: node.localName.slice(0, 64),
    hint: hint?.slice(0, 512),
    rect: [r.x, r.y, r.width, r.height].map(Math.round),
  };
}

export function diagnostics() {
  const issues = [];
  const requests = [];
  const pending = new Map();
  let sequence = 0;
  function reset() {
    pending.clear();
    requests.length = issues.length = 0;
  }
  function record(method, p) {
    const id = p.requestId;
    if (!id) return;
    if (method === 'Network.requestWillBeSent') {
      const prior = pending.get(id);
      pending.delete(id);
      if (prior && p.redirectResponse) {
        prior.row.status = p.redirectResponse.status;
        prior.row.ms = Math.max(0, Math.round((p.timestamp - prior.start) * 1000));
      }
      if (!['Fetch', 'XHR', 'Document'].includes(p.type)) return;
      let url;
      try {
        url = new URL(p.request.url);
      } catch {
        return;
      }
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      )
        return;
      const origin = p.initiator?.stack?.callFrames?.[0];
      const row = {
        id: ++sequence,
        port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
        method: /^(GET|HEAD|OPTIONS|POST|PUT|DELETE|PATCH)$/.test(p.request.method)
          ? p.request.method
          : 'Other',
        type: p.type,
        from: prior?.row.id,
        line: origin?.lineNumber >= 0 ? origin.lineNumber + 1 : undefined,
      };
      // Project-relative script hint only. Never include request paths or parameters.
      if (origin?.url?.startsWith(url.origin + '/')) {
        const path = origin.url.slice(url.origin.length + 1).split(/[?#]/, 1)[0];
        if (/^(?:[\w-]+\/)*[\w.-]+\.[cm]?[jt]sx?$/.test(path.slice(0, 160)) && path.length <= 160)
          row.source = path;
      }
      requests.push(row);
      if (requests.length > 32) requests.shift();
      if (pending.size >= 32) pending.delete(pending.keys().next().value);
      pending.set(id, { row, start: p.timestamp });
    } else {
      const entry = pending.get(id);
      if (!entry) return;
      if (method === 'Network.responseReceived') entry.row.status = p.response.status;
      else if (method === 'Network.loadingFailed' || method === 'Network.loadingFinished') {
        entry.row.ms = Math.max(0, Math.round((p.timestamp - entry.start) * 1000));
        entry.row.failed = method === 'Network.loadingFailed';
        if (!entry.row.failed) entry.row.bytes = p.encodedDataLength;
        pending.delete(id);
      }
      return entry.row.id;
    }
  }
  function event({ method, params }) {
    const request = record(method, params);
    let label;
    if (method === 'Runtime.exceptionThrown') label = 'Uncaught exception';
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') label = 'Console error';
    if (method === 'Network.loadingFailed') label = 'Request failed';
    if (method === 'Network.responseReceived' && params.response.status >= 400)
      label = 'HTTP ' + params.response.status + ' · ' + params.type;
    if (!label) return;
    const frame = (params.exceptionDetails ?? params).stackTrace?.callFrames?.[0];
    // No messages, URLs, query strings, payloads or stacks enter the desktop.
    issues.push({
      label,
      request,
      line: frame?.lineNumber >= 0 ? frame.lineNumber + 1 : undefined,
    });
    if (issues.length > 24) issues.shift();
  }
  return { issues, event, requests, reset };
}

export async function studioPreview({
  input,
  send,
  settings,
  frameId,
  page,
  targetPage,
  lifetime,
  monitor,
}) {
  const { issues, requests } = monitor;
  let request = settings;
  while (!lifetime.aborted) {
    const { width, height, x, y } = request;
    if (
      ![
        [1280, 800],
        [768, 1024],
        [390, 844],
      ].some(([w, h]) => w === width && h === height)
    )
      throw Error('Unsupported preview size.');
    if ((await targetPage()) !== page) throw Error('The preview changed address.');
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    if (request.reload) {
      monitor.reset();
      await send('Page.reload', { ignoreCache: true });
      await delay(450);
    }
    if (request === settings) await delay(300);
    if ((await targetPage()) !== page) throw Error('The preview changed address.');
    let element;
    if (Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < width && y < height) {
      const { executionContextId: contextId } = await send('Page.createIsolatedWorld', {
        frameId,
        worldName: 'studio-pick',
      });
      if ((await targetPage()) !== page) throw Error('The preview changed address.');
      const { result } = await send('Runtime.evaluate', {
        contextId,
        expression: '(' + pick.toString() + ')(' + x + ',' + y + ')',
        returnByValue: true,
      });
      element = result?.value;
    }
    if ((await targetPage()) !== page) throw Error('The preview changed address.');
    let check;
    if (
      typeof request.expected === 'string' &&
      request.expected.trim() &&
      request.expected.length <= 200
    ) {
      const { executionContextId: contextId } = await send('Page.createIsolatedWorld', {
        frameId,
        worldName: 'studio-check',
      });
      // Only the comparison result is returned. Never collect page text or pass it to Muse.
      const { result } = await send(
        'Runtime.evaluate',
        {
          contextId,
          expression:
            'document.readyState==="complete" && document.body ? document.body.innerText.includes(' +
            JSON.stringify(request.expected) +
            ') : null',
          returnByValue: true,
          timeout: 1000,
        },
        2000,
      );
      check = typeof result?.value === 'boolean' ? result.value : null;
      if ((await targetPage()) !== page) throw Error('The preview changed address.');
    }
    const capture = (quality) =>
      send(
        'Page.captureScreenshot',
        { format: 'jpeg', quality, captureBeyondViewport: false },
        4000,
      );
    let quality = 70;
    let { data } = await capture(quality);
    if (data.length > 460000 && (await targetPage()) === page) {
      quality = 30;
      ({ data } = await capture(quality));
    }
    if (data.length > 460000 || (await targetPage()) !== page)
      throw Error('Cannot capture this preview.');
    process.stdout.write(
      JSON.stringify({ image: data, quality, width, height, element, issues, requests, check }) +
        '\n',
    );
    const [line] = await once(input, 'line', {
      signal: AbortSignal.any([lifetime, AbortSignal.timeout(30000)]),
    });
    request = JSON.parse(line);
  }
}
