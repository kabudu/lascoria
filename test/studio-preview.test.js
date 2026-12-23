import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { diagnostics } from '../src/studio-preview.js';

test('Studio limits diagnostics and discards request URLs, headers and console bodies', () => {
  const monitor = diagnostics();
  for (let i = 0; i < 100; i++)
    monitor.event({
      method: 'Network.responseReceived',
      params: { response: { status: 500, url: 'http://localhost:1234/secret' }, type: 'Fetch' },
    });
  monitor.event({
    method: 'Runtime.consoleAPICalled',
    params: { type: 'error', args: ['secret'] },
  });
  assert.equal(monitor.issues.length, 24);
  assert.doesNotMatch(JSON.stringify(monitor.issues), /secret/);
});
test(
  'Isolated Chrome renders two viewport sizes, picks without clicking, and rechecks on reload',
  { timeout: 45000, skip: process.env.LASCORIA_STUDIO_CHROME !== '1' },
  async (t) => {
    let requests = 0;
    const server = createServer((req, res) => {
      if (req.url !== '/') {
        res.writeHead(204);
        return res.end();
      }
      requests++;
      res.setHeader('Content-Type', 'text/html');
      // A high-entropy canvas exceeds the frame budget at quality 70.
      if (requests === 3)
        return res.end(`<body style="margin:0"><canvas width="1280" height="800"></canvas><script>
        const ctx=document.querySelector('canvas').getContext('2d'), data=ctx.createImageData(1280,800);
        let seed=13;
        for(let n=0;n<data.data.length;n+=4){
          seed=(Math.imul(seed,1664525)+1013904223)>>>0;
          data.data[n]=seed>>>24;data.data[n+1]=(seed>>>16)&255;data.data[n+2]=(seed>>>8)&255;data.data[n+3]=255;
        }
        ctx.putImageData(data,0,0);
      </script>`);
      res.end(
        '<body style="margin:0"><button data-source="app.ts:1" style="width:100%;height:100%" onclick="console.error(1)">Welcome</button><script>console.error("private fixture")</script>',
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const child = spawn(process.execPath, ['src/browser-preview-worker.js'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    t.after(() => child.stdin.end());
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    async function query(data) {
      child.stdin.write(JSON.stringify(data) + '\n');
      const result = JSON.parse((await lines.next()).value);
      assert.equal(result.error, undefined);
      assert.match(result.image, /^\/9j\//);
      assert.doesNotMatch(JSON.stringify(result.issues), /private fixture/);
      return result;
    }
    const first = await query({
      page: 'http://127.0.0.1:' + server.address().port + '/',
      studio: { width: 1280, height: 800 },
    });
    assert.equal(first.issues.length, 1);
    const second = await query({ width: 390, height: 844, x: 20, y: 20 });
    assert.equal(second.element.hint, 'app.ts:1');
    assert.equal(second.element.rect[2], 390);
    assert.equal(second.issues.length, 1);
    const after = await query({ width: 390, height: 844, reload: true, expected: 'Welcome' });
    assert.equal(after.check, true);
    assert.doesNotMatch(JSON.stringify(after), /Welcome/);
    const absent = await query({ width: 390, height: 844, expected: '");console.error(42);//' });
    assert.equal(absent.check, false);
    assert.equal(absent.issues.length, 1);
    assert.equal(requests, 2);
    const dense = await query({ width: 1280, height: 800, reload: true });
    assert.ok(dense.image.length > 100000 && dense.image.length <= 460000);
    child.stdin.end();
    await once(child, 'exit');
  },
);

test('Local request timing links failures without retaining private HTTP data', () => {
  const m = diagnostics();
  const event = (method, p) =>
    m.event({ method: 'Network.' + method, params: { type: 'Fetch', requestId: 'x', ...p } });
  const begin = {
    timestamp: 1,
    request: {
      url: 'http://localhost:3000/private?secret',
      method: 'GET',
      headers: { cookie: 'secret' },
    },
    initiator: {
      stack: { callFrames: [{ url: 'http://localhost:3000/main.js?secret', lineNumber: 1 }] },
    },
  };
  for (let n = 0; n < 65; n++) event('requestWillBeSent', begin);
  event('requestWillBeSent', { ...begin, redirectResponse: { status: 302 } });
  event('responseReceived', { response: { status: 503 } });
  event('loadingFinished', { timestamp: 1.12, encodedDataLength: 500 });
  assert.equal(m.requests.length, 32);
  assert.deepEqual(m.requests.at(-1), {
    id: 66,
    port: 3000,
    method: 'GET',
    type: 'Fetch',
    from: 65,
    source: 'main.js',
    line: 2,
    status: 503,
    ms: 120,
    bytes: 500,
    failed: false,
  });
  assert.equal(m.issues[0].request, 66);
  assert.doesNotMatch(JSON.stringify(m), /private|secret/);
  m.reset();
  event('requestWillBeSent', { ...begin, request: { url: 'https://example.org', method: 'POST' } });
  assert.equal(m.requests.length + m.issues.length, 0);
});
