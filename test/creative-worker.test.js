import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { MUSE_VERSION } from '../src/muse-version.js';

test(
  'Creative worker accepts only one successful matching tool result and the pinned build',
  { skip: process.platform === 'win32', timeout: 20000 },
  async (t) => {
    const cwd = await mkdtemp(join(tmpdir(), 'creative-test-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const bin = join(cwd, 'muse');
    await writeFile(
      bin,
      `#!/usr/bin/env node
 const mode=process.env.MODE;
 if(process.argv[2]==='--version'){console.log('Muse Code ${MUSE_VERSION} ('+(mode==='changed'?'other':'test-build')+')');process.exit(0)}
 if(!process.argv.includes('--json') || !process.argv.includes('--disable-shell') || process.env.MUSE_AUTH_PATH) process.exit(4);
 if(process.argv[process.argv.indexOf('--permission-profile')+1]!==':auto-review' ||
    !process.argv.includes('--disable-web-tools') ||
    !process.argv.includes('--no-foreign-personal-context') ||
    !process.argv.includes('--no-parallel-tool-calls') ||
    ['--disable-approval','--disable-sandbox','--trust-workspace'].some(flag=>process.argv.includes(flag)))process.exit(4);
 if(mode==='denied'){
   console.log(JSON.stringify({payload_type:'task.lifecycle.rejected',payload:{event:{kind:'rejected'}}}));
   console.log(JSON.stringify({payload_type:'tool.result',payload:{call_id:'call_fake',text:'tool denied'}}));
   process.exit(0);
 }
 const propose=task_kind=>console.log(JSON.stringify({payload_type:'task.lifecycle.proposed',payload:{event:{task_kind}}}));
 propose('model.meta.response');
 propose(mode==='read'?'tool.read_file':'tool.image_generation');
 if(mode==='repeat')propose('tool.image_generation');
 if(mode==='extra')console.log(JSON.stringify({payload_type:'tool.result',payload:{call_id:'call_other',correlation_facts:{tool_name:'view_image',outcome:'success'}}}));
 const line=JSON.stringify({payload_type:'tool.result',payload:{call_id:'call_fake',correlation_facts:{tool_name:mode==='wrong'?'video_generation':'image_generation',outcome:mode==='failure'?'error':'success'}}});
 if(mode==='wait'){ setTimeout(()=>{},12000); }
 else if(mode!=='missing'){console.log(line);if(mode==='duplicate')console.log(line);}
`,
      { mode: 0o700 },
    );
    for (const [mode, expected] of Object.entries({
      ok: 0,
      wrong: 3,
      denied: 3,
      read: 3,
      repeat: 3,
      extra: 3,
      failure: 3,
      duplicate: 3,
      missing: 3,
      changed: 1,
      wait: 1,
      key: 2,
    })) {
      const child = spawn(
        process.execPath,
        [resolve('src/creative-worker.js'), 'image', 'muse-wonder-1.0', 'test-build'],
        {
          cwd,
          env: {
            PATH: process.env.PATH,
            MUSE_BIN: bin,
            MODE: mode,
            MUSE_AUTH_PATH: 'unused',
            META_API_KEY: mode === 'key' ? 'blocked' : '',
          },
        },
      );
      if (mode !== 'key') child.stdin.write('1');
      let output = '';
      child.stdout.on('data', (chunk) => {
        output += chunk;
      });
      if (mode === 'wait') setTimeout(() => child.stdin.end(), 350);
      const [code] = await once(child, 'close');
      assert.equal(code, expected, mode);
      assert.equal(output, mode === 'ok' ? 'call_fake' : '');
    }
  },
);
