// Embedded by the supervisor. The worker stays responsive while the main
// thread is paused. No listening port, expression evaluation or remote attach.
const { Worker, isMainThread } = require('node:worker_threads');
const { pathToFileURL } = require('node:url');
if (isMainThread) {
  const [, entry, line] = process.argv;
  const worker = new Worker('(' + debug.toString() + ')()', {
    eval: true,
    workerData: { url: pathToFileURL(entry).href, line: Number(line) },
  });
  worker.once('message', () => {
    worker.unref();
    process.argv = [process.execPath, entry];
    void import(pathToFileURL(entry).href);
  });
}
function debug() {
  const { workerData, parentPort } = require('node:worker_threads');
  const fs = require('node:fs');
  const { Session } = require('node:inspector/promises');
  const debuggerSession = new Session();
  parentPort.ref();
  debuggerSession.connectToMainThread();
  const print = (s) => {
    try {
      fs.writeSync(1, s + '\n');
    } catch {
      debuggerSession.disconnect();
    }
  };
  const post = (method, options) => debuggerSession.post('Debugger.' + method, options);
  const commands = { next: 'stepOver', into: 'stepInto', out: 'stepOut', resume: 'resume' };
  function waitForStep() {
    print('Ready to step');
    readCommand();
  }
  function readCommand() {
    const data = Buffer.alloc(64);
    fs.read(0, data, 0, data.length, null, (error, length) => {
      if (error?.code === 'EAGAIN') {
        setTimeout(readCommand, 50);
        return;
      }
      if (error || !length) {
        void post('resume');
        return;
      }
      const line = data.toString('utf8', 0, length).trim();
      if (!Object.hasOwn(commands, line)) {
        waitForStep();
        return;
      }
      print('Resuming execution');
      void post(commands[line]).catch(() => {
        print('Unable to step here. Try Continue.');
        waitForStep();
      });
    });
  }
  debuggerSession.on('Debugger.paused', async ({ params }) => {
    const frame = params.callFrames[0];
    print(
      'Paused at ' +
        (frame.functionName || 'module').slice(0, 80) +
        ' · line ' +
        (frame.location.lineNumber + 1),
    );
    try {
      const local = frame.scopeChain.find((s) => ['local', 'block', 'module'].includes(s.type));
      if (local?.object.objectId) {
        const { result } = await debuggerSession.post('Runtime.getProperties', {
          objectId: local.object.objectId,
          ownProperties: true,
        });
        for (const field of result.slice(0, 24)) {
          const v = field.value;
          const value = /pass|secret|cookie|auth|token|key|credential/i.test(field.name)
            ? 'Hidden'
            : v?.type === 'number' || v?.type === 'boolean'
              ? String(v.value)
              : (v?.subtype ?? v?.type ?? 'unavailable');
          print('  ' + field.name.slice(0, 64) + ' = ' + value);
        }
      }
    } catch {
      print('Local values unavailable.');
    } finally {
      waitForStep();
    }
  });
  void (async () => {
    await post('enable', { maxScriptsCacheSize: 1000000 });
    await post('setBreakpointByUrl', { url: workerData.url, lineNumber: workerData.line - 1 });
    parentPort.postMessage('ready');
  })();
}
