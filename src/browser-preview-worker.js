import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { recordButtons } from './browser-preview-recording.js';
import { replayButtons } from './browser-preview-replay.js';
import { diagnostics, studioPreview } from './studio-preview.js';
import { serveSnapshot } from './browser-preview-snapshot.js';

async function findBrowser() {
  const candidates =
    process.platform === 'darwin'
      ? ['/Applications', join(process.env.HOME ?? '/nonexistent', 'Applications')].flatMap((dir) =>
          ['Google Chrome', 'Microsoft Edge', 'Chromium'].map((name) =>
            join(dir, `${name}.app/Contents/MacOS/${name}`),
          ),
        )
      : process.platform === 'win32'
        ? [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
            .filter(Boolean)
            .flatMap((dir) =>
              ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'].map(
                (path) => join(dir, path),
              ),
            )
        : ['/usr/bin', '/usr/local/bin'].flatMap((dir) =>
            [
              'google-chrome-stable',
              'google-chrome',
              'microsoft-edge-stable',
              'chromium',
              'chromium-browser',
            ].map((name) => join(dir, name)),
          );
  for (const path of candidates) {
    if (
      await access(path).then(
        () => true,
        () => false,
      )
    )
      return path;
  }
  throw new Error('Install Chrome, Edge or Chromium to open a Lascoria preview.');
}

// This function runs in an isolated world in the linked tab's top-level
// document. It accepts labels only and never returns page text to the host.
async function verifyButton(page, buttonLabel, expectedText, expiresAtMillis) {
  const normal = (value) => value.trim().replace(/\s+/g, ' ');
  const visible = (element) =>
    element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    element.getClientRects().length > 0;
  const pageMatches = () => location.href === page;
  function scan() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    let element;
    let button;
    let found = false;
    for (let count = 0; (element = walker.nextNode()); count++) {
      if (count >= 2048) return null;
      if (['SCRIPT', 'STYLE', 'TEMPLATE'].includes(element.tagName) || !visible(element)) continue;
      if (element.tagName === 'BUTTON') {
        if (normal(element.textContent) === buttonLabel) {
          if (
            button ||
            element.disabled ||
            (element.type !== 'button' && (element.type !== 'submit' || element.form))
          )
            return null;
          button = element;
        }
      }
      if (element.childElementCount === 0 && normal(element.textContent) === expectedText) {
        found = true;
      }
    }
    return { button, found };
  }
  if (!pageMatches() || !document.body) return 'unavailable';
  const before = scan();
  if (!before?.button || before.found || Date.now() >= expiresAtMillis) return 'unavailable';
  before.button.click();
  for (let attempt = 0; attempt <= 12; attempt++) {
    if (!pageMatches()) return 'unavailable';
    if (scan()?.found) return 'matched';
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return 'notMatched';
}
class PreviewRequestGone extends Error {}
class DiscoveryTimeout extends Error {}

function browserPipe(process, onEvent) {
  const socket = process.stdio[3];
  const pending = new Map();
  // A dense JPEG can exceed the normal pipe limit before Studio can retry
  // at lower quality. Only our outstanding capture replies get extra room.
  const captures = new Set();
  let nextId = 0;
  let buffer = '';
  let failed = false;
  function close() {
    if (failed) return;
    failed = true;
    for (const finish of pending.values()) finish({ error: true });
    socket.destroy();
    process.stdio[4].destroy();
  }
  process.once('error', close);
  process.once('exit', close);
  socket.on('error', close);
  process.stdio[4]
    .once('error', close)
    .once('end', close)
    .setEncoding('utf8')
    .on('data', (text) => {
      if (failed) return;
      buffer += text;
      let end;
      while ((end = buffer.indexOf('\0')) !== -1) {
        try {
          if (end > 1536 * 1024) return close();
          const message = JSON.parse(buffer.slice(0, end));
          if (end > 512 * 1024 && !captures.has(message.id)) return close();
          if (message.id) pending.get(message.id)?.(message);
          else onEvent(message);
        } catch {
          close();
          return;
        }
        buffer = buffer.slice(end + 1);
      }
      if (buffer.length > (captures.size ? 1536 : 512) * 1024) close();
    });
  return (method, params = {}, sessionId, timeout = 1800) =>
    new Promise((resolve, reject) => {
      if (failed) return reject(new Error('The preview browser closed.'));
      if (pending.size >= 32) {
        close();
        return reject(new Error('The preview browser exceeded its request budget.'));
      }
      const id = ++nextId;
      if (method === 'Page.captureScreenshot') captures.add(id);
      const timer = setTimeout(() => finish({ timedOut: true }), timeout);
      function finish(message) {
        clearTimeout(timer);
        pending.delete(id);
        captures.delete(id);
        if (message.timedOut && method === 'Target.getTargets')
          reject(new DiscoveryTimeout('The preview browser timed out during Target.getTargets.'));
        else if (message.timedOut)
          reject(new Error(`The preview browser timed out during ${method}.`));
        else if (
          method.startsWith('Fetch.') &&
          /^Invalid InterceptionId\.?$/i.test(message.error?.message ?? '')
        )
          reject(new PreviewRequestGone());
        else if (message.error)
          reject(new Error(`The preview browser could not complete ${method}.`));
        else resolve(message.result);
      }
      pending.set(id, finish);
      socket.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
}

// The browser uses this sink for every destination except the exact approved preview
// origin. Chromium's usual implicit loopback exceptions are disabled, including in
// popup, iframe and worker targets that are outside the attached CDP session.
async function denyProxy() {
  const server = createServer((socket) => {
    socket.on('error', () => {});
    socket.unref();
    socket.setTimeout(1000, () => socket.destroy());
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  server.maxConnections = 8;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  server.unref();
  return server;
}

async function run(
  { port, token, page, replay, studio, snapshotToken, proxy },
  lifetime,
  retry = false,
) {
  const target = new URL(page);
  if (
    !['http:', 'https:'].includes(target.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
    target.username ||
    target.password ||
    target.search ||
    target.port === '0'
  )
    throw new Error('Choose a local preview without credentials or query parameters.');
  page = target.href;
  const origin = target.origin;
  const targetPort = target.port || (target.protocol === 'https:' ? '443' : '80');
  const bypass = `${target.protocol}//${target.hostname}:${targetPort}`;
  const browser = await findBrowser();
  const profile = await mkdtemp(
    join(process.env.LASCORIA_PREVIEW_TEMP || tmpdir(), 'lascoria-preview-'),
  );
  const child = spawn(
    browser,
    [
      '--remote-debugging-pipe',
      ...(replay || studio
        ? [
            '--headless',
            `--proxy-server=http://127.0.0.1:${proxy}`,
            `--proxy-bypass-list=<-loopback>;${bypass}`,
            '--disable-quic',
            '--dns-prefetch-disable',
            '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
          ]
        : []),
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-sync',
      '--use-mock-keychain',
      '--password-store=basic',
      '--disable-extensions',
      '--window-size=1060,740',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  );
  const closed = new Promise((resolve) => {
    child.once('close', resolve);
    child.once('error', resolve);
  });
  let sessionId;
  let frameId;
  let navigations = 0;
  const loaded = new Set();
  const queue = [];
  let inFlight = 0;
  let requestCount = 0;
  function drain() {
    while (inFlight < 8 && queue.length) {
      const [method, params] = queue.shift();
      inFlight++;
      void cdp(method, params, sessionId)
        .catch((error) => {
          if (!(error instanceof PreviewRequestGone)) child.kill();
        })
        .finally(() => {
          inFlight--;
          drain();
        });
    }
  }
  const monitor = diagnostics();
  const cdp = browserPipe(child, (event) => {
    if (event.sessionId !== sessionId) return;
    if (studio) monitor.event(event);
    if (
      replay &&
      event.method === 'Page.lifecycleEvent' &&
      event.params.name === 'DOMContentLoaded' &&
      loaded.size < 64
    ) {
      loaded.add(event.params.loaderId);
    }
    if (event.method === 'Fetch.requestPaused') {
      if (queue.length >= 128 || (replay && ++requestCount > 256)) {
        child.kill();
        return;
      }
      const { requestId, request } = event.params;
      const allowed = URL.canParse(request.url) && new URL(request.url).origin === origin;
      queue.push([
        allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest',
        allowed
          ? {
              requestId,
              ...(snapshotToken
                ? {
                    headers: [
                      ...Object.entries(request.headers)
                        .filter(([name]) => name.toLowerCase() !== 'x-lascoria-preview')
                        .map(([name, value]) => ({ name, value })),
                      { name: 'X-Lascoria-Preview', value: snapshotToken },
                    ],
                  }
                : {}),
            }
          : { requestId, errorReason: 'BlockedByClient' },
      ]);
      drain();
    }
    if (
      (event.method === 'Page.frameNavigated' && !event.params.frame.parentId) ||
      (event.method === 'Page.navigatedWithinDocument' && event.params.frameId === frameId)
    ) {
      navigations++;
    }
  });
  const send = (method, params, timeout) => cdp(method, params, sessionId, timeout);
  const client = randomUUID();
  const exchange = async (message) => {
    const response = await fetch(`http://127.0.0.1:${port}/v1/exchange`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...message, client }),
      signal: AbortSignal.any([lifetime, AbortSignal.timeout(1700)]),
    });
    if (!response.ok) throw new Error('The Lascoria preview ended.');
    return response.json();
  };
  const cancel = () => child.kill();
  if (lifetime.aborted) cancel();
  else lifetime.addEventListener('abort', cancel, { once: true });
  try {
    const { targetInfos } = await cdp(
      'Target.getTargets',
      {},
      undefined,
      replay ? 6500 : retry ? 18000 : 12000,
    );
    const targetId = targetInfos.find(
      (target) => target.type === 'page' && target.url === 'about:blank',
    )?.targetId;
    if (!targetId) throw new Error('The preview window did not open.');
    ({ sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true }));
    await send('Page.enable');
    if (studio) {
      await send('Network.enable', { maxTotalBufferSize: 65536, maxResourceBufferSize: 4096 });
      await send('Runtime.enable');
    }
    if (replay) await send('Page.setLifecycleEventsEnabled', { enabled: true });
    await send('Page.setDownloadBehavior', { behavior: 'deny' });
    await send('Fetch.enable', {
      patterns: [replay || studio ? {} : { resourceType: 'Document' }],
    });
    // A cold renderer and local dev server can need longer for the initial document to commit.
    const navigation = await send('Page.navigate', { url: page }, 8000);
    frameId = navigation.frameId;
    if (navigation.errorText) throw new Error('The preview address could not be opened.');
    async function targetPage() {
      const { targetInfo } = await cdp('Target.getTargetInfo', { targetId });
      return targetInfo.url;
    }
    const opening = Date.now() + 4500;
    while ((await targetPage()) !== page) {
      if (lifetime.aborted || Date.now() >= opening)
        throw new Error('The preview address changed or did not load.');
      await delay(100);
    }
    if (studio)
      return await studioPreview({
        input,
        send,
        settings: studio,
        frameId,
        page,
        targetPage,
        lifetime,
        issues: monitor.issues,
      });
    if (replay) {
      const revision = navigations;
      const readyBy = Date.now() + 6000;
      while (!loaded.has(navigation.loaderId)) {
        if (lifetime.aborted || revision !== navigations || Date.now() >= readyBy)
          throw new Error('The preview did not finish loading before replay.');
        await delay(50);
      }
      const { executionContextId: contextId } = await send('Page.createIsolatedWorld', {
        frameId,
        worldName: 'lascoria-preview-replay',
      });
      if (lifetime.aborted || revision !== navigations)
        throw new Error('The preview changed before replay.');
      const parameters = { page, ...replay, expiresAtMillis: Date.now() + 14_000 };
      const { result } = await send(
        'Runtime.evaluate',
        {
          contextId,
          expression: `(${replayButtons.toString()})(${JSON.stringify(parameters)})`,
          awaitPromise: true,
          returnByValue: true,
        },
        15_000,
      );
      if (!result?.value || lifetime.aborted || revision !== navigations)
        throw new Error('The preview changed during replay.');
      return result.value;
    }
    await exchange({
      kind: 'pair',
      origin,
      ...(['win32', 'darwin'].includes(process.platform) ? { browserPid: child.pid } : {}),
    });
    async function captureThumbnail() {
      const { cssVisualViewport: viewport } = await send('Page.getLayoutMetrics');
      const { clientWidth: width, clientHeight: height } = viewport;
      if (width <= 0 || height <= 0) return undefined;
      const { data } = await send(
        'Page.captureScreenshot',
        {
          format: 'jpeg',
          quality: 48,
          captureBeyondViewport: false,
          clip: {
            x: viewport.pageX,
            y: viewport.pageY,
            width,
            height,
            scale: Math.min(1, 480 / width, 270 / height),
          },
        },
        8000,
      );
      return data?.length <= 96 * 1024 ? data : undefined;
    }

    let receipt;
    let checkReceipt;
    let checked = false;
    let recordReceipt;
    let recorder;
    let frame;
    let capturing = false;
    while (!lifetime.aborted) {
      const revision = navigations;
      if ((await targetPage()) !== page) break;
      const ready = frame?.revision === revision ? frame.data : undefined;
      frame = undefined;
      // A slow compositor must not stall focus, approval or the link heartbeat.
      if (!capturing) {
        capturing = true;
        void captureThumbnail()
          .then((data) => {
            if (data && navigations === revision) frame = { revision, data };
          })
          .catch(() => {})
          .finally(() => {
            capturing = false;
          });
      }
      const { focus, check, record } = await exchange({
        kind: 'update',
        frame: ready,
        receipt,
        checkReceipt,
        recording: recordReceipt,
      });
      recordReceipt = undefined;
      receipt = undefined;
      checkReceipt = undefined;
      if (record || recorder) {
        try {
          if (recorder && (recorder.id !== record?.id || recorder.revision !== navigations)) {
            await send('Runtime.evaluate', {
              contextId: recorder.context,
              expression: `(${recordButtons.toString()})(${JSON.stringify({ page, id: null })})`,
            }).catch(() => {});
            if (recorder.id === record?.id) {
              recordReceipt = { id: record.id, phase: 'interrupted', steps: [] };
            }
            recorder = undefined;
          }
          if (record && !recordReceipt) {
            if (!recorder) {
              const { executionContextId: context } = await send('Page.createIsolatedWorld', {
                frameId,
                worldName: 'lascoria-preview-recorder',
              });
              recorder = { id: record.id, revision, context };
            }
            if (recorder.revision !== navigations) throw new Error('Preview changed');
            const args = JSON.stringify({ page, id: record.id, finish: record.finish });
            const { result } = await send('Runtime.evaluate', {
              contextId: recorder.context,
              expression: `(${recordButtons.toString()})(${args})`,
              returnByValue: true,
            });
            if (!result?.value || recorder.revision !== navigations) {
              throw new Error('Recording interrupted');
            }
            recordReceipt = { id: record.id, ...result.value };
          }
        } catch {
          if (record) recordReceipt = { id: record.id, phase: 'interrupted', steps: [] };
        }
      }
      if (focus) {
        const focused = await cdp('Target.activateTarget', { targetId }).then(
          () =>
            send('Page.bringToFront').then(
              () => true,
              () => false,
            ),
          () => false,
        );
        receipt = { id: focus, focused };
      }
      if (check && !checked) {
        checked = true;
        let outcome = 'unavailable';
        try {
          if (check.page === page && (await targetPage()) === page && !lifetime.aborted) {
            const { executionContextId } = await send('Page.createIsolatedWorld', {
              frameId,
              worldName: 'lascoria-preview',
            });
            const parameters = [check.page, check.button, check.expected, check.expiresAtMillis];
            // The click handler and DOM polling run inside this one evaluation.
            // Leave room for the worker to deliver its receipt within the five-second lease.
            const { result } = await send(
              'Runtime.evaluate',
              {
                contextId: executionContextId,
                expression: `(${verifyButton.toString()})(...${JSON.stringify(parameters)})`,
                awaitPromise: true,
                returnByValue: true,
              },
              3500,
            );
            if (['matched', 'notMatched'].includes(result?.value)) outcome = result.value;
          }
        } catch {
          // Unknown delivery is a result. Never replay a click.
        }
        checkReceipt = { id: check.id, outcome };
      }
      if (!receipt && !checkReceipt) await delay(650);
    }
  } finally {
    lifetime.removeEventListener('abort', cancel);
    if (!lifetime.aborted) await cdp('Browser.close', {}, undefined, 700).catch(() => {});
    child.kill();
    const stopped = await Promise.race([
      closed.then(() => true),
      delay(1000, false, { ref: false }),
    ]);
    if (!stopped) {
      child.kill('SIGKILL');
      const exited = await Promise.race([
        closed.then(() => true),
        delay(700, false, { ref: false }),
      ]);
      if (!exited) throw new Error('The preview browser did not close.');
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }).catch(
      () => {},
    );
  }
}

async function launch(message, lifetime) {
  if (message.snapshot && !message.replay) throw new Error('A saved preview requires a replay.');
  const proxy = message.replay || message.studio ? await denyProxy() : undefined;
  let server;
  try {
    const proxyPort = proxy?.address().port;
    if (!message.snapshot) {
      const options = { ...message, proxy: proxyPort };
      try {
        return await run(options, lifetime);
      } catch (error) {
        // Only the initial blank browser can be replaced. Its process has
        // closed and no URL, session exchange, or user action was dispatched.
        if (!(error instanceof DiscoveryTimeout) || lifetime.aborted || message.replay) throw error;
        return await run(options, lifetime, true);
      }
    }
    server = await serveSnapshot(message.snapshot.assets);
    const page = new URL(message.snapshot.path, `${server.origin}/`);
    if (page.origin !== server.origin)
      throw new Error('The committed preview path changed origin.');
    return await run(
      { page: page.href, replay: message.replay, snapshotToken: server.token, proxy: proxyPort },
      lifetime,
    );
  } finally {
    server?.close();
    proxy?.close();
  }
}

const lifetime = new AbortController();
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.once('close', () => lifetime.abort());
input.once('line', (line) => {
  void Promise.resolve()
    .then(() => launch(JSON.parse(line), lifetime.signal))
    .then((replay) => {
      if (replay) process.stdout.write(JSON.stringify({ replay }) + '\n');
    })
    .catch((error) => {
      process.stdout.write(JSON.stringify({ error: error.message }) + '\n');
      process.exitCode = 1;
    })
    .finally(() => input.close());
});
