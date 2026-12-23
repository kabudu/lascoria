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
      entry,
      'function test(n,token){\n const a=n*2;\n console.log(a);\n}\ntest(12,445566)',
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
        child.stdin.write(steps++ ? 'resume\n' : 'next\n');
    });
    const [code] = await once(child, 'close');
    assert.equal(code, 0, output);
    assert.match(output, /fixture\.cjs:2/);
    assert.match(output, /line 2[\s\S]*n = 12[\s\S]*line 3[\s\S]*a = 24/, output);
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
