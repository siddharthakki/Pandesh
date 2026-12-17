/**
 * One real render: Piper speaks, FFmpeg draws a captured page (stubbed capture), animated words and a generated clip
 * that cannot be made because the GPU is busy. Skipped where FFmpeg or the voice is not on the PC.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { findPiper, produceNarratedVideo } from '../runtime/narratedVideo';

const piper = findPiper({ ...process.env, PANDESH_PIPER_DIR: path.resolve(__dirname, '..', '..', 'runtime', 'piper') });
const hasFfmpeg = (() => { try { return spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0; } catch { return false; } })();

describe.skipIf(!hasFfmpeg || !piper)('a narrated video with real scene types', () => {
  it('draws a page with a spotlight, animated words and a fallback, and says what it did', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-render-test-'));
    try {
    const page = path.join(tmp, 'page.png');
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=2560x2400', '-vf', 'drawbox=x=200:y=500:w=900:h=60:color=black:t=fill', '-frames:v', '1', page], { windowsHide: true });
    const outputDir = path.join(tmp, 'out');
    const r = await produceNarratedVideo({
      title: 'Render test', outputDir, music: false, orientation: 'landscape', targetSeconds: [8, 30],
      scenes: [
        { narration: 'Here is the page. It has one claim.', visual: '', url: 'https://example.com/', focus: ['claim => The claim', 'not on the page'] },
        { narration: 'Now some words.', visual: '', onScreenText: 'Words on screen' },
        { narration: 'A short clip would be nice here.', visual: 'a slow camera pan over a valley', kind: 'generated_video' },
      ],
    }, {
      piper,
      wakeComfy: async () => ({ started: false, ready: true, detail: 'stub ComfyUI' }),
      makeGpuRoom: async () => ({ note: 'another program holds the GPU', freeMiB: 1_000 }),
      captureWebPage: async (_url, texts) => ({ png: fs.readFileSync(page), cssWidth: 1280, cssHeight: 1200, scale: 2, boxes: texts.map((text, i) => ({ text, box: i === 0 ? { x: 100, y: 250, w: 450, h: 30 } : null })) }),
    });
    expect(fs.existsSync(r.video)).toBe(true);
    expect(r.verified).toBe(true);
    expect(r.scenes.map((s) => s.kind)).toEqual(['website', 'text', 'illustration']);
    expect(r.scenes[0].focusFound).toBe(1);
    expect(r.scenes[0].focusAsked).toBe(2);
    // what was asked for and not delivered is reported, not hidden
    expect(r.degraded).toBe(true);
    expect(r.incomplete.join(' ')).toMatch(/not found|only 1 of 2 requested highlights/);
    expect(r.incomplete.join(' ')).toMatch(/generated clip could not be made.*does not interrupt other programs/);
    // captions come from the real audio: every caption starts and ends where its sentence is spoken, in order, inside the video
    const stamps = [...fs.readFileSync(r.subtitles!, 'utf8').matchAll(/(\d+):(\d+):(\d+),(\d+) --> (\d+):(\d+):(\d+),(\d+)/g)].map((m) => [Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000, Number(m[5]) * 3600 + Number(m[6]) * 60 + Number(m[7]) + Number(m[8]) / 1000]);
    expect(stamps.length).toBe(3);
    for (let i = 0; i < stamps.length; i += 1) {
      expect(stamps[i][1]).toBeGreaterThan(stamps[i][0]);
      if (i) expect(stamps[i][0]).toBeGreaterThanOrEqual(stamps[i - 1][1]);
    }
    expect(stamps[stamps.length - 1][1]).toBeLessThanOrEqual(r.durationSec + 0.5);
    expect(r.durationSec).toBeGreaterThan(8);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 240_000);
});
