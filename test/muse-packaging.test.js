import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MUSE_VERSION } from '../src/muse-version.js';
import { stageMuseSdk } from '../scripts/stage-muse-sdk.js';
import { EXPECTED_SCHEMA_FINGERPRINT } from '@muse-code/sdk';

test('app packaging rejects an incompatible Muse build or schema before copying workers', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'lascoria-pin-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, 'runtime');
  const sdk = join(root, 'node_modules/@muse-code/sdk');
  for (const dir of [sdk, join(root, 'runtime-support/src'), join(root, 'src-tauri/src')])
    await mkdir(dir, { recursive: true });
  const stage = () => stageMuseSdk(root, output);
  const build = (version) =>
    writeFile(
      join(root, 'runtime-support/src/lib.rs'),
      `pub const MUSE_BUILD: &str = "${version}-R1";`,
    );
  const setup = (schema) =>
    writeFile(join(root, 'src-tauri/src/muse_setup.rs'), `const FINGERPRINT: &str = "${schema}";`);
  const install = (version) => writeFile(join(sdk, 'package.json'), JSON.stringify({ version }));
  await install('0.0.0');
  await assert.rejects(stage, /Installed SDK differs/);
  await install(MUSE_VERSION);
  await build('0.0.0');
  await setup(EXPECTED_SCHEMA_FINGERPRINT);
  await assert.rejects(stage, /runtime build or installer schema/);
  await build(MUSE_VERSION);
  await setup('sha256:wrong');
  await assert.rejects(stage, /runtime build or installer schema/);
});
