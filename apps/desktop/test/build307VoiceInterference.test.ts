import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

// Build 305 live acceptance (2026-12-08): talk in the room while the Stage read a reply aloud counted as "talking over
// Pandesh". The Stage cancelled the running task and sent what it heard ("Yeah, yeah.", "I'm trying to find a rap.") as a
// new request: four scenarios were cancelled, and Core's log shows each cancel 1-2 s before the spoken request.
const root = path.join(__dirname, '..', '..', '..');
const stage = fs.readFileSync(path.join(root, 'apps', 'desktop', 'renderer-v2', 'src', 'stage', 'live', 'LiveStage.tsx'), 'utf8');
const harness = fs.readFileSync(path.join(root, 'acceptance', 'live-acceptance', 'installed-path.mjs'), 'utf8');

describe('talking over Pandesh while a task runs does not cancel the task', () => {
  it('the barge-in transcript is queued behind the running task, never used to replace it', () => {
    expect(stage).toMatch(/if \(wasBarge && latest\.current\.running && !needsReview\) \{ void queueBehindRunning\(text, voiceTurnId\); return; \}/);
    expect(stage).not.toMatch(/replaceRunning/);
    const queue = stage.slice(stage.indexOf('const queueBehindRunning'), stage.indexOf('const queueBehindRunning') + 600);
    expect(queue).toMatch(/api\.submitTask\(text, undefined, voiceTurnId\)/);
    expect(queue).not.toMatch(/cancelTask/);
  });

  it('what is heard cancels a task only as a spoken "stop" command (the Stop buttons are separate)', () => {
    const handler = stage.slice(stage.indexOf('onTranscript: (text, needsReview'), stage.indexOf('const pendingReview'));
    expect(handler).toMatch(/const cmd = voiceCommand\(text/);
    expect(handler).not.toMatch(/cancelTask/);
    const command = stage.slice(stage.indexOf('const onVoiceCommand'), stage.indexOf('const vstate'));
    expect(command).toMatch(/api\.cancelTask\(running\)/);
  });
});

describe('a chat on a cloud model offers one click to ask a local model instead (owner, option 1)', () => {
  const chat = fs.readFileSync(path.join(root, 'apps', 'desktop', 'renderer-v2', 'src', 'Chat.tsx'), 'utf8');
  it('shows the button under the last reply only while the chat is on a cloud model and nothing runs', () => {
    expect(chat).toMatch(/const localRetry = Boolean\(snapshot\?\.cloud\?\.selectedModel\) && !runningHere && !snapshot\?\.running;/);
    expect(chat).toMatch(/\{localRetry && m\.id === lastAssistantId && \(/);
    expect(chat).toMatch(/>Ask a local model instead<\/button>/);
  });
  it('switches to Auto (or the first local model Core offers) and sends the last message again', () => {
    const fn = chat.slice(chat.indexOf('const askLocally'), chat.indexOf('const stop = async'));
    expect(fn).toMatch(/o\.value === AUTO_MODEL && !o\.disabled\) \?\? menu\.options\.find\(\(o\) => o\.group === 'local' && o\.value && !o\.disabled\)/);
    expect(fn).toMatch(/await api\.selectModel\(local\.value\)/);
    expect(fn).toMatch(/await submitNow\(lastUser\.content\)/);
    // A failed switch sends nothing (the message would otherwise go to the cloud model again).
    const switchLine = fn.slice(fn.indexOf('await api.selectModel(local.value)'), fn.indexOf('await submitNow'));
    expect(switchLine).toMatch(/catch \(err\) \{ setNotice\(.+\); return; \}/);
  });
});

describe('live acceptance keeps the microphone out of the run', () => {
  it('turns Stage barge-in off and mutes the wake word before the scenarios, and refuses to run if it cannot', () => {
    expect(harness).toMatch(/cleanup\.microphone = await quietMicrophone\(\);\s+if \(!cleanup\.microphone\.quiet\) throw new Error/);
    expect(harness).toMatch(/localStorage\.setItem\(\$\{JSON\.stringify\(BARGE_KEY\)\}, '0'\)/);
    expect(harness).toMatch(/D\('setWakeWordMuted\(true\)'/);
    expect(harness.indexOf('cleanup.microphone = await quietMicrophone()')).toBeLessThan(harness.indexOf('// 3. scenarios'));
  });

  it('puts both settings back in cleanup and reports it if they were not', () => {
    expect(harness).toMatch(/cleanup\.microphoneRestored = await restoreMicrophone\(cleanup\.microphone\)/);
    expect(harness).toMatch(/microphone settings not restored/);
  });
});
