import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isPageToUse, lookQuestion, seenOnAPageToUse, ImprovementEnd, handOverNote, improveUntil, isFirstVersion, strangerIn, toPutRight, isDrawn, isLastLook, DRAWING, faultsIn, faultsThatStand, lookAtOwnWork, lookMessage, lookNote, picturesMade } from '../runtime/ownLook';
import type { Call } from '../runtime/turnFacts';
import { encodePng } from '../runtime/visualTarget';

let dir: string; const png = Buffer.alloc(400, 1);
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-look-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
describe('the end of the improving', () => {
  const py = { filePath: 'scene.py', find: 'a', replace: 'b' }, page = { filePath: 'gnome.html', find: 'a', replace: 'b' };
  it('a changed page is whole at once, but not before the time is up', () => { const e = new ImprovementEnd(); expect(e.after('write_file', page, false)).toBe(false); expect(e.after('write_file', page, true)).toBe(true); });
  it('a changed script has to run first', () => {
    const e = new ImprovementEnd(); for (let i = 0; i < 8; i++) expect(e.after('write_file', py, true)).toBe(false);
    expect(e.note).toMatch(/run the changed script/); expect(e.after('read_file', {}, true)).toBe(false); expect(e.after('run_checks', { command: 'blender' }, true)).toBe(true); expect(e.note).toBe('');
  });
  it('a check without a change ends nothing', () => { expect(new ImprovementEnd().after('run_checks', {}, true)).toBe(false); });
  it('a change made in Blender itself is whole at once', () => { expect(new ImprovementEnd().after('blender_run', {}, true)).toBe(true); });
});
const put = (name: string, agoMs = 0) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, png); const t = new Date(Date.now() - agoMs); fs.utimesSync(f, t, t); return f; };
const call = (tool: string, args: unknown): Call => ({ tool, args, status: 'completed', result: { content: [{ type: 'text', text: 'ok' }] } } as Call);
const ORDER = 'use blender to make a cosy cabin in the snow with a moon, as cabin.png';
const look = (answer: string, more: Partial<Parameters<typeof lookAtOwnWork>[0]> = {}) => { const asked: any[] = []; return { asked, run: () => lookAtOwnWork({ requestText: ORDER, root: dir, since: Date.now() - 60_000, calls: [call('blender_run', {})], pages: [], inspect: async (a) => { asked.push(a); return { ok: true, model: 'm', text: answer }; }, ...more }) }; };

describe('Pandesh looks at its own work', () => {
  it('the picture of this turn is shown beside the order, and the faults come back', async () => {
    const f = put('cabin.png'); put('old.png', 3_600_000);
    const l = look('- The moon is missing -> there should be a moon.\n- The roof is a cone -> a pitched roof.');
    const seen = await l.run();
    expect(l.asked.map((a) => a.kind)).toEqual(['own_work', 'own_work_check']); expect(l.asked[1].question).toBe('1. The moon is missing\n2. The roof is a cone'); expect(l.asked[0]).toMatchObject({ path: f, kind: 'own_work', onlyActive: true, question: expect.stringContaining('with a moon') });
    expect(seen![0].faults).toEqual(['The moon is missing -> there should be a moon.', 'The roof is a cone -> a pitched roof.']);
    expect(lookMessage(seen!, false)).toMatch(/cabin\.png:\n- The moon is missing[\s\S]*render or save it again under the same name/);
    expect(lookMessage(seen!, false)).toMatch(/as if it were your first one/);
    expect(lookNote(seen)).toBe('**Pandesh looked at it:** in cabin.png it still sees: The moon is missing; The roof is a cone.');
  });
  it('the copies that a build puts out are not looked at, a folder of that name without a program is', () => {
    const own = put('dist/assets/poster-1a2b.jpg'); expect(picturesMade(dir, 0, [])).toContain(own); fs.writeFileSync(path.join(dir, 'package.json'), '{}'); expect(picturesMade(dir, 0, [])).not.toContain(own);
  });
  it('drawings are found apart from pictures', () => { put('cabin.png'); const s = put('pelican.svg'); expect(picturesMade(dir, 0, [], DRAWING)).toEqual([s]); expect(picturesMade(dir, 0, [])).not.toContain(s); });
  it('of a page the person hears only what was measured', () => {
    const page = [{ file: 'todo.html', faults: ['There are no checkboxes'], measured: ['Earth (outside the picture)'] }] as never;
    expect(lookNote(page)).toBe('**Pandesh looked at it:** in todo.html it still sees: Earth (outside the picture).'); expect(lookNote([{ file: 'todo.html', faults: ['There are no checkboxes'] }] as never)).toBe('');
  });
  it('good work is not talked about', async () => { put('cabin.png'); const seen = await look('GOOD.').run(); expect(seen![0].faults).toEqual([]); expect(lookNote(seen)).toBe(''); });
  it('a page is looked at through its screenshot', async () => {
    const shot = put('.tmp/shot.png'); const l = look('GOOD', { requestText: 'build a 3d house in the browser, house.html', pages: [{ file: 'house.html', screenshot: shot }] });
    expect((await l.run())![0].file).toBe(path.join(dir, 'house.html')); expect(l.asked[0].path).toBe(shot);
  });
  it('nothing is looked at that was not made for the eye, was only brought here, or that nobody can see', async () => {
    put('scan.png');
    expect(await look('- x is wrong', { requestText: 'sort the inbox into folders' }).run()).toBeNull();
    expect(picturesMade(dir, 0, [call('move_file', { from: 'a/scan.png', to: 'b/' })])).toEqual([]);
    expect(await look('', { inspect: async () => ({ ok: false, reason: 'blind' }) }).run()).toBeNull();
  });
  it('a remark that a closer look rules out is taken back; an unclear or missing answer keeps it', async () => {
    expect(faultsThatStand(['a is wrong', 'b is wrong', 'c is wrong'], '1. a is fine | contradicts\n2. b is off | agrees')).toEqual(['b is wrong', 'c is wrong']);
    put('cabin.png'); const l = look('', { inspect: async (a) => ({ ok: true, model: 'm', text: a.kind === 'own_work' ? '- The flames are at the top -> below' : '1. The flames are at the bottom | contradicts' }) });
    expect((await l.run())![0].faults).toEqual([]);
    const blind = look('', { inspect: async (a) => (a.kind === 'own_work' ? { ok: true, model: 'm', text: '- The moon is missing' } : { ok: false, reason: 'busy' }) });
    expect((await blind.run())![0].faults).toEqual(['The moon is missing']);
  });
  it('a Blender scene is measured too: what the camera does not show is told, even when the look called it good', async () => {
    put('moon.png'); const scene = put('moon.blend'); const asked: string[] = [];
    const run = (answer: string, m: { not_whole?: string[]; loose?: string[] } | null) => look(answer, { measure: async (f) => { asked.push(f); return m; } }).run();
    const seen = await run('GOOD', { not_whole: ['Fin (cut off at the right)', 'Earth (outside the picture)'], loose: ['Hat (0.40 away from Head)'] });
    expect(asked).toEqual([scene]);
    expect(seen![0]).toMatchObject({ faults: [], measured: ['Earth (outside the picture)', 'Fin (cut off at the right)', 'Hat (0.40 away from Head), touches nothing'] });
    expect(lookMessage(seen!, false)).toMatch(/not a matter of taste\. Put this right first:\n\nmoon\.png:\n- Earth \(outside the picture\)[\s\S]*What Pandesh saw:\n\nNothing else at first sight/);
    expect(lookNote(seen)).toBe('**Pandesh looked at it:** in moon.png it still sees: Earth (outside the picture).');
    expect(lookNote(seen, 'a panda on the moon, with the earth in the sky')).toContain('Earth (outside the picture)'); expect(lookNote(seen, 'a panda on the moon')).toBe('');
    // An edge that is cut off is often wanted: alone it is no reason for another round.
    expect((await run('GOOD', { not_whole: ['Fin (cut off at the right)'] }))![0].measured).toBeUndefined();
    expect((await run('- The panda has no ears', { not_whole: ['Fin (cut off at the right)'] }))![0].measured).toEqual(['Fin (cut off at the right)']);
    expect((await run('GOOD', { loose: ['Earth + Atmosphere (1.23 away from Ground)', 'Star_42 (0.65 away from Star_37)'] }))![0].measured).toBeUndefined();
    expect((await run('GOOD', null))![0].measured).toBeUndefined();
  });
  it('two rounds at most, and none once five minutes are over', () => {
    expect([isLastLook(0, 60_000), isLastLook(1, 200_000)]).toEqual([false, false]);
    expect([isLastLook(2, 60_000), isLastLook(0, 301_000)]).toEqual([true, true]);
  });
  it('knows work that is drawn from a report or a form', () => {
    for (const t of ['make me storm.html: an animated picture of a lighthouse', 'use blender to make a panda on the moon', 'zeichne mir eine Schnecke als snail.svg', 'build a 3d scene of a village', 'a comic with six panels', 'make me fireworks.html for new year: a night city at a river, and above it a big colourful fireworks show', 'a little silent film as film.html, about one minute long']) expect(isDrawn(t), t).toBe(true);
    for (const t of ['write report.html with the sales per month', 'change the phone number on contact.html', 'put these prices into a table', 'write a letter to the landlord', 'make films.html, a list of the films I have seen with a rating']) expect(isDrawn(t), t).toBe(false);
  });
  it('a drawn page is looked at in its moments: the fault is told with the moment it belongs to', async () => {
    const page = path.join(dir, 'pip.html'); fs.writeFileSync(page, '<p>x</p>'); const shot = put('.tmp/shot.png'); const sheet = put('.tmp/sheet.png');
    const asked: any[] = []; const requestText = 'make me pip.html, a story with a drawn picture on every page';
    const run = (text: string) => lookAtOwnWork({ requestText: text, root: dir, since: Date.now() - 60_000, calls: [call('write_file', {})], pages: [{ file: 'pip.html', screenshot: shot }],
      moments: async () => [{ file: sheet, moments: [{ when: '1 s after opening', text: 'Hello' }, { when: 'after pressing "Fly"', text: 'The sleigh flies!' }] }],
      inspect: (async (q: any) => { asked.push(q); return { ok: true, model: 'm', text: q.kind === 'own_work' ? '- 1: The moon is square -> a round moon\n- 2: The sleigh is cut off at the top -> show all of it' : '1. a round moon | contradicts\n2. a sleigh at the edge | agrees' }; }) as never });
    const seen = await run(requestText);
    expect(asked[0]).toMatchObject({ path: sheet, kind: 'own_work' }); expect(asked[0].question).toContain('2: after pressing "Fly". The page says: "The sleigh flies!"');
    expect(asked[1].question).toBe('1. In the picture with the yellow number 1: The moon is square\n2. In the picture with the yellow number 2: The sleigh is cut off at the top');
    expect(seen![0].faults).toEqual(['after pressing "Fly": The sleigh is cut off at the top -> show all of it']);
    const tells = await lookAtOwnWork({ requestText, root: dir, since: 0, calls: [call('write_file', {})], pages: [{ file: 'pip.html', screenshot: shot }], moments: async () => [{ file: sheet, moments: [{ when: '1 s', text: '' }, { when: '2 s', text: '' }] }], inspect: (async (q: any) => ({ ok: true, model: 'm', text: q.kind === 'own_work' ? '- 1: A round moon is displayed\n- 2: The button is there -> This is correct' : '' })) as never });
    expect(tells![0].faults).toEqual([]);
    asked.length = 0; await run('make me pip.html, a page with our opening hours'); expect(asked[0].path).toBe(shot);
  });
  it('a murky picture is told as measured, also when the look called it good; a night scene with light in it is not', async () => {
    const paint = (lit: number) => { const data = Buffer.alloc(200 * 100 * 4, 255); for (let i = 0; i < 20_000; i++) data.fill(i < 1_000 ? lit : 30, i * 4, i * 4 + 3); fs.writeFileSync(path.join(dir, 'cabin.png'), encodePng({ width: 200, height: 100, data })); };
    paint(80); const seen = await look('GOOD').run();
    expect(seen![0].measured![0]).toMatch(/murky: hardly a point in it is brighter than 80 of 255/); expect(lookMessage(seen!, false)).toMatch(/Put this right first:[\s\S]*- the picture is murky/);
    paint(200); expect((await look('GOOD').run())![0].measured).toBeUndefined();
  });
  it('without a scene of this turn nothing is measured', async () => { put('moon.png'); put('old.blend', 3_600_000); let n = 0; await look('GOOD', { measure: async () => { n++; return null; } }).run(); expect(n).toBe(0); });
  it('somebody who does not know the order looks too, and what is plainly odd to them is reason for another round', async () => {
    put('cabin.png'); const said = 'I see: a city at night, and above it the same city.\nI see: a panda below.\n- The city hangs upside down from the top.\n- The panda is small.'; const asked: any[] = [];
    const run = (blind: boolean, text = said) => look('', { blind, inspect: async (a) => { asked.push(a); return { ok: true, model: 'm', text: a.kind === 'own_work_blind' ? text : 'GOOD' }; } }).run();
    const seen = await run(true); expect(asked[1]).toMatchObject({ kind: 'own_work_blind' }); expect(asked[1].question).not.toMatch(/cabin|moon/);
    expect(seen![0].stranger).toEqual([{ sees: 'a city at night, and above it the same city. a panda below.', odd: ['The city hangs upside down from the top.', 'The panda is small.'] }]);
    expect(toPutRight(seen!)).toEqual(['The city hangs upside down from the top.']);
    expect(lookMessage(seen!, false)).toMatch(/NOT told the order[\s\S]*cabin\.png: "a city at night[\s\S]*- The city hangs upside down[\s\S]*cannot be recognised/);
    expect(lookNote(seen)).toBe(''); // it goes to the maker, not to the person
    expect(toPutRight((await run(true, 'I see: a cabin.\n- nothing'))!)).toEqual([]); expect(strangerIn('')).toBeNull();
    asked.length = 0; expect((await run(false))![0].stranger).toBeUndefined(); expect(asked.map((a) => a.kind)).toEqual(['own_work']);
  });
  it('after a long plan the time to improve is counted from the first version, but it ends', () => {
    expect([improveUntil(null), improveUntil(60_000), improveUntil(200_000), improveUntil(900_000)]).toEqual([300_000, 300_000, 370_000, 450_000]);
    expect([isLastLook(1, 1000), isLastLook(1, 1000, 300_000, true), isLastLook(0, 1000, 300_000, true)]).toEqual([false, true, false]);
    expect([isLastLook(0, 360_000, improveUntil(200_000)), isLastLook(0, 380_000, improveUntil(200_000))]).toEqual([false, true]);
    expect([handOverNote(390_000, true, improveUntil(200_000)), handOverNote(410_000, true, improveUntil(200_000)).slice(0, 5)]).toEqual(['', 'TIME:']);
  });
  it('knows the first version of a work from a note and a small try', () => {
    const page = 'x'.repeat(3000);
    expect([isFirstVersion('write_file', { filePath: 'moon.html', content: page }), isFirstVersion('write_file', { filePath: 'scene.py', content: page }), isFirstVersion('blender_run', { ops: Array(20).fill({}) })]).toEqual([true, true, true]);
    expect([isFirstVersion('write_file', { filePath: 'moon.html', content: '<html>' }), isFirstVersion('write_file', { filePath: 'plan.md', content: page }), isFirstVersion('blender_run', { ops: [{}] }), isFirstVersion('read_file', { filePath: 'moon.html' })]).toEqual([false, false, false, false]);
  });
  it('after five and a half minutes it is time to hand over', () => { expect(handOverNote(200_000, true)).toBe(''); expect(handOverNote(400_000, false)).toBe(''); expect(handOverNote(400_000, true)).toMatch(/^TIME: 7 minutes/); });
  it('a page to use is judged by its looks: what it does was tried, and it is empty before anybody used it', () => {
    const todo = 'todo-app.html loses everything when I close it. And I want to tick things off.';
    expect([isPageToUse(todo, 'todo-app.html'), isPageToUse(todo, 'plan.png'), isPageToUse('Draw a rocket in space as rocket.html', 'rocket.html')]).toEqual([true, false, false]);
    expect(lookQuestion(todo, 'x/todo-app.html')).toMatch(/page to use.*Judge only how it is laid out/); expect(lookQuestion('Draw a cat', 'cat.png')).not.toMatch(/page to use/);
    expect(seenOnAPageToUse(['The app does not show any mechanism for persistence', 'There are no checkboxes visible next to the task area', 'The progress bar shows 450 ml consumed even though the page is supposed to be in its initial state', 'The button overlaps the text field -> move it down', 'The heading is cut off at the right edge'])).toEqual(['The button overlaps the text field -> move it down', 'The heading is cut off at the right edge']);
  });
  it('reads lists, not prose', () => { expect(faultsIn('GOOD')).toEqual([]); expect(faultsIn('The picture is nice overall.')).toEqual([]); expect(faultsIn('1. The door floats beside the wall')).toEqual(['The door floats beside the wall']); });
});
