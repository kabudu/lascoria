import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  fixedHeaderDecoder,
  licenceAllowed,
  rustLicenceAllowed,
} from '../scripts/check-supply-chain.js';

test('licence expressions pass only when allowed terms can satisfy them', () => {
  for (const ok of [
    'MIT',
    'MIT OR Apache-2.0',
    'Apache-2.0/MIT',
    'MIT OR Apache-2.0 OR LGPL-2.1-or-later',
    '(MIT OR Apache-2.0) AND Unicode-3.0',
    'ISC AND (Apache-2.0 OR ISC) AND Apache-2.0 AND MIT AND BSD-3-Clause AND (Apache-2.0 OR ISC OR MIT) AND (Apache-2.0 OR ISC OR MIT-0)',
    'Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT',
  ])
    assert.ok(licenceAllowed(ok), ok);
  for (const refused of [
    undefined,
    '',
    'GPL-3.0-only',
    'MIT AND GPL-3.0-only',
    'LGPL-2.1-or-later',
    '(GPL-2.0 OR LGPL-3.0) AND MIT',
    'SSPL-1.0',
  ])
    assert.ok(!licenceAllowed(refused), String(refused));
});

test('IJG review applies only to the encoder version covered by the shipped notice', () => {
  const reviewed = {
    name: 'jpeg-encoder',
    version: '0.7.1',
    license: '(MIT OR Apache-2.0) AND IJG',
  };
  assert.ok(rustLicenceAllowed(reviewed));
  assert.ok(!licenceAllowed(reviewed.license));
  assert.ok(!rustLicenceAllowed({ ...reviewed, name: 'other-encoder' }));
  assert.ok(!rustLicenceAllowed({ ...reviewed, version: '0.7.2' }));
  assert.ok(!rustLicenceAllowed({ ...reviewed, license: 'IJG AND GPL-3.0-only' }));
});

test('only the pinned local D-Bus decoder qualifies for the header backport', () => {
  const pkg = { name: 'zbus', version: '5.19.0', source: null };
  const advisory = { id: 'RUSTSEC-2026-0724' };
  const local = {
    ...pkg,
    license: 'MIT',
    manifest_path: fileURLToPath(new URL('../vendor/zbus5/Cargo.toml', import.meta.url)),
  };
  const item = { package: pkg, advisory };
  assert.ok(fixedHeaderDecoder(item, [local]));
  assert.equal(
    fixedHeaderDecoder({ ...item, package: { ...pkg, source: 'registry' } }, [local]),
    false,
  );
  assert.equal(fixedHeaderDecoder(item, [{ ...local, manifest_path: 'other' }]), false);
  assert.equal(fixedHeaderDecoder({ ...item, advisory: { id: 'another' } }, [local]), false);
  assert.equal(fixedHeaderDecoder(item, [local, { ...local, source: 'registry' }]), false);
});
