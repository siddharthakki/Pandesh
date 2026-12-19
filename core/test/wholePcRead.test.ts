import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { wholePcReadable } from '../runtime/wholePcRead';

// Owner 2026-12-18: with local models the whole PC is readable, with or without a folder; never secrets or system areas.
const env = { SystemRoot: 'C:\\Windows', ProgramData: 'C:\\ProgramData', APPDATA: 'C:\\Users\\sam\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\sam\\AppData\\Local', USERPROFILE: 'C:\\Users\\sam', KARKEDIKHA_DESKTOP_DATA_DIR: 'D:\\PandeshData' };

describe('whole-PC reads (local models)', () => {
  it('reads the owner\'s own files on any drive', () => {
    for (const p of ['C:\\Users\\sam\\Documents\\travel.pdf', 'C:\\Users\\sam\\Downloads\\a.txt', 'D:\\Photos\\2026\\img.jpg', 'E:\\Archive\\notes.md', 'C:\\Users\\sam\\OneDrive\\x.pdf', 'C:\\Projects\\app\\readme.md']) {
      expect(wholePcReadable(p, env), p).toBe(true);
    }
  });

  it('never secrets or system areas', () => {
    for (const p of [
      'C:\\Windows\\System32\\config\\SAM', 'C:\\ProgramData\\x\\secret.ini',
      'C:\\Users\\sam\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cookies', 'C:\\Users\\sam\\AppData\\Roaming\\app\\token.json',
      'C:\\Users\\sam\\.ssh\\id_ed25519', 'C:\\Users\\sam\\.aws\\credentials', 'C:\\Users\\sam\\.claude\\settings.json',
      'C:\\Users\\alex\\Documents\\private.pdf', 'D:\\PandeshData\\core.db', 'E:\\backup\\core.token', 'E:\\x\\cloud-provider-a.credential.bin',
      'D:\\$Recycle.Bin\\S-1\\f.pdf', 'C:\\System Volume Information\\x',
      '\\\\server\\share\\doc.pdf', 'relative\\doc.pdf', '',
    ]) expect(wholePcReadable(p, env), p).toBe(false);
  });

  it('the credential-store check is honoured, and a folder named like a dot-file deeper down is fine', () => {
    expect(wholePcReadable('D:\\keys\\vault.kdbx', env, (p) => p.endsWith('.kdbx'))).toBe(false);
    expect(wholePcReadable('C:\\Users\\sam\\Documents\\.notes\\a.md', env)).toBe(true);
    expect(wholePcReadable('C:\\Users', env)).toBe(true); // listing the Users folder itself
  });
});

describe('governed reads anywhere on the PC (owner 2026-12-19: reads never ask)', () => {
  it('a local-model turn reads an ordinary file without a card; a cloud turn or a credential file never does', async () => {
    const { readsAnywhereLocally } = await import('../domain/capabilityDispatch');
    const fsMod = await import('node:fs');
    const pathMod = await import('node:path');
    const dir = pathMod.resolve(__dirname, '..', '..', '.tmp', 'wholepc-test');
    fsMod.mkdirSync(dir, { recursive: true });
    const file = pathMod.join(dir, 'ticket.txt');
    fsMod.writeFileSync(file, 'seat 12C');
    try {
      expect(readsAnywhereLocally(file, true)).toBe(true);
      expect(readsAnywhereLocally(file, false)).toBe(false);
      expect(readsAnywhereLocally('relative/ticket.txt', true)).toBe(false);
      if (process.env.LOCALAPPDATA) expect(readsAnywhereLocally(pathMod.join(process.env.LOCALAPPDATA, 'KarkeDikha', 'desktop', 'core.db'), true)).toBe(false);
    } finally { fsMod.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('protected roots are compared by their real location (CI: 8.3 short names, junctions)', () => {
  it.runIf(process.platform === 'win32')('a file under the real app-data folder is not readable when the env names that folder through an alias', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wpc-alias-'));
    try {
      const real = path.join(base, 'RealLocal');
      fs.mkdirSync(path.join(real, 'Vendor'), { recursive: true });
      const alias = path.join(base, 'AliasLocal');
      fs.symlinkSync(real, alias, 'junction');
      const target = path.join(fs.realpathSync.native(real), 'Vendor', 'secrets.txt');
      expect(wholePcReadable(target, { LOCALAPPDATA: alias, SystemRoot: 'C:\\Windows', ProgramData: 'C:\\ProgramData' })).toBe(false);
      expect(wholePcReadable(path.join(base, 'elsewhere.txt'), { LOCALAPPDATA: alias, SystemRoot: 'C:\\Windows', ProgramData: 'C:\\ProgramData' })).toBe(true);
    } finally {
      try { fs.rmdirSync(path.join(base, 'AliasLocal')); } catch { /* the link is already gone */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
