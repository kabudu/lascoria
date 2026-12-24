import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, mkdtemp, realpath, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
test(
  'local debugger breaks, inspects, steps and resumes without exposing a port',
  { timeout: 15000 },
  async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-debug-')));
    const entry = join(root, 'fixture.cjs');
    await writeFile(
      join(root, 'price helper.cjs'),
      'module.exports = function price(n){return n+1}',
    );
    await writeFile(
      entry,
      'function test(n,token){\n const a=n*2;\n price(a);\n }\nconst price=require("./price helper.cjs");test(12,445566)',
    );
    const child = spawn(
      process.execPath,
      ['-e', await readFile('src/studio-debug.cjs', 'utf8'), entry, '2'],
      { cwd: root },
    );
    t.after(async () => {
      child.kill();
      await rm(root, { recursive: true, force: true });
    });
    let output = '',
      steps = 0;
    child.stderr.on('data', (d) => {
      output += d;
    });
    child.stdout.on('data', (d) => {
      output += d;
      if (output.split('Ready to step').length > steps + 1)
        child.stdin.write(['next\n', 'into\n'][steps++] ?? 'resume\n');
    });
    const [code] = await once(child, 'close');
    assert.equal(code, 0, output);
    assert.match(output, /fixture\.cjs:2/);
    assert.match(output, /line 2[\s\S]*n = 12[\s\S]*line 3[\s\S]*a = 24/, output);
    const { debugSource } = await import('../ui/studio/trace.ts');
    const paused = output.slice(0, output.lastIndexOf('Ready to step'));
    assert.deepEqual(debugSource(paused), ['price helper.cjs:1'], output);
    assert.deepEqual(debugSource(paused + 'Paused at internal · line 2\nother.js:4\n'), []);
    assert.deepEqual(debugSource(output), []);
    assert.doesNotMatch(output, /445566|Debugger listening/);
  },
);

test('trace output survives split reads and noisy servers without mixing commands and logs', async () => {
  const { traceStream, warnings } = await import('../ui/studio/trace.ts');
  const read = traceStream();
  read('[runtime] {"kind":"listen","port":4555}\r\n[runt');
  const sample = read(
    'ime] {"kind":"serve","port":4555,"status":503,"ms":20,"id":1}\n' + 'progress\n'.repeat(5000),
  );
  assert.equal(sample.rows[0].status, 503);
  assert.deepEqual(sample.ports, [4555]);
  assert.doesNotMatch(sample.output, /runtime/);
  assert.equal(read('', true).rows.length, 0);
  assert.deepEqual(read('').ports, []);
  assert.equal(
    warnings('{"level":"error","file":"../x.js","line":1,"msg":"Failed"}')[0].file,
    undefined,
  );
});

test('exit drains split UTF-8 and telemetry before flushing a final record', async () => {
  const { terminalReader, traceStream } = await import('../ui/studio/trace.ts');
  const decode = terminalReader();
  const stream = traceStream();
  const chunk = Buffer.from('x'.repeat(32767) + '€\n[runtime] {"kind":"listen","port":4555}');
  let output = '';
  for (const bytes of [
    chunk.subarray(0, 32768),
    chunk.subarray(32768, 32775),
    chunk.subarray(32775),
    Buffer.alloc(0),
  ]) {
    const { chunk: text, end } = decode(bytes, 0, false);
    const sample = stream(text, false, end);
    output += sample.output;
    assert.equal(end, !bytes.length);
    assert.deepEqual(sample.ports, end || text.endsWith('}') ? [4555] : []);
  }
  assert.match(output, /€/);
  assert.doesNotMatch(output, /runtime|4555|�/);
});

test('ConPTY source records survive cursor moves without accepting a partial line number', async () => {
  const { debugSource } = await import('../ui/studio/trace.ts');
  const tail = 'Paused at total, line 32[Source: lib/check amount.cjs:3';
  assert.deepEqual(debugSource(tail), []);
  assert.deepEqual(debugSource(tail + '2]Ready to step'), ['lib/check amount.cjs:32']);
  assert.deepEqual(
    debugSource(tail + '2]Resuming executionPaused at module, line 3[Source: ../other.js:3]'),
    [],
  );
});

test('Windows trace links joined records even without a final newline', async () => {
  const { traceStream } = await import('../ui/studio/trace.ts');
  const text =
    'started\x1b[3;1H[runtime] {"kind":"serve","id":1,"port":1234,"status":503,"ms":5}\x1b[4;1H[runtime] {"kind":"fetch","id":2,"parent":1,"port":1234,"source":"local.cjs:3","status":503,"ms":2}';
  for (let split = 0; split <= text.length; split++) {
    const read = traceStream();
    const first = read(text.slice(0, split));
    const last = read(text.slice(split));
    assert.deepEqual(
      last.rows.map((r) => r.id),
      [1, 2],
    );
    assert.equal(last.rows[1].parent, last.rows[0].id);
    assert.equal(last.rows[1].source, 'local.cjs:3');
    assert.doesNotMatch(first.output + last.output, /runtime|503/);
  }
});
