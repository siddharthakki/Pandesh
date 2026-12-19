/** Setup Doctor: fakes only (no installs, no network, no winget, no registry). */
import { describe, it, expect } from 'vitest';
import { setupDiagnosis, recommendModel, MODEL_TIERS, ENGINE_INSTALLERS, type SetupProbe } from '../runtime/setup/setupDoctor';
import { detectToolSync, detectTools, TOOL_SPECS, findBlenderExecutable, type ToolFound } from '../runtime/setup/toolDetect';
import { probeSetupReadiness } from '../runtime/setup/firstRunProbe';

const eng = (over: Record<string, unknown> = {}) => ({ id: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434', reachable: false, timedOut: false, models: [], registered: true, ...over });
const hw = (vramMb: number | null, cpuOnly = false, ram = 32768) => ({ gpu: { vendor: 'nvidia' as const, name: 'GPU', vramMb }, ramTotalMb: ram, ramFreeMb: 8000, diskFreeBytes: null, cpuLogicalCores: 8, cpuOnly });
const allTools = (): ToolFound[] => TOOL_SPECS.map((s) => ({ id: s.id, label: s.label, found: true, path: `C:\\x\\${s.exes[0]}`, via: 'path' as const }));
function probe(over: Partial<SetupProbe> & { engines?: unknown[]; usable?: number; hardware?: ReturnType<typeof hw> } = {}): SetupProbe {
  return {
    readiness: { hardware: over.hardware ?? hw(24576), engines: (over.engines ?? [eng({ reachable: true, models: ['m'] })]) as never, usableModels: Array.from({ length: over.usable ?? 1 }, () => ({ ref: 'r', engine: 'ollama', engineLabel: 'Ollama', model: 'm' })) },
    tools: over.tools ?? allTools(), ports: over.ports ?? [], hasWinget: over.hasWinget ?? true, ollamaInstalled: over.ollamaInstalled ?? false,
  };
}
const ids = (p: SetupProbe) => setupDiagnosis(p).map((f) => f.id);

describe('setupDiagnosis', () => {
  it('no engine: blocker offering the winget Ollama install, behind approval', () => {
    const f = setupDiagnosis(probe({ engines: [eng()], usable: 0 })).find((x) => x.id === 'no_engine')!;
    expect(f.severity).toBe('blocker'); expect(f.needsApproval).toBe(true);
    expect(f.fix?.text).toContain('winget install --id Ollama.Ollama -e');
    expect(ENGINE_INSTALLERS[0].command).toBe('winget install --id Ollama.Ollama -e');
  });
  it('no engine and no winget: download instead of command', () => {
    const f = setupDiagnosis(probe({ engines: [eng()], usable: 0, hasWinget: false })).find((x) => x.id === 'no_engine')!;
    expect(f.fix?.kind).toBe('download');
  });
  it('Ollama installed but stopped is "not running", not "not installed"', () => {
    const r = ids(probe({ engines: [eng()], usable: 0, ollamaInstalled: true }));
    expect(r).toContain('engine_not_running'); expect(r).not.toContain('no_engine');
  });
  it('engine running but no model: pull command for this PC', () => {
    const f = setupDiagnosis(probe({ usable: 0 })).find((x) => x.id === 'no_model')!;
    expect(f.fix?.text).toContain('ollama pull hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL'); expect(f.needsApproval).toBe(true);
  });
  it('engine and model present: no blockers', () => {
    expect(setupDiagnosis(probe()).some((f) => f.severity === 'blocker')).toBe(false);
  });
  it('running engine Pandesh is not connected to', () => {
    expect(ids(probe({ engines: [eng({ reachable: true, registered: false })] }))).toContain('engine_not_connected');
  });
  it('port taken by another program', () => {
    const f = setupDiagnosis(probe({ ports: [{ port: 11434, label: 'Ollama', listening: true, expectedOwner: false }] })).find((x) => x.id === 'port_conflict_11434');
    expect(f?.what).toContain('11434');
  });
  it('missing tools get winget or download fixes; found ones are silent', () => {
    const tools = allTools().map((t) => (t.id === 'blender' || t.id === 'opencode' ? { ...t, found: false, path: null, via: null } : t));
    const fs = setupDiagnosis(probe({ tools }));
    expect(fs.find((x) => x.id === 'missing_blender')?.fix?.text).toBe('winget install --id BlenderFoundation.Blender -e');
    expect(fs.find((x) => x.id === 'missing_opencode')?.fix).toMatchObject({ kind: 'download' });
    expect(fs.some((x) => x.id === 'missing_git')).toBe(false);
  });
});

describe('model tiers', () => {
  it('maps VRAM to the tier table', () => {
    expect(recommendModel(24576, false).id).toBe('xl');
    expect(recommendModel(20 * 1024, false).id).toBe('xl');
    expect(recommendModel(16384, false).id).toBe('l');
    expect(recommendModel(12 * 1024, false).id).toBe('l');
    expect(recommendModel(10240, false).id).toBe('m');
    expect(recommendModel(6144, false).id).toBe('s');
    expect(recommendModel(null, true).id).toBe('s');
    expect(recommendModel(24576, true).id).toBe('s');
    expect(MODEL_TIERS.map((t) => t.id)).toEqual(['xl', 'l', 'm', 's']);
  });
  it('the diagnosis carries the recommendation, CPU-only wording included', () => {
    const f = setupDiagnosis(probe({ hardware: hw(null, true, 16384) })).find((x) => x.id === 'model_recommendation')!;
    expect(f.what).toContain('4B'); expect(f.why).toContain('processor');
  });
});

describe('AMD / Intel adapter memory', () => {
  const base = { fetch: (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch, gpu: async () => null, disk: async () => 50e9, modelChoices: async () => ({ at: '', auto: { selectable: false }, engines: [], choices: [], problems: [] }), registryEntries: () => [], driverFound: () => false, ramTotalMb: () => 32768, ramFreeMb: () => 16000, cpuCores: () => 16, platform: 'win32' as const };
  it('reads AMD memory by adapter name and stops calling the PC CPU-only', async () => {
    const r = await probeSetupReadiness({}, { ...base, displayAdapters: async () => ['AMD Radeon RX 7900 XTX'], adapterMemory: async () => ({ 'AMD Radeon RX 7900 XTX': 24576 }) });
    expect(r.hardware.gpu).toMatchObject({ vendor: 'amd', vramMb: 24576 }); expect(r.hardware.cpuOnly).toBe(false);
  });
  it('unknown adapter memory stays CPU-only', async () => {
    const r = await probeSetupReadiness({}, { ...base, displayAdapters: async () => ['Intel(R) UHD Graphics'], adapterMemory: async () => ({}) });
    expect(r.hardware).toMatchObject({ cpuOnly: true, gpu: { vendor: 'intel', vramMb: null } });
  });
});

describe('tool detection', () => {
  const B = 'C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe';
  const spec = TOOL_SPECS.find((s) => s.id === 'blender')!;
  const fsOf = (files: string[], dirs: Record<string, string[]> = {}) => ({ exists: (p: string) => files.includes(p), readdir: (p: string) => dirs[p] ?? [] });
  it('finds Blender in Program Files\\Blender Foundation\\*, never in D:\\ai_tools', () => {
    const d = { ...fsOf([B], { 'C:\\Program Files\\Blender Foundation': ['Blender 3.6', 'Blender 4.2'] }), env: {}, pathDirs: [] };
    expect(findBlenderExecutable(d)).toBe(B);
    expect(findBlenderExecutable({ ...fsOf(['D:\\ai_tools\\Blender\\blender.exe']), env: {}, pathDirs: [] })).toBeNull();
  });
  it('PATH beats standard folders; the configured path beats PATH', () => {
    const onPath = 'C:\\tools\\blender.exe';
    expect(detectToolSync(spec, { ...fsOf([onPath, B]), env: {}, pathDirs: ['C:\\tools'] })).toMatchObject({ path: onPath, via: 'path' });
    expect(detectToolSync(spec, { ...fsOf([onPath, 'E:\\mine\\blender.exe']), env: { KARKEDIKHA_BLENDER_BIN: 'E:\\mine\\blender.exe' }, pathDirs: ['C:\\tools'] })).toMatchObject({ via: 'configured' });
  });
  it('falls back to registry App Paths and uninstall keys; not found when absent', async () => {
    const reg = async () => ({ appPaths: { 'blender.exe': 'F:\\Apps\\Blender\\blender.exe' }, uninstall: [{ name: 'Git', location: 'G:\\Git' }] });
    const found = await detectTools({ ...fsOf(['F:\\Apps\\Blender\\blender.exe', 'G:\\Git\\git.exe']), env: {}, pathDirs: [], registry: reg });
    expect(found.find((t) => t.id === 'blender')).toMatchObject({ found: true, via: 'registry' });
    expect(found.find((t) => t.id === 'git')).toMatchObject({ found: true, via: 'registry' });
    expect(found.find((t) => t.id === 'ffmpeg')?.found).toBe(false);
  });
});
