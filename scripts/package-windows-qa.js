import { stageMuseSdk } from './stage-muse-sdk.js';
// Cross-built validation package only; this is not a signed public release.
import { mkdir, cp, copyFile, writeFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
// Building here prevents accidentally packaging a binary that still loads devUrl.
execFileSync('npm', ['run', 'ui:build'], { stdio: 'inherit' });
for (const manifest of ['supervisor', 'src-tauri']) {
  execFileSync(
    'cargo',
    [
      'xwin',
      'build',
      '--release',
      '--target',
      'x86_64-pc-windows-msvc',
      '--manifest-path',
      `${manifest}/Cargo.toml`,
      ...(manifest === 'src-tauri' ? ['--features', 'custom-protocol'] : []),
    ],
    { stdio: 'inherit' },
  );
}
const output = resolve(process.env.LASCORIA_WINDOWS_QA_OUTPUT || '.dev/windows-qa');
const runtime = join(output, 'runtime');
await mkdir(join(runtime, 'workers'), { recursive: true });
await mkdir(join(output, 'testing'), { recursive: true });
for (const file of [
  'windows-smoke.js',
  'lifecycle-smoke.js',
  'qa-launch.mjs',
  'account-worker.js',
  'uncertain-worker.js',
])
  await copyFile(join('testing', file), join(output, 'testing', file));
await copyFile('test/relay-agent.test.js', join(output, 'testing/relay-agent.test.js'));
for (const file of ['relay-identity.test.js', 'skills-observed.test.js', 'data-recovery.test.js'])
  await copyFile(join('test', file), join(output, 'testing', file));
await copyFile('test/project-worktrees.test.js', join(output, 'testing/project-worktrees.test.js'));
await mkdir(join(output, 'ui'), { recursive: true });
for (const file of ['deriveInsights.ts', 'memoryContext.ts', 'operationsModel.ts'])
  await copyFile(join('ui', file), join(output, 'ui', file));
await mkdir(join(output, 'ui/studio'), { recursive: true });
for (const file of ['context.ts', 'proposal.ts'])
  await copyFile(join('ui/studio', file), join(output, 'ui/studio', file));
await copyFile('test/architecture.test.js', join(output, 'testing/architecture.test.js'));
await copyFile('test/project-context.test.js', join(output, 'testing/project-context.test.js'));
await copyFile('testing/provider.js', join(output, 'testing/provider.js'));
await writeFile(join(output, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
await copyFile(
  'src-tauri/target/x86_64-pc-windows-msvc/release/spatial-constellation-desktop.exe',
  join(output, 'Lascoria.exe'),
);
await copyFile(
  'supervisor/target/x86_64-pc-windows-msvc/release/constellation-supervisor.exe',
  join(runtime, 'constellation-supervisor.exe'),
);
const archive = resolve(process.env.LASCORIA_WINDOWS_NODE_ARCHIVE || '.dev/node-windows.zip');
if (
  createHash('sha256')
    .update(await readFile(archive))
    .digest('hex') !== 'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e'
)
  throw Error('Windows Node archive checksum mismatch');
// Read only named entries from the verified archive. A previously extracted Node
// directory may be from an older QA build.
for (const [name, destination, digest] of [
  ['node.exe', 'node.exe', 'b1ace379282a421fdd144e7b4b6870bec23daba268f8919e3405b307d7c5500e'],
  ['LICENSE', 'NODE-LICENSE', '3beb78cf1cf99561e707dca09955f16a08daa91fa38a4f13860dd04311f75042'],
]) {
  const bytes = execFileSync('/usr/bin/unzip', ['-p', archive, 'node-v26.15.1-win-x64/' + name], {
    maxBuffer: 128 * 1024 * 1024,
  });
  if (createHash('sha256').update(bytes).digest('hex') !== digest)
    throw Error('Unexpected Windows Node file');
  await writeFile(join(runtime, destination), bytes);
}
await copyFile('third-party/MUSE-SDK-LICENSE', join(runtime, 'MUSE-SDK-LICENSE'));
await cp('src', join(runtime, 'workers'), { recursive: true });
const sdk = await stageMuseSdk(resolve('.'), runtime);
await writeFile(join(runtime, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
const hash = async (file) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
await writeFile(
  join(runtime, 'provenance.json'),
  JSON.stringify(
    {
      platform: 'win32',
      arch: 'x64',
      purpose: 'native validation; unsigned',
      revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      dirty: execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }) !== '',
      ...sdk,
      node: '26.15.1',
      desktopSha256: await hash(join(output, 'Lascoria.exe')),
      supervisorSha256: await hash(join(runtime, 'constellation-supervisor.exe')),
      nodeSha256: await hash(join(runtime, 'node.exe')),
    },
    null,
    2,
  ),
);
