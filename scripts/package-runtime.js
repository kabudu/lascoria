import { verifyUniversalMacBinary } from './verify-universal-macos.js';
// Stage an installed runtime. All paths are resolved at build time, never on the user's machine.
import { mkdir, copyFile, cp, readFile, writeFile, stat } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const debug = process.argv.includes('--debug');
const universal = process.argv.includes('--universal');
if (universal && (debug || process.platform !== 'darwin'))
  throw Error('Universal runtime packaging requires a macOS release build');
const root = resolve(import.meta.dirname, '..');
const output = join(root, '.dev/bundle-runtime');
const suffix = process.platform === 'win32' ? '.exe' : '';
const expected = process.env.TAURI_ENV_ARCH;
const arch = { x86_64: 'x64', aarch64: 'arm64', x86: 'ia32' }[expected] ?? expected;
if (arch && arch !== process.arch)
  throw Error('Run packaging with the Node runtime for the target architecture');
if (!debug && !universal)
  execFileSync(
    'cargo',
    ['build', '--release', '--manifest-path', join(root, 'supervisor/Cargo.toml')],
    { stdio: 'inherit' },
  );
await mkdir(join(output, 'workers'), { recursive: true });
async function copy(source, target) {
  const src = await stat(source);
  const dst = await stat(target).catch(() => null);
  if (!dst || src.size !== dst.size || src.mtimeMs > dst.mtimeMs) await copyFile(source, target);
}
if (universal) {
  for (const [cpu, target] of [
    ['arm64', 'aarch64-apple-darwin'],
    ['x86_64', 'x86_64-apple-darwin'],
  ]) {
    const node = process.env[cpu === 'arm64' ? 'NODE_DARWIN_ARM64' : 'NODE_DARWIN_X64'];
    if (!node) throw Error(`Missing verified Node distribution for ${cpu}`);
    execFileSync(
      'cargo',
      [
        'build',
        '--release',
        '--locked',
        '--target',
        target,
        '--manifest-path',
        join(root, 'supervisor/Cargo.toml'),
      ],
      { stdio: 'inherit' },
    );
  }
  execFileSync('/usr/bin/lipo', [
    '-create',
    process.env.NODE_DARWIN_ARM64,
    process.env.NODE_DARWIN_X64,
    '-output',
    join(output, 'node'),
  ]);
  execFileSync('/usr/bin/lipo', [
    '-create',
    join(root, 'supervisor/target/aarch64-apple-darwin/release/constellation-supervisor'),
    join(root, 'supervisor/target/x86_64-apple-darwin/release/constellation-supervisor'),
    '-output',
    join(output, 'constellation-supervisor'),
  ]);
  for (const name of ['node', 'constellation-supervisor'])
    verifyUniversalMacBinary(join(output, name));
} else {
  await copy(process.execPath, join(output, `node${suffix}`));
  await copy(
    join(
      root,
      `supervisor/target/${debug ? 'debug' : 'release'}/constellation-supervisor${suffix}`,
    ),
    join(output, `constellation-supervisor${suffix}`),
  );
}
for (const name of [
  'probe-worker.js',
  'worker.js',
  'broker.js',
  'auth-worker.js',
  'session-worker.js',
  'projection-window.js',
  'permissions.js',
  'permission-probe.js',
  'runtime.js',
  'muse-version.js',
  'browser-preview-worker.js',
  'browser-preview-recording.js',
  'browser-preview-replay.js',
  'browser-preview-snapshot.js',
])
  await copy(join(root, 'src', name), join(output, 'workers', name));
await writeFile(join(output, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
await mkdir(join(output, 'node_modules/@muse-code'), { recursive: true });
await cp(join(root, 'node_modules/@muse-code/sdk'), join(output, 'node_modules/@muse-code/sdk'), {
  recursive: true,
  force: true,
});
// SDK 1.4.28 keeps a second copy of completed streamed text. Apply the
// compatibility patch only to the packaged SDK and verify the upstream bytes.
const itemStore = 'node_modules/@muse-code/sdk/dist/src/fold/item-store.js';
const upstreamItemStore = await readFile(join(root, itemStore), 'utf8');
if (
  createHash('sha256').update(upstreamItemStore).digest('hex') !==
  'f7ead88ca48f0e83da668962fb5eb0a805145d47cb9fad0e80694820134a5e78'
)
  throw Error('Review the Muse SDK completed-text patch for this SDK build');
const terminalTextPatch = `        this.#items.set(item.itemId, item);
        // A terminal revision supersedes its text deltas when it supplies
        // exactly the same text. Keep other fields and unmatched deltas.
        if (["completed", "failed", "cancelled", "rejected", "timedOut"].includes(item.status)) {
            const fields = this.#deltas.get(item.itemId);
            if (fields?.has("text") && fields.get("text") === item.text) {
                fields.delete("text");
                if (fields.size === 0) this.#deltas.delete(item.itemId);
            }
        }
        return {
            kind: "replaced",`;
const patchedItemStore = upstreamItemStore.replace(
  '        this.#items.set(item.itemId, item);\n        return {\n            kind: "replaced",',
  terminalTextPatch,
);
await writeFile(join(output, itemStore), patchedItemStore);
const nodeLicense = join(dirname(process.execPath), '../LICENSE');
await copyFile(nodeLicense, join(output, 'NODE-LICENSE'))
  .catch(() => copyFile(join(dirname(process.execPath), 'LICENSE'), join(output, 'NODE-LICENSE')))
  .catch(() => {
    throw Error('Node distribution LICENSE missing beside runtime');
  });
await copyFile(join(root, 'third-party/MUSE-SDK-LICENSE'), join(output, 'MUSE-SDK-LICENSE'));
const sdk = JSON.parse(
  await readFile(join(root, 'node_modules/@muse-code/sdk/package.json'), 'utf8'),
);
const manifest = {
  node: process.version,
  sdk: sdk.version,
  sdkItemStoreSha256: createHash('sha256').update(patchedItemStore).digest('hex'),
  platform: process.platform,
  arch: universal ? 'universal' : process.arch,
  mode: debug ? 'debug' : 'release',
  binaries: {},
};
for (const name of [`node${suffix}`, `constellation-supervisor${suffix}`])
  manifest.binaries[name] = createHash('sha256')
    .update(await readFile(join(output, name)))
    .digest('hex');
await writeFile(join(output, 'provenance.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`Staged ${manifest.platform}/${manifest.arch} ${manifest.mode} runtime`);
