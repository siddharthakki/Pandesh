/** Release hardening (P9): phone access default, Electron window settings, product name, log rotation, diagnostics bundle. */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { migrateMobileAccess } from '../src/host/mobileAccessMigration';
import { readHostPreferences, writeHostPreferences } from '../src/host/desktopHostPreferences';
import { buildBundleEntries, buildDiagnosticsZip, sanitizeLogLines, sanitizeText, tailLines } from '../src/host/diagnosticsBundle';
import { MAX_LOG_AGE_MS, createRotatingAppender, maintainLogs, pruneOldLogs, rotateIfLarge } from '../../../core/platform/logRotation';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-hard-'));
const rm = (d: string) => fs.rmSync(d, { recursive: true, force: true });
const src = (p: string) => fs.readFileSync(path.join(__dirname, p), 'utf8');

describe('phone access is off unless the person (or an existing paired phone) says otherwise', () => {
  it('new install: written as off once; a second start writes nothing', () => {
    const d = tmp();
    try {
      expect(migrateMobileAccess(d)).toBe('off');
      expect(readHostPreferences(d).mobileAccess).toBe('off');
      const before = fs.statSync(path.join(d, 'host-preferences.json')).mtimeMs;
      expect(migrateMobileAccess(d)).toBeNull();
      expect(fs.statSync(path.join(d, 'host-preferences.json')).mtimeMs).toBe(before);
    } finally { rm(d); }
  });
  it('an existing install with a paired phone and no saved choice keeps home-network access', () => {
    const d = tmp();
    try {
      fs.writeFileSync(path.join(d, 'host-preferences.json'), JSON.stringify({ firstCloseExplained: true }));
      fs.writeFileSync(path.join(d, 'mobile-pair.json'), JSON.stringify({ version: 2, devices: [{ id: 'phone' }] }));
      expect(migrateMobileAccess(d)).toBe('lan');
      expect(readHostPreferences(d).mobileAccess).toBe('lan');
      expect(readHostPreferences(d).firstCloseExplained).toBe(true);
    } finally { rm(d); }
  });
  it('an explicit choice is never touched (tailscale stays tailscale)', () => {
    const d = tmp();
    try {
      writeHostPreferences(d, { mobileAccess: 'tailscale' });
      expect(migrateMobileAccess(d)).toBeNull();
      expect(readHostPreferences(d).mobileAccess).toBe('tailscale');
    } finally { rm(d); }
  });
  it('only the phone server and the opt-in companion server can bind beyond this PC', () => {
    const walk = (dir: string, out: string[] = []): string[] => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === 'test') continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, out); else if (/\.ts$/.test(e.name)) out.push(p);
      }
      return out;
    };
    const files = [...walk(path.join(__dirname, '../src')), ...walk(path.join(__dirname, '../../../core')), ...walk(path.join(__dirname, '../../../src'))]
      .filter((f) => /['"]0\.0\.0\.0['"]/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.basename(f)).sort();
    // engineDiscovery.ts only reads such an address out of another program's settings and turns it into this PC's own; it opens nothing.
    expect(files).toEqual(['companionServer.ts', 'engineDiscovery.ts', 'mobileServer.ts']);
    const discovery = fs.readFileSync(path.join(__dirname, '../../../core/runtime/setup/engineDiscovery.ts'), 'utf8');
    expect(discovery).toMatch(/'0\.0\.0\.0': '127\.0\.0\.1'/);
    expect(discovery.match(/0\.0\.0\.0/g)).toHaveLength(1);
    expect(discovery).not.toMatch(/\.listen\(|createServer/);
    expect(src('../src/host/mobileServer.ts')).toMatch(/options\.host \?\? '127\.0\.0\.1'/);
    expect(fs.readFileSync(path.join(__dirname, '../../../core/api/companionServer.ts'), 'utf8')).toMatch(/enabled: false, bind: 'loopback'/);
  });
});

describe('Electron window hardening', () => {
  const main = src('../src/main.ts');
  it('every window has isolation, sandbox, no node, web security on, no webview', () => {
    const blocks = main.match(/webPreferences: \{[\s\S]*?\n\s*\},/g) ?? [];
    expect(blocks.length).toBeGreaterThanOrEqual(1);
    for (const b of blocks) {
      expect(b).toMatch(/nodeIntegration: false/); expect(b).toMatch(/contextIsolation: true/); expect(b).toMatch(/sandbox: !packageSmokeMode/);
      expect(b).toMatch(/webSecurity: true/); expect(b).toMatch(/allowRunningInsecureContent: false/); expect(b).toMatch(/webviewTag: false/);
    }
  });
  it('navigation, new windows, webviews and permissions are guarded', () => {
    expect(main).toMatch(/will-attach-webview/);
    expect(main).toMatch(/setWindowOpenHandler/); expect(main).toMatch(/will-navigate/);
    expect(main).toMatch(/setPermissionRequestHandler/); expect(main).toMatch(/setPermissionCheckHandler/);
  });
});

describe('one product name in what people see', () => {
  it('tray, notifications, export, Gmail page and installer say Pandesh', () => {
    const tray = src('../src/host/jarvisTray.ts');
    expect(tray).toMatch(/setToolTip\('Pandesh'\)/); expect(tray).toMatch(/Open Pandesh/); expect(tray).toMatch(/Start Pandesh when I sign in/);
    const main = src('../src/main.ts');
    expect(main).not.toMatch(/Open KarkeDikha to/); expect(main).toMatch(/Export Pandesh conversation/);
    expect(src('../src/host/gmailOAuth.ts')).not.toMatch(/'Jarvis: Gmail/);
    expect(src('../installer/pandesh-desktop.iss')).toMatch(/#define MyAppPublisher "Pandesh"/);
    expect(src('../src/host/everydayReminderScheduler.ts')).toMatch(/Pandesh reminder/);
  });
});

describe('log rotation', () => {
  it('rotates by size, shifts older files and drops the oldest past 5', () => {
    const d = tmp();
    try {
      const f = path.join(d, 'core.log');
      for (let i = 1; i <= 7; i += 1) { fs.writeFileSync(f, `gen${i}${'x'.repeat(20)}`); expect(rotateIfLarge(f, 10, 5)).toBe(true); }
      expect(fs.existsSync(f)).toBe(false);
      expect(fs.readFileSync(`${f}.1`, 'utf8')).toMatch(/^gen7/);
      expect(fs.readFileSync(`${f}.5`, 'utf8')).toMatch(/^gen3/);
      expect(fs.existsSync(`${f}.6`)).toBe(false);
    } finally { rm(d); }
  });
  it('a small log is left alone, and maintenance with nothing to do writes nothing', () => {
    const d = tmp();
    try {
      const f = path.join(d, 'desktop-host.log');
      fs.writeFileSync(f, 'small');
      const m = fs.statSync(f).mtimeMs;
      expect(maintainLogs([f])).toEqual({ rotated: [], pruned: 0 });
      expect(fs.statSync(f).mtimeMs).toBe(m);
      expect(fs.readdirSync(d)).toEqual(['desktop-host.log']);
    } finally { rm(d); }
  });
  it('deletes routine logs older than 7 days, keeps recent ones and other files', () => {
    const d = tmp();
    try {
      const old = new Date(Date.now() - MAX_LOG_AGE_MS - 3600_000);
      for (const n of ['a.log', 'a.log.2', 'keep.json']) { fs.writeFileSync(path.join(d, n), 'x'); fs.utimesSync(path.join(d, n), old, old); }
      fs.writeFileSync(path.join(d, 'recent.log'), 'x');
      expect(pruneOldLogs(d)).toBe(2);
      expect(fs.readdirSync(d).sort()).toEqual(['keep.json', 'recent.log']);
    } finally { rm(d); }
  });
  it('the appender rotates from what it has written, without a timer', () => {
    const d = tmp();
    try {
      const f = path.join(d, 'h.log');
      const append = createRotatingAppender(f, 50, 2);
      for (let i = 0; i < 12; i += 1) append(`line ${i} ${'y'.repeat(10)}\n`);
      expect(fs.existsSync(`${f}.1`)).toBe(true);
      expect(fs.statSync(f).size).toBeLessThan(120);
      expect(fs.existsSync(`${f}.3`)).toBe(false);
    } finally { rm(d); }
  });
});

describe('diagnostics bundle', () => {
  const home = 'C:\\Users\\alice';
  it('removes the profile path, e-mail, keys and tokens', () => {
    const t = sanitizeText('open C:\\Users\\alice\\Documents\\x.txt and c:/users/alice/y; mail bob@example.com; Authorization: Bearer abcdef123456789; token=supersecretvalue; sk-abcdefghijklmnopqrstuvwxyz123456', home, 'alice');
    expect(t).toContain('%USERPROFILE%\\Documents\\x.txt'.replace(/\\/g, '\\'));
    expect(t).not.toMatch(/alice|bob@|abcdef123456789|supersecretvalue|sk-abcdef/);
    expect(t).toMatch(/\[email\]/);
  });
  it('leaves out lines that may hold conversation content and shortens long lines', () => {
    const lines = sanitizeLogLines(['[desktop] Core connected', '{"role":"user","content":"my bank password is hunter2"}', 'goal: pay the electricity bill', `long ${'z'.repeat(1000)}`], home, 'alice');
    expect(lines.join('\n')).not.toMatch(/hunter2|electricity/);
    expect(lines[0]).toBe('[desktop] Core connected');
    expect(lines.some((l) => l.includes('left out'))).toBe(true);
    expect(lines.find((l) => l.startsWith('long'))!.length).toBeLessThan(400);
  });
  it('reads only the end of a big log', () => {
    const d = tmp();
    try {
      const f = path.join(d, 'big.log');
      fs.writeFileSync(f, Array.from({ length: 20000 }, (_, i) => `row ${i}`).join('\n'));
      const t = tailLines(f, 5);
      expect(t).toHaveLength(5); expect(t[4]).toBe('row 19999');
    } finally { rm(d); }
  });
  it('writes a real zip with every part, sanitized, and no conversation content', () => {
    const d = tmp();
    try {
      const log = path.join(d, 'core.log');
      fs.writeFileSync(log, '[core] started\n[core] ERROR failed to reach C:\\Users\\alice\\x for carol@example.com\n{"content":"secret chat"}\n');
      const zip = buildDiagnosticsZip({ report: 'Pandesh 1.0 C:\\Users\\alice', identity: { version: '1.0' }, coreHealth: { state: 'connected', detail: null, version: '1.0', modelServerReachable: true }, dashboard: { engines: [{ id: 'ollama', reachable: true }], last24h: { topFailures: [{ cause: 'x', count: 2 }] } }, logs: [{ name: 'core.log', file: log }], home, user: 'alice' });
      // read it back with a minimal central-directory parser
      const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
      const count = zip.readUInt16LE(end + 10); let p = zip.readUInt32LE(end + 16);
      const files: Record<string, string> = {};
      for (let i = 0; i < count; i += 1) {
        const nameLen = zip.readUInt16LE(p + 28); const off = zip.readUInt32LE(p + 42); const csize = zip.readUInt32LE(p + 20);
        const name = zip.subarray(p + 46, p + 46 + nameLen).toString('utf8');
        const lh = off + 30 + zip.readUInt16LE(off + 26) + zip.readUInt16LE(off + 28);
        files[name] = zlib.inflateRawSync(zip.subarray(lh, lh + csize)).toString('utf8');
        p += 46 + nameLen;
      }
      expect(Object.keys(files).sort()).toEqual(['README.txt', 'build-identity.json', 'core-health.json', 'engines-and-models.json', 'logs/core.log.txt', 'recent-errors.txt', 'report.txt', 'system.json']);
      const all = Object.values(files).join('\n');
      expect(all).not.toMatch(/alice|carol@|secret chat/);
      expect(files['recent-errors.txt']).toMatch(/failed to reach/); expect(files['recent-errors.txt']).toMatch(/topFailures|Most common failures/);
      expect(files['README.txt']).toMatch(/nothing was sent anywhere/);
      expect(buildBundleEntries({ report: '', identity: {}, coreHealth: { state: null, detail: null, version: null, modelServerReachable: null }, dashboard: null, logs: [] }).find((e) => e.name === 'engines-and-models.json')!.data.toString()).toMatch(/could not be read/);
    } finally { rm(d); }
  });
});
