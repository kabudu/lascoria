// One user-confirmed CLI turn. The supervisor supplies an empty private work area,
// a prompt file and, optionally, a single selected reference. Never inherit API billing.
import { spawn } from 'node:child_process';
import { MUSE_VERSION } from './muse-version.js';
const [kind, model, build] = process.argv.slice(2);
if (
  !['image', 'video'].includes(kind) ||
  !/^muse-[a-z0-9.-]+$/.test(model) ||
  !process.env.MUSE_BIN ||
  process.env.META_API_KEY
)
  process.exit(2);
const env = { ...process.env, MUSE_NO_AUTO_UPDATE: '1' };
delete env.MUSE_AUTH_PATH;
delete env.MUSE_EXPERIMENTAL_META_VIDEO_GENERATION_PLUGIN;
if (kind === 'video') env.MUSE_EXPERIMENTAL_META_VIDEO_GENERATION_PLUGIN = 'on';
const binary = env.MUSE_BIN;
const cwd = process.cwd();
let child;
let receipt;
let invalid = false;
let proposed = false;
const mediaTools = [kind + '_generation', 'muse.' + kind + '_generation'];
function inspect(line) {
  if (!line.trim()) return;
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    invalid = true;
    stop();
    return;
  }
  // A proposal is an early stop signal, not a synchronous permission barrier.
  // The CLI sandbox and approval judge remain enabled throughout the run.
  if (event?.payload_type === 'task.lifecycle.proposed') {
    const task = event.payload?.event?.task_kind;
    if (typeof task === 'string' && task.startsWith('tool.')) {
      if (proposed || !mediaTools.includes(task.slice(5))) {
        invalid = true;
        stop();
      }
      proposed = true;
    }
    return;
  }
  if (event?.payload_type !== 'tool.result') return;
  const result = event.payload;
  const facts = result?.correlation_facts;
  if (
    receipt ||
    facts?.outcome !== 'success' ||
    !mediaTools.includes(facts.tool_name) ||
    !/^call_[a-zA-Z0-9_-]{1,123}$/.test(result.call_id)
  ) {
    invalid = true;
    stop();
    return;
  }
  receipt = result.call_id;
}
let cancelled = false;
function stop() {
  cancelled = true;
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGKILL');
}
// Wait until the supervisor owns the entire process tree.
const gate = new Promise((resolve) => {
  process.stdin.once('data', (bytes) => resolve(bytes.toString() === '1'));
  process.stdin.once('end', () => resolve(false));
});
process.stdin.once('end', stop);
process.once('SIGTERM', stop);
const run = (args, version = false) =>
  new Promise((resolve, reject) => {
    if (cancelled) return reject(Error('Stopped'));
    child = spawn(binary, args, {
      cwd,
      env,
      windowsHide: true,

      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (d) => {
      output += d;
      if (!version) {
        let end;
        while ((end = output.indexOf('\n')) !== -1) {
          inspect(output.slice(0, end));
          output = output.slice(end + 1);
        }
      }
      if (output.length > (version ? 512 : 1024 * 1024)) stop();
    });
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 && !cancelled ? resolve(output) : reject(Error('Muse stopped')),
    );
  });
try {
  if (!(await gate)) throw Error('No supervisor');
  const version = await run(['--version'], true);
  if (!build || version.trim() !== 'Muse Code ' + MUSE_VERSION + ' (' + build + ')')
    throw Error('Version changed');
  const tail = await run([
    'exec',
    '--json',
    '--provider',
    'meta',
    '--workspace',
    cwd,
    '--permission-profile',
    // This isolated, explicitly confirmed run has no interactive approval channel.
    ':auto-review',
    '--no-foreign-personal-context',
    '--no-parallel-tool-calls',
    '--disable-web-tools',
    '--disable-shell',
    '--disable-reminders',
    '--disable-request-user-input',
    '--no-session-log',
    '--model',
    model,
    '--max-model-steps',
    '6',
    '--prompt-file',
    'brief.txt',
  ]);
  inspect(tail);
  if (invalid || !receipt) process.exit(3);
  process.stdout.write(receipt, () => process.exit(0));
} catch {
  process.exit(invalid ? 3 : 1);
}
