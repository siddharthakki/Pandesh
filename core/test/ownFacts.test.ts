import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PairingStore } from '../../apps/desktop/src/host/mobilePairing';
import { buildPromptLine, installedBuildIdentity, pairedPhoneCount } from '../runtime/ownFacts';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-facts-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('paired phones', () => {
  it('counts what the real pairing store of the app writes', () => {
    const store = new PairingStore(PairingStore.fileIn(dir));
    expect(pairedPhoneCount(dir)).toBe(0);
    expect(store.tryPair(store.currentCode().code, 'Mozilla/5.0 (Linux; Android 15) Chrome/140').ok).toBe(true);
    expect(pairedPhoneCount(dir)).toBe(1);
    expect(store.tryPair(store.currentCode().code, 'Mozilla/5.0 (iPhone)').ok).toBe(true);
    expect(pairedPhoneCount(dir)).toBe(2);
  });
  it('still reads the format before version 2, where the token of the PC is no phone', () => {
    fs.writeFileSync(path.join(dir, 'mobile-pair.json'), JSON.stringify({ code: 'AB12', token: 'pc', sessions: ['pc', 'a', 'b', 'a'] }));
    expect(pairedPhoneCount(dir)).toBe(2);
  });
  it('is 0 without a file or with a broken one', () => {
    expect(pairedPhoneCount(dir)).toBe(0);
    fs.writeFileSync(path.join(dir, 'mobile-pair.json'), '{');
    expect(pairedPhoneCount(dir)).toBe(0);
  });
});

describe('the build that runs', () => {
  const install = (file: string) => { fs.mkdirSync(path.join(dir, 'runtime'), { recursive: true }); fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), JSON.stringify({ buildNumber: 345, commit: 'abc', builtAt: '2026-12-23T19:54:37.661Z' })); };
  it('is found where the installer puts it: beside runtime', () => {
    install('build-identity.json');
    const b = installedBuildIdentity(null, path.join(dir, 'runtime', 'core.js'));
    expect(b.buildNumber).toBe(345);
    expect(buildPromptLine(b)).toContain('Build 345 is installed and running, made on 2026-12-23');
  });
  it('is found in the app folder too', () => {
    install(path.join('app', 'build-identity.json'));
    expect(installedBuildIdentity(null, path.join(dir, 'runtime', 'core.js')).buildNumber).toBe(345);
  });
  it('is not made up for a Core that runs from source', () => {
    const b = installedBuildIdentity(null, path.join(dir, 'runtime', 'core.js'));
    expect(b.buildNumber).toBeNull();
    expect(buildPromptLine(b)).toContain('no build number');
  });
});
