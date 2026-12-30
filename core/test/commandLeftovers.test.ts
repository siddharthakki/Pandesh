/** Programs a cut-off Pandesh left running: ended by the next start, and only they. With stand-ins, and once with a real program. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { noteEnded, noteRunning, startLeftovers, stopLeftovers, type LeftoverDeps } from '../runtime/commandLeftovers';
import { captureProcessTree, defaultKillTree } from '../runtime/processTree';
import { liveIdentities } from '../api/processRoutes';

let dir: string; let file: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'left-')); file = path.join(dir, 'running-commands.json'); });
afterEach(async () => { await stopLeftovers(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
const world = (there: Record<number, number>, self = { pid: 1, since: 1_000 }) => { there[self.pid] = self.since; const killed: number[] = []; const d: LeftoverDeps = { file, self, identities: async (p) => new Map(p.filter((x) => x in there).map((x) => [x, { creationTimeMs: there[x]! }])), below: async (p) => (p === 50 ? [51] : []), kill: (p) => { killed.push(p); delete there[p]; } }; return { killed, d }; };

describe('programs a cut-off Pandesh left running', () => {
  it('are ended by the next start, with what they started, and once', async () => {
    const there: Record<number, number> = { 1: 1_000, 50: 60_000, 51: 61_000 };
    await startLeftovers(world(there).d); await noteRunning('cmd_a', 50, 'node serve.mjs'); delete there[1];
    const next = world(there, { pid: 2, since: 900_000 });
    expect(await startLeftovers(next.d)).toEqual({ ended: 2 }); expect(next.killed).toEqual([50, 51]);
    for (let i = 0; i < 200; i += 1) expect(await startLeftovers(next.d)).toEqual({ ended: 0 });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual([]);
  });
  it('another program that has the same id by now is not touched, nor one whose beginning is not known', async () => {
    const there: Record<number, number> = { 1: 1_000, 50: 60_000, 51: 61_000 };
    await startLeftovers(world(there).d); await noteRunning('cmd_a', 50, 'node serve.mjs'); delete there[1];
    there[50] = 700_000; there[51] = null as unknown as number;
    const next = world(there, { pid: 2, since: 900_000 });
    expect(await startLeftovers(next.d)).toEqual({ ended: 0 }); expect(next.killed).toEqual([]);
  });
  it('those of a Pandesh that is still there stay, and one that ended is forgotten', async () => {
    const there: Record<number, number> = { 1: 1_000, 50: 60_000, 51: 61_000, 60: 62_000 };
    await startLeftovers(world(there).d); await noteRunning('cmd_a', 50, 'a'); await noteRunning('cmd_b', 60, 'b'); await noteEnded('cmd_b');
    const other = world(there, { pid: 2, since: 900_000 });
    expect(await startLeftovers(other.d)).toEqual({ ended: 0 });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).map((r: { id: string }) => r.id)).toEqual(['cmd_a']);
  });
  it('when Windows does not say what is running, nothing is ended and nothing forgotten', async () => {
    const there: Record<number, number> = { 50: 60_000, 51: 61_000 };
    await startLeftovers(world(there).d); await noteRunning('cmd_a', 50, 'node serve.mjs'); delete there[1];
    const next = world(there, { pid: 2, since: 900_000 });
    for (let i = 0; i < 200; i += 1) expect(await startLeftovers({ ...next.d, identities: async () => new Map() })).toEqual({ ended: 0, unseen: true });
    expect(await startLeftovers(next.d)).toEqual({ ended: 2 });
  });
  it('a program whose beginning Windows does not say is known by the moment Pandesh started it', async () => {
    const there: Record<number, number> = {}; const first = world(there);
    await startLeftovers({ ...first.d, identities: async () => new Map() }); await noteRunning('cmd_a', 50, 'node serve.mjs', 60_000); delete there[1];
    there[50] = 61_200; const next = world(there, { pid: 2, since: 900_000 });
    expect(await startLeftovers(next.d)).toEqual({ ended: 1 }); expect(next.killed).toEqual([50]);
    await noteRunning('cmd_b', 60, 'node b.mjs'); expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual([]); // nothing known about it: not written down
  });
  it('a damaged record is no reason to fail', async () => { fs.writeFileSync(file, '{"x":'); expect(await startLeftovers(world({}).d)).toEqual({ ended: 0 }); });

  it.skipIf(process.platform !== 'win32' || Boolean(process.env.CI))('a real program is found again and ended', async () => {
    const real = { file, identities: (p: number[]) => liveIdentities(p), below: async (p: number) => (await captureProcessTree(p)).descendants, kill: defaultKillTree };
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true }); const gone = new Promise((r) => { child.once('exit', r); });
    try {
      await startLeftovers(real); await noteRunning('cmd_r', child.pid!, 'node'); expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toHaveLength(1);
      const l = JSON.parse(fs.readFileSync(file, 'utf8')); l[0].core = { pid: 999_999, since: 5 }; fs.writeFileSync(file, JSON.stringify(l)); // the Pandesh that started it is gone
      expect((await startLeftovers(real)).ended).toBeGreaterThanOrEqual(1); await gone; // Windows may give it a console helper of its own
    } finally { child.kill(); }
  }, 90_000);
});
