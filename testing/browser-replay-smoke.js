import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

async function serve(listener) {
  const server = createServer(listener);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

let outsideRequests = 0;
const outside = await serve((_request, response) => {
  outsideRequests++;
  response.end('');
});
outside.server.on('upgrade', (_request, socket) => {
  outsideRequests++;
  socket.destroy();
});

const preview = await serve(async (request, response) => {
  const path = request.url;
  if (path === '/boot.js') {
    await delay(400);
    response.setHeader('content-type', 'text/javascript');
    response.end(`document.addEventListener('DOMContentLoaded', () => {
      const button = document.querySelector('#go');
      setTimeout(() => { button.disabled = false; }, 200);
      if (location.pathname === '/already') document.querySelector('#result').textContent = 'Saved';
      button.onclick = () => {
        for (let index = 0; index < 12; index++) {
          const controller = new AbortController();
          void fetch('/image-abort-' + index, { signal: controller.signal }).catch(() => {});
          setTimeout(() => controller.abort(), 0);
        }
        window.open(${JSON.stringify(outside.origin)}, '_blank');
        const frame = document.createElement('iframe');
        frame.src = ${JSON.stringify(outside.origin)};
        document.body.append(frame);
        void fetch(${JSON.stringify(outside.origin)}).catch(() => {});
        new WebSocket(${JSON.stringify(outside.origin.replace('http:', 'ws:'))});
        new Worker('/worker.js');
        setTimeout(() => { document.querySelector('#result').textContent = 'Saved'; }, 200);
      };
    });`);
    return;
  }
  if (path === '/worker.js') {
    response.setHeader('content-type', 'text/javascript');
    response.end(`void fetch(${JSON.stringify(outside.origin)}).catch(() => {});`);
    return;
  }
  if (path.startsWith('/image-')) {
    await delay(30);
    response.statusCode = 204;
    response.end();
    return;
  }
  response.setHeader('content-type', 'text/html');
  response.end(`<!doctype html>
    <head><script src="/boot.js"></script></head>
    <body><button type="button" id="go" disabled>Save</button><p id="result"></p>
    ${Array.from({ length: 48 }, (_, index) => `<img src="/image-${index}">`).join('')}
    </body>`);
});

async function replay(path) {
  const script = fileURLToPath(new URL('../src/browser-preview-worker.js', import.meta.url));
  const worker = spawn(process.execPath, [script], {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  });
  const chunks = [];
  worker.stdout.on('data', (chunk) => chunks.push(chunk));
  const done = once(worker, 'close');
  const timer = setTimeout(() => worker.kill(), 30000);
  try {
    worker.stdin.write(
      JSON.stringify({
        page: preview.origin + path,
        replay: { steps: ['Save'], expected: 'Saved' },
      }) + '\n',
    );
    const [code] = await done;
    const result = JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(code, 0, result.error);
    return result.replay;
  } finally {
    clearTimeout(timer);
    worker.stdin.end();
  }
}

try {
  assert.deepEqual(await replay('/delayed'), { outcome: 'passed', completed: 1 });
  assert.deepEqual(await replay('/already'), {
    outcome: 'blocked',
    completed: 0,
    reason: 'resultAlreadyVisible',
  });
  assert.equal(outsideRequests, 0, 'a replay may not reach a second local origin');
  console.log(
    'Clean browser replay passed delayed page, request burst and cross-origin isolation.',
  );
} finally {
  for (const { server } of [preview, outside]) {
    server.close();
    server.closeAllConnections();
  }
}
