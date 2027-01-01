/**
 * Jarvis Desktop's model picker and persisted `selected-model.json` are
 * authoritative for which local Ollama model Jarvis uses — see
 * `desktopModelSelection.ts` and `desktopConfig.ts`'s
 * `resolveDesktopProviderConfig`/`resolveLegacyModelForMigration`. Proves the
 * fix for the defect where, with multiple models installed and no persisted
 * selection, Desktop fell through to a stale `.vscode`/Cursor/VS Code
 * `ollama-agent.chatModel` setting (observed as an uninstalled `qwen2.5:14b`)
 * instead of defaulting to Auto.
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

function stubOllamaCatalog(models: string[]): void {
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    if (String(url).includes('/api/tags')) {
      return new Response(JSON.stringify({ models: models.map((name) => ({ name })) }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  }));
}

function freshProductRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-model-ownership-product-'));
  dirs.push(root);
  return root;
}

function freshDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-model-ownership-data-'));
  dirs.push(dir);
  return dir;
}

/** Runs the same one-time-migration + provider refresh sequence `start()`
 * performs, without spawning a real Core process — mirrors the cast pattern
 * `missionCockpitSession.test.ts` already uses for private members. */
async function migrateAndRefresh(host: DesktopSession): Promise<void> {
  const adapter = host as unknown as {
    runLegacyModelMigrationIfNeeded(): Promise<void>;
    refreshProviderSoft(): void;
  };
  await adapter.runLegacyModelMigrationIfNeeded();
  adapter.refreshProviderSoft();
}

function writeLegacyChatModel(productRoot: string, model: string): void {
  fs.mkdirSync(path.join(productRoot, '.vscode'), { recursive: true });
  fs.writeFileSync(path.join(productRoot, '.vscode', 'settings.json'), JSON.stringify({ 'ollama-agent.chatModel': model }));
}

describe('Jarvis model selection ownership: one-time legacy migration', () => {
  it('a fresh profile with no legacy setting and several installed models defaults to Auto and persists it', async () => {
    const dataDir = freshDataDir();
    const productRoot = freshProductRoot();
    stubOllamaCatalog(['jarvis-qwen3.8:27b-gsq', 'gemma4:12b']);
    const host = new DesktopSession({ productRoot, dataDir });
    await migrateAndRefresh(host);
    expect(host.snapshot().modelIsAuto).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, 'selected-model.json'), 'utf8')).model).toBe(AUTO_MODEL);
  });

  it('a legacy setting referencing an uninstalled model is ignored — Auto is used instead', async () => {
    const dataDir = freshDataDir();
    const productRoot = freshProductRoot();
    writeLegacyChatModel(productRoot, 'qwen2.5:14b'); // deliberately not in the installed catalog below
    stubOllamaCatalog(['jarvis-qwen3.8:27b-gsq']);
    const host = new DesktopSession({ productRoot, dataDir });
    await migrateAndRefresh(host);
    expect(host.snapshot().modelIsAuto).toBe(true);
    expect(host.snapshot().model).not.toBe('qwen2.5:14b');
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, 'selected-model.json'), 'utf8')).model).toBe(AUTO_MODEL);
  });

  it('a legacy setting referencing a currently installed model is migrated exactly once, then never re-consulted', async () => {
    const dataDir = freshDataDir();
    const productRoot = freshProductRoot();
    writeLegacyChatModel(productRoot, 'jarvis-qwen3.8:27b-gsq');
    stubOllamaCatalog(['jarvis-qwen3.8:27b-gsq']);
    const host = new DesktopSession({ productRoot, dataDir });
    await migrateAndRefresh(host);
    const snap = host.snapshot();
    expect(snap.modelIsAuto).toBe(false);
    expect(snap.model).toBe('jarvis-qwen3.8:27b-gsq');
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, 'selected-model.json'), 'utf8')).model).toBe('jarvis-qwen3.8:27b-gsq');

    // Change the legacy setting after migration — a restarted session must
    // never look at it again; Jarvis's own persisted selection is authoritative.
    writeLegacyChatModel(productRoot, 'some-other-legacy-model:7b');
    const restarted = new DesktopSession({ productRoot, dataDir });
    await migrateAndRefresh(restarted);
    expect(restarted.snapshot().model).toBe('jarvis-qwen3.8:27b-gsq');
  });

  it('an explicit operator selection made before migration runs is left unchanged', async () => {
    const dataDir = freshDataDir();
    const productRoot = freshProductRoot();
    stubOllamaCatalog(['my-model:7b']);
    const host = new DesktopSession({ productRoot, dataDir });
    await host.selectModel('my-model:7b');
    await migrateAndRefresh(host); // must be a no-op: a selection already exists
    expect(host.snapshot().model).toBe('my-model:7b');
    expect(host.snapshot().modelIsAuto).toBe(false);
  });

  it('restart preserves the persisted Desktop selection across sessions', async () => {
    const dataDir = freshDataDir();
    const productRoot = freshProductRoot();
    stubOllamaCatalog(['my-model:7b']);
    const host = new DesktopSession({ productRoot, dataDir });
    await host.selectModel('my-model:7b');

    const restarted = new DesktopSession({ productRoot, dataDir });
    await migrateAndRefresh(restarted);
    expect(restarted.snapshot().model).toBe('my-model:7b');
    expect(restarted.snapshot().modelIsAuto).toBe(false);
  });
});

describe('a pick that is still loading (2027-01-01)', () => {
  async function pickWith(core: () => Promise<unknown>) {
    stubOllamaCatalog(['old:7b', 'new:7b', 'third:7b']);
    const host = new DesktopSession({ productRoot: freshProductRoot(), dataDir: freshDataDir() });
    await host.selectModel('old:7b');
    const inner = host as unknown as { client: unknown; operatorSelectedModel: string | null; refreshInstalledModels: () => Promise<string[]> };
    inner.refreshInstalledModels = async () => ['old:7b', 'new:7b', 'third:7b'];
    inner.client = { selectModelThroughCore: core, appendMessage: async () => ({}) };
    return { host, inner };
  }
  it('a message sent meanwhile is for the new model, and the header says it is on its way', async () => {
    let done!: (v: unknown) => void;
    const { host, inner } = await pickWith(() => new Promise((r) => { done = r; }));
    const pick = host.selectModel('new:7b');
    await vi.waitFor(() => expect(host.snapshot().modelLoading).toBe('new:7b'));
    expect(inner.operatorSelectedModel).toBe('new:7b');
    done({ ok: true, appliesTo: 'now', verified: 'warmed' });
    await pick;
    expect(host.snapshot()).toMatchObject({ modelLoading: null, modelPicked: 'new:7b' });
  });
  it('a model that cannot be loaded gives the old one back; a late failure does not undo a newer pick', async () => {
    const waiting: Array<(v: unknown) => void> = [];
    const { host, inner } = await pickWith(() => new Promise((r) => { waiting.push(r); }));
    const first = host.selectModel('new:7b').catch((e: Error) => e.message);
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    const second = host.selectModel('third:7b');
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    waiting[1]({ ok: true, appliesTo: 'now', verified: 'warmed' });
    await second;
    waiting[0]({ ok: false, reason: 'did not answer' });
    expect(await first).toBe('did not answer');
    expect(inner.operatorSelectedModel).toBe('third:7b');
    const again = host.selectModel('new:7b').catch((e: Error) => e.message);
    await vi.waitFor(() => expect(waiting).toHaveLength(3));
    waiting[2]({ ok: false, reason: 'no room' });
    expect(await again).toBe('no room');
    expect(inner.operatorSelectedModel).toBe('third:7b');
  });
});

describe('Jarvis model selection ownership: fail-closed when a selected model disappears', () => {
  it('a persisted explicit model that is no longer installed fails closed instead of substituting', async () => {
    const dataDir = freshDataDir();
    const productRoot = freshProductRoot();
    stubOllamaCatalog(['my-model:7b']);
    const host = new DesktopSession({ productRoot, dataDir });
    await host.selectModel('my-model:7b');
    expect(host.snapshot().modelAvailable).toBe(true);

    // The model is uninstalled from Ollama between sessions.
    stubOllamaCatalog([]);
    const adapter = host as unknown as { refreshModelAvailability(): Promise<void>; coreState: string };
    adapter.coreState = 'connected'; // the engine note is shown only while Core is connected
    await adapter.refreshModelAvailability();
    expect(host.snapshot().modelAvailable).toBe(false);
    expect(host.snapshot().coreDetail).toMatch(/select an installed model/i);
    // Never silently substitutes a different model.
    expect(host.snapshot().model).toBe('my-model:7b');
  });

  it('production 2026-12-16: while Core is down, the engine note never replaces why Core did not start', async () => {
    const dataDir = freshDataDir();
    const productRoot = freshProductRoot();
    stubOllamaCatalog(['my-model:7b']);
    const host = new DesktopSession({ productRoot, dataDir });
    await host.selectModel('my-model:7b');
    const launcherReason = 'Core process stopped while starting (exit code 1). Check the Core log if available.';
    const inner = host as unknown as { refreshModelAvailability(): Promise<void>; refreshInstalledModels(): Promise<string[]>; coreState: string; coreDetail: string | undefined };
    inner.coreState = 'start_failed';
    inner.coreDetail = launcherReason;
    stubOllamaCatalog([]); // model gone: would say "not installed"
    await inner.refreshModelAvailability();
    expect(host.snapshot().coreDetail).toBe(launcherReason);
    vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed'); }); // engine unreachable: would say "No model engine is running"
    await inner.refreshInstalledModels();
    expect(host.snapshot().coreDetail).toBe(launcherReason);
    expect(host.snapshot().coreState).toBe('start_failed');
  });

  it('Build 251: a model on another local engine is judged by Core, never by Ollama\'s list (production: send refused)', async () => {
    const dataDir = freshDataDir();
    const productRoot = freshProductRoot();
    stubOllamaCatalog(['gemma4:12b']); // the engine model is never in Ollama's list
    const host = new DesktopSession({ productRoot, dataDir });
    const verdicts: string[] = [];
    let selectable = true;
    (host as unknown as { client: unknown }).client = {
      checkModelChoice: async (ref: string) => { verdicts.push(ref); return selectable ? { selectable: true } : { selectable: false, reason: 'the local engine "llama-swap" is not answering' }; },
    };
    await host.selectModel('llama-swap#llamacpp-gpu-inkling-2-mini');
    const adapter = host as unknown as { refreshModelAvailability(): Promise<void>; localModelUnavailableMessage(): string; coreState: string };
    adapter.coreState = 'connected'; // a Core that answers verdicts is connected
    await adapter.refreshModelAvailability();
    expect(host.snapshot().modelAvailable).toBe(true);
    expect(verdicts).toContain('llama-swap#llamacpp-gpu-inkling-2-mini');
    // Core refuses (engine down): the send is refused with Core's reason, not "not installed in Ollama".
    selectable = false;
    await adapter.refreshModelAvailability();
    expect(host.snapshot().modelAvailable).toBe(false);
    expect(adapter.localModelUnavailableMessage()).toMatch(/llama-swap" is not answering/);
    expect(adapter.localModelUnavailableMessage()).not.toMatch(/not installed in Ollama/);
  });
});

describe('Jarvis model selection ownership: Gmail summarization model resolution', () => {
  it('Auto resolves summarization to an installed local model from the chat preference chain', async () => {
    const dataDir = freshDataDir();
    const productRoot = freshProductRoot();
    stubOllamaCatalog(['jarvis-qwen3.8:27b-gsq', 'gemma4:12b']); // fallback chain tail, not the head
    const host = new DesktopSession({ productRoot, dataDir });
    await host.selectModel(AUTO_MODEL);
    const adapter = host as unknown as { resolveSummarizationModel(): Promise<string> };
    const model = await adapter.resolveSummarizationModel();
    expect(model).toBe('gemma4:12b');
    expect(model).not.toBe('qwen2.5:14b');
  });

  it('an explicit selection resolves summarization to that exact model when installed', async () => {
    const dataDir = freshDataDir();
    const productRoot = freshProductRoot();
    stubOllamaCatalog(['my-model:7b']);
    const host = new DesktopSession({ productRoot, dataDir });
    await host.selectModel('my-model:7b');
    const adapter = host as unknown as { resolveSummarizationModel(): Promise<string> };
    await expect(adapter.resolveSummarizationModel()).resolves.toBe('my-model:7b');
  });

  it('summarization fails closed rather than using an uninstalled explicit selection', async () => {
    const dataDir = freshDataDir();
    const productRoot = freshProductRoot();
    stubOllamaCatalog(['my-model:7b']);
    const host = new DesktopSession({ productRoot, dataDir });
    await host.selectModel('my-model:7b');
    stubOllamaCatalog([]); // uninstalled since selection
    const adapter = host as unknown as { resolveSummarizationModel(): Promise<string> };
    await expect(adapter.resolveSummarizationModel()).rejects.toThrow(/select an installed model/i);
  });

  it('summarization fails closed when Auto has no installed candidate, never falling back to OpenRouter', async () => {
    const dataDir = freshDataDir();
    const productRoot = freshProductRoot();
    stubOllamaCatalog([]); // nothing installed at all
    const host = new DesktopSession({ productRoot, dataDir });
    await host.selectModel(AUTO_MODEL);
    const adapter = host as unknown as { resolveSummarizationModel(): Promise<string> };
    await expect(adapter.resolveSummarizationModel()).rejects.toThrow(/no installed local model/i);
  });
});
