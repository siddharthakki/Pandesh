/**
 * Build 242, owner decision D2: once Core runs measured routing ('on'), the picker's Auto entry is "Auto (measured)" and
 * is the default for fresh or unset state. A stored explicit pick is kept, never overwritten; only the label follows Core.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AUTO_MODEL, DesktopSession } from '../src/host/desktopSession';

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (prefix: string) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); dirs.push(d); return d; };

/** Ollama's catalog plus a Core that owns `dataDir` and reports the given routing mode on /v1/core/info. */
function stubCore(dataDir: string, measuredRouting: 'off' | 'shadow' | 'on' | undefined): void {
  fs.writeFileSync(path.join(dataDir, 'core.json'), JSON.stringify({ port: 39_991, instanceId: 'test-core', pid: 1 }));
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    const u = String(url);
    if (u.includes('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'gemma4:12b' }, { name: 'gemma4:26b-a4b-it-qat' }] }), { status: 200 });
    if (u.endsWith('/v1/core/info')) {
      return new Response(JSON.stringify({ coreVersion: 't', apiVersion: 1, instanceId: 'test-core', startedAt: '', nodeVersion: '', electronVersion: null, dataDir, ...(measuredRouting ? { measuredRouting } : {}) }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${u}`);
  }));
}

async function connectLike(host: DesktopSession): Promise<void> {
  const h = host as unknown as { runLegacyModelMigrationIfNeeded(): Promise<void>; refreshProviderSoft(): void; refreshAutoRoutingMode(): Promise<void> };
  await h.runLegacyModelMigrationIfNeeded();
  h.refreshProviderSoft();
  await h.refreshAutoRoutingMode();
}

describe('picker default "Auto (measured)" (D2)', () => {
  it('a stored explicit pick survives a Core that routes by measurement: same file, same selection', async () => {
    const dataDir = tmp('kd-d2-data-');
    const file = path.join(dataDir, 'selected-model.json');
    fs.writeFileSync(file, `${JSON.stringify({ model: 'gemma4:12b', updatedAt: '2026-11-28T12:15:47.762Z' }, null, 2)}\n`);
    const before = fs.readFileSync(file);
    stubCore(dataDir, 'on');
    const host = new DesktopSession({ productRoot: tmp('kd-d2-product-'), dataDir });
    await connectLike(host);
    const snap = host.snapshot();
    expect(snap.autoRouting).toBe('on');
    expect(snap.modelIsAuto).toBe(false);
    expect(snap.model).toBe('gemma4:12b');
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });

  it('fresh state resolves to Auto, and Auto is "measured" only when Core says on', async () => {
    const dataDir = tmp('kd-d2-data-');
    stubCore(dataDir, 'on');
    const host = new DesktopSession({ productRoot: tmp('kd-d2-product-'), dataDir });
    await connectLike(host);
    expect(host.snapshot()).toMatchObject({ modelIsAuto: true, autoRouting: 'on' });
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, 'selected-model.json'), 'utf8')).model).toBe(AUTO_MODEL);
  });

  it('shadow, an older Core without the field, or no Core: the label stays as it is today', async () => {
    for (const mode of ['shadow', undefined] as const) {
      const dataDir = tmp('kd-d2-data-');
      stubCore(dataDir, mode);
      const host = new DesktopSession({ productRoot: tmp('kd-d2-product-'), dataDir });
      await connectLike(host);
      expect(host.snapshot().autoRouting).toBe(mode ?? 'off');
    }
    const noCore = tmp('kd-d2-data-');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ models: [] }), { status: 200 })));
    const host = new DesktopSession({ productRoot: tmp('kd-d2-product-'), dataDir: noCore });
    await connectLike(host);
    expect(host.snapshot().autoRouting).toBe('off');
  });
});
