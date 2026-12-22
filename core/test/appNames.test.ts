import { describe, expect, it, vi } from 'vitest';
import { coreName, distance, entryProgram, findAppToOpen, matchApp, readAppList, type AppEntry, type AppList } from '../runtime/appNames';

const lnk = (name: string): AppEntry => ({ name, ref: `C:\\Menu\\${name}.lnk`, kind: 'shortcut' });
const store = (name: string, id: string): AppEntry => ({ name, ref: id, kind: 'store' });
const APPS: AppEntry[] = [
  lnk('Comfy Desktop'), lnk('Google Chrome'), lnk('Visual Studio Code'), lnk('Visual Studio Installer'), lnk('Audacity'), lnk('Audacity 4.0'), lnk('Uninstall Audacity 4.0'),
  lnk('Word'), lnk('Notepad++'), lnk('PhotoCraft'), lnk('Node.js documentation'), lnk('Windows PowerShell'), lnk('Old App'), lnk('Discord'), lnk('Discord'),
  store('WhatsApp', '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App'), store('Terminal', 'Microsoft.WindowsTerminal_8wekyb3d8bbwe!App'), store('Photos', 'Microsoft.Photos_8wekyb3d8bbwe!App'),
  store('Calculator', 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'), store('Camera', 'Microsoft.WindowsCamera_8wekyb3d8bbwe!App'),
  { name: 'WINWORD.EXE', ref: 'C:\\Office\\WINWORD.EXE', kind: 'app_path' },
];
const one = (q: string) => { const m = matchApp(q, APPS); return m.kind === 'one' ? `${m.entry.name}${m.strong ? '' : ' (unsure)'}` : m.kind; };

describe('which installed app a name means', () => {
  it.each([
    ['ComfyUI', 'Comfy Desktop'], ['comfy ui', 'Comfy Desktop'], ['chrome', 'Google Chrome'], ['VS Code', 'Visual Studio Code'], ['vscode', 'Visual Studio Code'],
    ['audacity', 'Audacity'], ['winword', 'WINWORD.EXE'], ['whatsapp', 'WhatsApp'], ['Kamera', 'Camera'], ['notepad++', 'Notepad++'], ['discord', 'Discord'],
    ['whatsap', 'WhatsApp (unsure)'], ['Audacty', 'Audacity (unsure)'],
  ])('%s -> %s', (q, name) => { expect(one(q)).toBe(name); });

  it('names several plausible apps instead of guessing, and never an uninstaller or a document', () => {
    const m = matchApp('photo', APPS);
    expect(m.kind === 'several' && m.entries.map((e) => e.name).sort()).toEqual(['PhotoCraft', 'Photos']);
    expect(matchApp('visual studio', APPS).kind).toBe('several');
    expect(one('node.js')).toBe('none');
  });
  it('a short name is only suggested, never opened on a typo', () => {
    expect(matchApp('Wort', APPS)).toEqual({ kind: 'none', closest: ['Word'] });
    expect(matchApp('Zoom', APPS).kind).toBe('none');
  });
  it('compares names without maker, Desktop and a trailing UI', () => {
    expect(coreName('Microsoft Word')).toBe('word'); expect(coreName('Desktop')).toBe('desktop');
    expect(distance('calcualtor', 'calculator')).toBe(1); expect(distance('', 'ab')).toBe(2);
  });
});

describe('from a name to what is started', () => {
  const list = vi.fn(async (): Promise<AppList> => ({ entries: APPS, readAt: Date.now() }));
  const program = async (e: AppEntry) => (e.kind === 'store' ? { file: `shell:AppsFolder\\${e.ref}`, process: 'X.exe' }
    : { file: e.name === 'Windows PowerShell' ? 'C:\\Windows\\powershell.exe' : e.name === 'PhotoCraft' ? 'C:\\Windows\\System32\\cmd.exe' : `C:\\Apps\\${e.name}.exe`, process: `${e.name}.exe` });
  const find = (n: string, exists = (_: string) => true) => findAppToOpen(n, { list, program, path: () => null, exists });

  it('opens an installed program and a Store app under the name the person used', async () => {
    expect(await find('ComfyUI')).toMatchObject({ ok: true, builtin: false, name: 'Comfy Desktop', file: 'C:\\Apps\\Comfy Desktop.exe', strong: true });
    expect(await find('WhatsApp')).toMatchObject({ ok: true, builtin: false, file: 'shell:AppsFolder\\5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App', source: 'store_app' });
  });
  it('a built-in needs no list, also by its German name; a typo of one is still that built-in', async () => {
    list.mockClear();
    expect(await find('Taschenrechner')).toMatchObject({ ok: true, builtin: true, name: 'Calculator' });
    expect(list).not.toHaveBeenCalled();
    expect(await find('calculater')).toMatchObject({ ok: true, builtin: true, name: 'Calculator', strong: false });
  });
  it.each(['Terminal', 'terminl', 'PowerShell', 'windows powershel', 'cmd'])('never a shell, however it is spelled: %s', async (n) => {
    expect(await find(n)).toMatchObject({ ok: false, reason: 'not an app Pandesh opens' });
  });
  it('never a shell behind a harmless name', async () => { expect((await find('PhotoCraft')).ok).toBe(false); });
  it('an app that is not installed: the closest ones, and the website hint', async () => {
    const zoom = await find('Zoom');
    expect(zoom).toMatchObject({ ok: false, reason: 'no program file found' });
    expect(zoom.ok ? '' : zoom.text).toMatch(/not installed on this PC.*No installed app has a similar name.*website/);
    const wort = await find('Wort');
    expect(wort.ok ? '' : wort.text).toContain('closest installed apps are: Word');
  });
  it('a leftover shortcut of an uninstalled app says so', async () => {
    const gone = await find('Old App', () => false);
    expect(gone).toMatchObject({ ok: false, reason: 'its program is gone' });
  });
  it('looks once more in a fresh list before it says an app is not installed', async () => {
    const fresh = vi.fn(async (maxAge?: number): Promise<AppList> => ({ entries: maxAge ? APPS : [], readAt: 0 }));
    expect(await findAppToOpen('Audacity', { list: fresh, program, exists: () => true })).toMatchObject({ ok: true, name: 'Audacity' });
    expect(fresh).toHaveBeenCalledTimes(2);
  });
});

describe('reading from Windows', () => {
  it('reads Store apps and registered paths, one item or many, and refuses an unanswered list', async () => {
    const run = async () => ({ succeeded: true, exitCode: 0, output: JSON.stringify({ store: { n: 'WhatsApp', r: 'F_cv1g1gvanyjgm!App' }, paths: [{ n: 'a.exe', r: '"C:\\a.exe"' }, { n: '', r: 'x' }] }) });
    expect((await readAppList(run, [])).entries).toEqual([{ name: 'WhatsApp', ref: 'F_cv1g1gvanyjgm!App', kind: 'store' }, { name: 'a.exe', ref: 'C:\\a.exe', kind: 'app_path' }]);
    await expect(readAppList(async () => ({ succeeded: false, exitCode: 1, output: 'denied' }), [])).rejects.toThrow('denied');
  });
  it('a shortcut name with a quote stays text', async () => {
    let script = '';
    await entryProgram({ name: 'x', ref: "C:\\O'Neil’s.lnk", kind: 'shortcut' }, async (s) => { script = s; return { succeeded: true, exitCode: 0, output: 'C:\\x.exe' }; });
    expect(script).toContain("'C:\\O''Neil’’s.lnk'");
  });
});
