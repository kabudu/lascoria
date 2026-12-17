import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const token = randomUUID();
const actionId = randomUUID();
const focusId = randomUUID();
const pageHtml = `<!doctype html><title>Lascoria preview fixture</title>
<main><h1>Local preview</h1><button type="button" id="check">Run check</button></main>
<script>document.querySelector('#check').onclick = function () {
  // Include synchronous page work followed by a delayed render.
  const render = performance.now() + 850;
  while (performance.now() < render) {}
  setTimeout(() => { this.textContent = 'Passed'; }, 1150);
  void fetch('/clicked', { method: 'POST' });
};</script>`;
let clickCount = 0;
let origin;
let client;
let thumbnail;
let focusReceipt;
let result;
let deliveryCount = 0;
let allowClick = false;
const server = createServer(async (request, response) => {
  try {
    if (request.url === '/preview' && request.method === 'GET') {
      // A slow first document must not inherit the short deadline used for interactive commands.
      await delay(2300);
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(pageHtml);
      return;
    }
    if (request.url === '/clicked' && request.method === 'POST') {
      clickCount++;
      response.writeHead(204).end();
      return;
    }
    if (request.url !== '/v1/exchange' || request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(404).end();
      return;
    }
    const input = JSON.parse(await new Response(request).text());
    if (input.kind === 'pair') {
      assert.equal(input.origin, origin);
      assert.equal(client, undefined);
      if (process.platform === 'win32') {
        assert.ok(Number.isInteger(input.browserPid) && input.browserPid > 0);
        process.kill(input.browserPid, 0);
      }
      client = input.client;
    } else {
      assert.equal(input.client, client);
      thumbnail = input.frame ?? thumbnail;
      focusReceipt = input.receipt ?? focusReceipt;
      result = input.checkReceipt ?? result;
    }
    const reply = {};
    if (thumbnail && !focusReceipt) reply.focus = focusId;
    if (allowClick) {
      deliveryCount++;
      // Reoffering the same action exercises replay protection.
      reply.check = {
        id: actionId,
        page: `${origin}/preview`,
        button: 'Run check',
        expected: 'Passed',
        expiresAtMillis: Date.now() + 4000,
      };
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
  } catch (error) {
    console.error(error);
    response.writeHead(400).end();
  }
});

server.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address();
origin = `http://127.0.0.1:${port}`;
// On the controlled synthetic runner only, keep the browser's launch diagnostics.
const traceLaunch = `import subprocess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const spawnBrowser = subprocess.spawn;
subprocess.spawn = (file, args, options) =>
  spawnBrowser(file, args, { ...options, stdio: options.stdio.map((entry, index) =>
    index === 2 ? 'inherit' : entry) });
syncBuiltinESMExports();`;
// The first browser never answers discovery. No site request or click
// may reach it, and a replacement must still complete exactly one click.
const stallDiscovery = `import subprocess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
const spawnBrowser = subprocess.spawn;
let first=true;
subprocess.spawn=(file,args,options)=>{
  if(!first)return spawnBrowser(file,args,options);
  first=false;
  return spawnBrowser(process.execPath,['-e','setInterval(()=>{}, 1000)'],options);
};
syncBuiltinESMExports();`;
const diagnostics = process.env.CI
  ? ['--import', `data:text/javascript,${encodeURIComponent(traceLaunch)}`]
  : [];
if (process.argv.includes('--stall-discovery'))
  diagnostics.push('--import', 'data:text/javascript,' + encodeURIComponent(stallDiscovery));
const worker = spawn(
  process.execPath,
  [...diagnostics, fileURLToPath(new URL('../src/browser-preview-worker.js', import.meta.url))],
  { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true },
);
const exited = once(worker, 'exit');
const deadline = Date.now() + 50000;
async function until(predicate, condition) {
  while (!predicate()) {
    assert.equal(worker.exitCode, null, `Preview worker exited before ${condition}`);
    assert.ok(Date.now() < deadline, `Timed out waiting for ${condition}`);
    await delay(100);
  }
}

try {
  worker.stdin.write(JSON.stringify({ port, token, page: `${origin}/preview` }) + '\n');
  await until(() => focusReceipt, 'pairing, thumbnail and focus receipt');
  assert.match(client, /^[a-f\d-]{36}$/i);
  assert.match(thumbnail, /^\/9j\//);
  assert.ok(thumbnail.length <= 96 * 1024);
  assert.deepEqual(focusReceipt, { id: focusId, focused: true });
  assert.equal(clickCount, 0, 'the page cannot be clicked before approval');
  allowClick = true;
  await until(() => result, 'the approved action result');
  await until(() => clickCount, 'the page click receipt');
  assert.deepEqual(result, { id: actionId, outcome: 'matched' });
  await until(() => deliveryCount >= 3, 'reoffers of the same action');
  assert.equal(clickCount, 1);
  console.log(
    `Dedicated preview passed on ${process.platform}: paired, thumbnail, focus, one approved click.`,
  );
} finally {
  worker.stdin.end();
  await Promise.race([exited, delay(8000, undefined, { ref: false })]);
  if (worker.exitCode === null) worker.kill();
  server.closeAllConnections();
  server.close();
}
