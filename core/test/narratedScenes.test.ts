/**
 * Scene types for the narrated video: which one a scene gets, where the camera goes, and that every filter it writes
 * is something FFmpeg really accepts (rendered for a second or two when FFmpeg is on the PC).
 */
import { afterAll, describe, it, expect, beforeAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  boomerangFitFilter, balancedLines, cameraWindows, chooseSceneKind, parseFocus, shortLabel, closeWidthFor, coverMoveFilter, joinMovesGraph, planWebSegments, spotlightMoveFilter, textSceneFilter, transitionFor,
} from '../runtime/narratedScenes';
import { sitesOf } from '../runtime/mediaProduction';
import { LTX_NEEDED_MIB, buildLtxVideoWorkflow, ltxFrames } from '../runtime/ltxWorkflow';
import { validateWorkflow, type ObjectInfo } from '../runtime/comfyWorkflows';
import { createMediaProductionAdapter } from '../runtime/mediaProduction';
import { BUILTIN_AGENTS, checkEgress, chiefDelegationScope, deriveScope, isToolAllowed } from '../domain/agents';

describe('what a scene shows is chosen from what it is given', () => {
  const base = { narration: 'x', visual: '' };
  it('real material beats a generated picture', () => {
    expect(chooseSceneKind({ ...base, url: 'https://example.com/a' }).kind).toBe('website');
    expect(chooseSceneKind({ ...base, file: 'C:\\demo\\run.mp4' }).kind).toBe('clip');
    expect(chooseSceneKind({ ...base, file: 'C:\\demo\\ui.PNG' }).kind).toBe('screenshot');
    expect(chooseSceneKind({ ...base, onScreenText: 'Try it free' }).kind).toBe('text');
    expect(chooseSceneKind({ ...base, visual: 'a rabbit by a stream' }).kind).toBe('illustration');
  });
  it('words on screen do not replace a picture that was described', () => {
    expect(chooseSceneKind({ ...base, visual: 'a rabbit by a stream', onScreenText: 'Pip' }).kind).toBe('illustration');
    expect(chooseSceneKind({ ...base, visual: 'a big title card', onScreenText: 'Pandesh' }).kind).toBe('text');
  });
  it('a requested type is honoured only when the scene has what it needs', () => {
    expect(chooseSceneKind({ ...base, kind: 'website' }).kind).toBe('illustration');
    expect(chooseSceneKind({ ...base, kind: 'website', url: 'https://example.com' }).kind).toBe('website');
    // a requested type the file cannot be falls back to what the file is
    expect(chooseSceneKind({ ...base, kind: 'clip', file: 'a.png' }).kind).toBe('screenshot');
  });
  it('a scene that asks for movement and has nothing real to show gets a generated clip; a still scene gets a picture', () => {
    expect(chooseSceneKind({ ...base, visual: 'a slow camera pan over a snowy valley' }).kind).toBe('generated_video');
    expect(chooseSceneKind({ ...base, visual: 'waves rolling onto a beach' }).kind).toBe('generated_video');
    expect(chooseSceneKind({ ...base, visual: 'a red door in a white wall' }).kind).toBe('illustration');
    expect(chooseSceneKind({ ...base, visual: 'a slow pan over a valley', file: 'C:\\x\\run.mp4' }).kind).toBe('clip');
    expect(chooseSceneKind({ ...base, kind: 'generated_video' }).kind).toBe('generated_video');
  });
  it('transitions rotate and never run out', () => {
    expect(transitionFor(0)).toBe('fade');
    expect(new Set(Array.from({ length: 16 }, (_, i) => transitionFor(i))).size).toBeGreaterThan(4);
  });
});

describe('the camera', () => {
  const frame = { w: 1920, h: 1080 };
  const page = { w: 2560, h: 3000 };
  it('windows keep the video aspect, stay on the page and contain the box', () => {
    const box = { x: 140, y: 1090, w: 760, h: 70 };
    const { start, end } = cameraWindows(box, page, frame, closeWidthFor(box, page.w), 1800);
    for (const w of [start, end]) {
      expect(w.x).toBeGreaterThanOrEqual(0);
      expect(w.y).toBeGreaterThanOrEqual(0);
      expect(w.x + w.w).toBeLessThanOrEqual(page.w);
      expect(w.y + w.h).toBeLessThanOrEqual(page.h);
      expect(Math.abs(w.w / w.h - frame.w / frame.h)).toBeLessThan(0.02);
    }
    expect(start.x).toBeLessThanOrEqual(box.x);
    expect(start.y).toBeLessThanOrEqual(box.y);
    expect(start.y + start.h).toBeGreaterThanOrEqual(box.y + box.h);
    expect(end.w).toBeLessThan(start.w);
  });
  it('a page shorter than the window still gives a valid window', () => {
    const { start } = cameraWindows({ x: 10, y: 10, w: 50, h: 20 }, { w: 1000, h: 300 }, frame, 600, 900);
    expect(start.h).toBeLessThanOrEqual(300);
    expect(start.w).toBeGreaterThan(0);
  });
  it('plans one move per found text, and one overview when none was found; the scene length is kept', () => {
    const boxes = [{ box: { x: 100, y: 300, w: 400, h: 60 }, label: 'a' }, { box: { x: 100, y: 900, w: 400, h: 60 }, label: 'b' }, { box: { x: 100, y: 1500, w: 400, h: 60 }, label: 'c' }];
    const three = planWebSegments({ boxes, page, frame, seconds: 9 });
    expect(three).toHaveLength(3);
    expect(three[0].seconds * 3 - 0.3 * 2).toBeCloseTo(9, 5);
    const none = planWebSegments({ boxes: [], page, frame, seconds: 5 });
    expect(none).toHaveLength(1);
    expect(none[0].seconds).toBeCloseTo(5, 5);
    expect(none[0].zoomTo).toBeGreaterThan(1);
  });
  it('joins moves with slides at the right offsets', () => {
    expect(joinMovesGraph(1, 3).graph).toBe('');
    const g = joinMovesGraph(3, 3.2);
    expect(g.graph.split(';')).toHaveLength(2);
    expect(g.graph).toContain('offset=2.900');
    expect(g.graph).toContain('offset=5.800');
    expect(g.out).toBe('[m2]');
  });
  it('labels are made safe for a filter and capped', () => {
    const f = spotlightMoveFilter({ seconds: 3, window: { x: 0, y: 0, w: 1920, h: 1080 }, box: { x: 100, y: 100, w: 300, h: 50 }, label: "it's: 50% off \\ now", zoomTo: 1.4 }, { w: 1920, h: 1080 });
    expect(f).not.toMatch(/NaN|undefined/);
    expect(f).toMatch(/text='IT S 50 OFF NOW'/);
    expect(f).toContain('zoompan');
  });
});

describe('labels and headlines', () => {
  it('a long page text becomes a short label, cut at a word, unless a label was given', () => {
    expect(shortLabel('Download for Windows')).toBe('Download for Windows');
    const l = shortLabel('it fixes code, researches with sources, remembers what matters and makes pictures and videos');
    expect(l.length).toBeLessThanOrEqual(33);
    expect(l.endsWith('...')).toBe(true);
    expect(parseFocus('Download for Windows => Free download')).toEqual({ text: 'Download for Windows', label: 'Free download' });
    expect(parseFocus('real runs you can watch')).toEqual({ text: 'real runs you can watch', label: 'real runs you can watch' });
  });
  it('headlines break into balanced lines, never one word alone when it can be avoided', () => {
    expect(balancedLines('Your PC. Your AI team.')).toEqual(['Your PC.', 'Your AI team.']);
    expect(balancedLines('Pandesh. Free. Open source. Yours.')).toEqual(['Pandesh. Free.', 'Open source. Yours.']);
    expect(balancedLines('Hello')).toEqual(['Hello']);
    expect(balancedLines('a b c d e f g h i j k l m n o p q r s t u v w x y z a b c d e f g h i j k l m n o p q r s t u v w x y z', 20, 4).length).toBeLessThanOrEqual(4);
  });
});

describe('the generated clip workflow', () => {
  it('uses 8n+1 frames, the right size for the orientation, and sets the prompt and seeds', () => {
    for (const seconds of [1, 3, 5.2, 9]) expect((ltxFrames(seconds) - 1) % 8).toBe(0);
    expect(ltxFrames(100)).toBe(169);
    const wf = buildLtxVideoWorkflow({ prompt: 'a snowy valley', seconds: 5, orientation: 'landscape', seed: 7 });
    expect(wf['6'].inputs.text).toContain('a snowy valley');
    expect(wf['9'].inputs).toMatchObject({ width: 448, height: 256, length: ltxFrames(5) });
    expect(wf['10'].inputs.frames_number).toBe(ltxFrames(5));
    expect(wf['13'].inputs.noise_seed).toBe(7);
    expect(wf['21'].inputs.noise_seed).toBe(7);
    const tall = buildLtxVideoWorkflow({ prompt: 'x', seconds: 5, orientation: 'portrait', seed: 1 });
    expect(tall['9'].inputs).toMatchObject({ width: 256, height: 448 });
    expect(LTX_NEEDED_MIB).toBeGreaterThan(8_000);
  });
  it('a missing model or node is named, so the scene falls back instead of failing', () => {
    const wf = buildLtxVideoWorkflow({ prompt: 'x', seconds: 3, orientation: 'landscape', seed: 1 });
    expect(validateWorkflow(wf, {} as ObjectInfo)[0]).toMatch(/is not installed in this ComfyUI/);
  });
});

describe('what the tool accepts and what it will open', () => {
  it('lists the sites a production will open, one per host', () => {
    expect(sitesOf([{ narration: 'a', visual: '', url: 'https://example.com/a' }, { narration: 'b', visual: '', url: 'https://example.com/b' }, { narration: 'c', visual: '', url: 'https://other.org' }, { narration: 'd', visual: '' }])).toEqual(['example.com', 'other.org']);
  });
  it('the approval names the sites', async () => {
    const adapter = createMediaProductionAdapter({});
    const shown = await adapter.prepare!('media_produce_video', { title: 'T', scenes: [{ narration: 'Look at the site.', visual: '', url: 'https://example.com/x', focus: ['Download'] }] });
    expect(shown).toMatchObject({ opensSites: ['example.com'] });
  });
  it('a video with a web page counts as going online: Studio needs the user\'s OK, an offline agent cannot, and no web tool opens up', () => {
    const studio = deriveScope(BUILTIN_AGENTS.find((a) => a.id === 'studio')!, 'D:\\work', chiefDelegationScope('D:\\work'));
    const pictures = { title: 'T', scenes: [{ narration: 'x', visual: 'a beach' }] };
    expect(checkEgress(studio, 'media_produce_video', pictures)).toMatchObject({ allowed: true, network: false });
    const withSite = { title: 'T', scenes: [{ narration: 'x', visual: '', url: 'https://example.com' }] };
    expect(checkEgress(studio, 'media_produce_video', withSite)).toMatchObject({ allowed: true, needsApproval: true, network: true });
    const reviewer = deriveScope(BUILTIN_AGENTS.find((a) => a.id === 'reviewer')!, 'D:\\work', chiefDelegationScope('D:\\work'));
    expect(checkEgress(reviewer, 'media_produce_video', withSite)).toMatchObject({ allowed: false });
    expect(isToolAllowed(studio, 'web_research').allowed).toBe(false);
    expect(isToolAllowed(studio, 'browser_open_site').allowed).toBe(false);
  });
});

const hasFfmpeg = (() => { try { return spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0; } catch { return false; } })();

describe.skipIf(!hasFfmpeg)('every filter is accepted by FFmpeg', () => {
  const frame = { w: 640, h: 360 };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-scenes-test-'));
  const png = path.join(dir, 'page.png');
  const font = ['C:\\Windows\\Fonts\\segoeuib.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'].find((f) => fs.existsSync(f));
  const ff = (args: string[]) => execFileSync('ffmpeg', ['-y', '-v', 'error', ...args], { cwd: dir, windowsHide: true, stdio: 'pipe' });
  const probe = (file: string) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(dir, file)], { windowsHide: true }).toString().trim());
  afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  // Setup runs in beforeAll: a skipped describe still runs its body while collecting, and ffmpeg may be missing (CI).
  beforeAll(() => {
  if (font) fs.copyFileSync(font, path.join(dir, 'font.ttf'));
  // a tall fake "page": white with a few dark bars
  ff(['-f', 'lavfi', '-i', 'color=c=white:s=1280x1800', '-vf', 'drawbox=x=100:y=400:w=500:h=40:color=black:t=fill,drawbox=x=100:y=900:w=600:h=40:color=black:t=fill', '-frames:v', '1', png]);
  });

  it('a website scene: moves, spotlight, label, slide, and the length comes out as planned', () => {
    const segs = planWebSegments({ boxes: [{ box: { x: 100, y: 400, w: 500, h: 40 }, label: 'first claim' }, { box: { x: 100, y: 900, w: 600, h: 40 }, label: 'second claim' }], page: { w: 1280, h: 1800 }, frame, seconds: 4 });
    const filters = segs.map((s, k) => `[${k}:v]${spotlightMoveFilter(s, frame)}[v${k}]`);
    const joined = joinMovesGraph(segs.length, segs[0].seconds);
    ff([...segs.flatMap((s) => ['-loop', '1', '-framerate', '30', '-t', s.seconds.toFixed(3), '-i', png]), '-filter_complex', [...filters, joined.graph.replace(/\[(\d+):v\]/g, '[v$1]')].join(';'), '-map', joined.out, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', 'web.mp4']);
    expect(probe('web.mp4')).toBeGreaterThan(3.8);
    expect(probe('web.mp4')).toBeLessThan(4.3);
  });
  it('a picture file and footage get a camera move of the planned length', () => {
    ff(['-loop', '1', '-framerate', '30', '-t', '2', '-i', png, '-vf', coverMoveFilter(frame, 2, 0, false), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', 'pic.mp4']);
    expect(probe('pic.mp4')).toBeGreaterThan(1.8);
    expect(probe('pic.mp4')).toBeLessThan(2.3);
    ff(['-stream_loop', '-1', '-t', '2', '-i', 'pic.mp4', '-vf', coverMoveFilter(frame, 2, 1, true), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-t', '2', 'clip.mp4']);
    expect(probe('clip.mp4')).toBeGreaterThan(1.8);
    expect(probe('clip.mp4')).toBeLessThan(2.3);
  });
  it('a short generated clip is stretched to the scene by playing it forward and back', () => {
    ff(['-loop', '1', '-framerate', '24', '-t', '1', '-i', png, '-vf', 'scale=320:180', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', 'gen.mp4']);
    ff(['-i', 'gen.mp4', '-filter_complex', boomerangFitFilter(frame, 3.5), '-map', '[v]', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an', '-t', '3.5', 'fit.mp4']);
    expect(probe('fit.mp4')).toBeGreaterThan(3.3);
    expect(probe('fit.mp4')).toBeLessThan(3.8);
  });
  it.skipIf(!font)('animated words', () => {
    const t = textSceneFilter('Try Pandesh today', frame, 2);
    fs.writeFileSync(path.join(dir, 'headline.txt'), t.textFile, 'utf8');
    ff(['-f', 'lavfi', '-t', '2', '-i', `color=c=black:s=${frame.w}x${frame.h}:r=30`, '-vf', t.filter, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', 'text.mp4']);
    expect(probe('text.mp4')).toBeGreaterThan(1.8);
  });
});
