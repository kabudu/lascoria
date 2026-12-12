import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { EXPECTED_SCHEMA_FINGERPRINT } from '@muse-code/sdk';
import { MUSE_VERSION } from '../src/muse-version.js';

// Cross-built QA and production must exercise the same SDK implementation.
export async function stageMuseSdk(root, output) {
  const sdk = JSON.parse(
    await readFile(join(root, 'node_modules/@muse-code/sdk/package.json'), 'utf8'),
  );
  if (sdk.version !== MUSE_VERSION) throw Error('Installed SDK differs from the Muse pin');
  const runtime = await readFile(join(root, 'runtime-support/src/lib.rs'), 'utf8');
  const muse = runtime.match(/MUSE_BUILD: &str = "([^"]+)"/)?.[1];
  const setup = await readFile(join(root, 'src-tauri/src/muse_setup.rs'), 'utf8');
  const schema = setup.match(/FINGERPRINT: &str =\s*"([^"]+)"/)?.[1];
  if (!muse?.startsWith(MUSE_VERSION + '-R') || !schema || schema !== EXPECTED_SCHEMA_FINGERPRINT)
    throw Error('Muse runtime build or installer schema differs from the SDK');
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
  if (patchedItemStore === upstreamItemStore) throw Error('Missing Muse SDK patch target');
  await writeFile(join(output, itemStore), patchedItemStore);
  return {
    sdk: sdk.version,
    muse,
    schema,
    sdkItemStoreSha256: createHash('sha256').update(patchedItemStore).digest('hex'),
  };
}
