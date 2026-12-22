import { describe, expect, it } from 'vitest';
import { findAppToOpen } from '../runtime/appNames';
import { instantReply, parseInstantCommand, settleInstantCommand } from '../runtime/instantCommand';

const v = (args: object) => ({ tool: 'windows_volume', args });
const k = (key: string) => ({ tool: 'windows_media_key', args: { key } });
const web = (url: string) => ({ tool: 'open_in_my_browser', args: { kind: 'web', url } });

describe('commands that need no model', () => {
  it.each<[string, object]>([
    ['Set the volume to 20%', v({ action: 'set', level: 20 })], ['volume 35', v({ action: 'set', level: 35 })], ['Hey Pandesh, turn the volume down to 15 percent please', v({ action: 'set', level: 15 })],
    ['Turn the volume up a bit.', v({ action: 'up', step: 10 })], ['turn down the volume', v({ action: 'down' })], ['turn the volume up by 5', v({ action: 'up', step: 5 })], ['lower the volume', v({ action: 'down' })], ['louder', v({ action: 'up' })],
    ['Mute', v({ action: 'mute' })], ['unmute the sound', v({ action: 'unmute' })], ['Can you mute the volume?', v({ action: 'mute' })], ["What's the volume?", v({ action: 'get' })],
    ['Lautstärke auf 30 Prozent', v({ action: 'set', level: 30 })], ['Stell die Lautstärke auf 30%', v({ action: 'set', level: 30 })], ['mach die Lautstärke etwas runter', v({ action: 'down', step: 10 })], ['Mach es bitte lauter', v({ action: 'up' })], ['lauter', v({ action: 'up' })], ['Ton aus', v({ action: 'mute' })], ['Ton an', v({ action: 'unmute' })], ['Wie hoch ist die Lautstärke?', v({ action: 'get' })],
    ['set the screen brightness to 60', { tool: 'windows_brightness', args: { action: 'set', level: 60 } }], ['What is the screen brightness?', { tool: 'windows_brightness', args: { action: 'get' } }],
    ['Pause the music', k('pause')], ['resume the music', k('play')], ['Stop the music', k('stop')], ['next song', k('next')], ['skip this track', k('next')], ['previous track', k('previous')], ['Nächstes Lied', k('next')], ['Musik pausieren', k('pause')],
    ['Open Calculator', { tool: 'open_app', args: { name: 'Calculator' } }], ['please launch the VS Code app', { tool: 'open_app', args: { name: 'VS Code' } }], ['Open File Explorer', { tool: 'open_app', args: { name: 'File Explorer' } }], ['Öffne Spotify', { tool: 'open_app', args: { name: 'Spotify' } }], ['Kannst du bitte den Taschenrechner öffnen?', { tool: 'open_app', args: { name: 'Taschenrechner' } }],
    ['open youtube', { tool: 'open_app', args: { name: 'youtube' }, site: 'https://www.youtube.com/' }], ['open example.com', { tool: 'open_app', args: { name: 'example.com' }, site: 'https://example.com' }], ['open https://paint.net', web('https://paint.net')], ['open paint.net/download', web('https://paint.net/download')], ['go to battle.net', web('https://battle.net')], ['go to https://example.com/docs', web('https://example.com/docs')], ['geh auf Kleinanzeigen', web('https://www.kleinanzeigen.de/')],
  ])('%s', (text, expected) => {
    expect(parseInstantCommand(text)).toEqual(expected);
  });

  it.each([
    'set the volume to 150', 'volume up 20', 'volume up?', 'what is the volume of a sphere?', 'turn it up', 'mute the conversation with Anna', 'Why is the volume so low?', 'Set the volume to 20 and open Spotify',
    'pause', 'stop', 'next', 'play some music', 'continue the video', 'stop the music at 10', 'pause the mission',
    'open the report', 'open report.pdf', 'open README.md', 'open notes', 'open settings', 'open my calendar', 'open gmail', 'open my downloads folder', 'open chrome and search for cats', 'open Word with a new document',
    'open a new tab', 'open the file', 'open it', 'open C:\\Windows\\notepad.exe', 'open example.com and sign in', 'open example.com?token=abc', 'open notepad, type hello', 'should I open Chrome?', 'open chrome?', 'open\nchrome', 'go to sleep', 'open "Calculator"', 'Öffne die Datei Rechnung', '',
  ])('goes to the model: %s', (text) => {
    const got = parseInstantCommand(text);
    if (text === 'open the report') { expect(got).toMatchObject({ tool: 'open_app' }); return; } // settled below: no such app, so the model decides
    expect(got).toBeNull();
  });

  it('an app name runs only when exactly that app is installed; a site of that name otherwise; anything else is the model\'s', async () => {
    const find = async (n: string) => (n === 'vs code' ? { ok: true, name: 'Visual Studio Code', strong: true } : n === 'report' ? { ok: true, name: 'Error Reporter', strong: false } : n === 'photo' ? { ok: false, reason: 'more than one program matches' } : { ok: false, reason: 'no program file found' });
    const settle = (t: string) => settleInstantCommand(parseInstantCommand(t)!, find);
    expect(await settle('open vs code')).toEqual({ tool: 'open_app', args: { name: 'Visual Studio Code' } });
    expect(await settle('open the report')).toBeNull();
    expect(await settle('open photo')).toBeNull();
    expect(await settle('open kleinanzeigen')).toEqual(web('https://www.kleinanzeigen.de/'));
    expect(await settle('open frobnicator')).toBeNull();
    expect(await settle('mute')).toEqual(v({ action: 'mute' }));
  });

  it.each(['Paint.NET', 'Battle.net', 'draw.io'])('"open %s": the app when it is installed, else the address', async (name) => {
    const listed = (names: string[]) => (n: string) => findAppToOpen(n, {
      list: async () => ({ readAt: Date.now(), entries: names.map((x) => ({ name: x, ref: `C:\\Menu\\${x}.lnk`, kind: 'shortcut' as const })) }),
      program: async (e) => ({ file: `C:\\Apps\\${e.name}.exe`, process: `${e.name}.exe` }), path: () => null, exists: () => true,
    });
    const command = parseInstantCommand(`open ${name}`)!;
    expect(await settleInstantCommand(command, listed([name, 'Paint', 'Word']))).toEqual({ tool: 'open_app', args: { name } });
    expect(await settleInstantCommand(command, listed(['Paint', 'Word']))).toEqual(web(`https://${name}`));
    // A similar name is not that app: the address was written out.
    expect(await settleInstantCommand(command, listed([`${name} Helper`, `${name} Tools`]))).toEqual(web(`https://${name}`));
  });

  it('the reply leaves out what a tool tells the model', () => {
    expect(instantReply('NOT OPENED: Pandesh does not open shells. Nothing was opened; tell the user so.')).toBe('Not opened: Pandesh does not open shells.');
    expect(instantReply('Asked your default browser to open example.com. I cannot see the page, so I cannot confirm it loaded; tell the owner it was requested.')).toBe('Asked your default browser to open example.com.');
    expect(instantReply("Opened Calculator on the user's screen (checked).")).toBe('Opened Calculator on your screen (checked).');
    expect(instantReply('Volume 20% -> 30%, read back from Windows.')).toBe('Volume 20% -> 30%, read back from Windows.');
    expect(instantReply('NOT DONE: the user declined this action, so nothing was done. Do not claim it happened and do not retry it unless they ask again.')).toBe('Not done: the user declined this action, so nothing was done.');
  });
});
