import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BARGE_IN_DEFAULTS, createBargeDetector } from '../renderer-v2/src/bargeIn';

/** Feeds 64 ms buffers: [level, durationMs] segments. Returns the time it fired, or null. */
function run(segments: Array<[number, number]>, settings = {}): number | null {
  const det = createBargeDetector(settings);
  let t = 0;
  for (const [level, ms] of segments) {
    for (const end = t + ms; t < end; t += 64) if (det(level, t)) return t;
  }
  return null;
}

describe('Build 272: barge-in detector', () => {
  it('fires once the owner has really been talking for ~0.3 s, after the warm-up', () => {
    const at = run([[0.005, 600], [0.08, 600]]);
    expect(at).not.toBeNull();
    expect(at! - 576).toBeGreaterThanOrEqual(BARGE_IN_DEFAULTS.minSpeechMs); // speech began at the first buffer >= 600 ms
  });

  it('never fires on quiet echo, short noises (a cough, a clink) or during the warm-up', () => {
    expect(run([[0.012, 5000]])).toBeNull(); // leaked echo below the threshold
    expect(run([[0.005, 600], [0.2, 128], [0.005, 600], [0.2, 128], [0.005, 600]])).toBeNull(); // two short bursts
    expect(run([[0.3, 400], [0.005, 2000]])).toBeNull(); // loud only inside the warm-up
  });

  it('forgives short dips between syllables, and fires only once', () => {
    const det = createBargeDetector();
    const fired: number[] = [];
    const pattern: Array<[number, number]> = [[0.005, 600], [0.06, 192], [0.005, 128], [0.06, 192], [0.06, 2000]];
    let t = 0;
    for (const [level, ms] of pattern) for (const end = t + ms; t < end; t += 64) if (det(level, t)) fired.push(t);
    expect(fired).toHaveLength(1);
    expect(fired[0]).toBeLessThan(600 + 192 + 128 + 192); // the dip did not reset the count
  });

  it('the capture keeps echo cancellation on, uses short buffers and keeps the words before the trigger', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'voiceCapture.js'), 'utf8');
    expect(src).toMatch(/echoCancellation: wake \? false : true/);
    expect(src).toMatch(/autoGainControl: wake \|\| barge \? false : true/);
    expect(src).toMatch(/getMicStream\(\{ forWake: false, forBarge: Boolean\(bargeGate\) \}\)/);
    expect(src).toMatch(/createScriptProcessor\(bargeGate \? 1024 : 4096/);
    expect(src).toMatch(/PRE_ROLL_SAMPLES = Math\.round\(TARGET_RATE \* 0\.6\)/);
    expect(src).toMatch(/if \(!barged\) \{ finish\(null\); return; \}/); // an uninterrupted reply sends nothing
  });
});
