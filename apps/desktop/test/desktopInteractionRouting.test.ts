import { describe, expect, it } from 'vitest';
import {
  classifyTurnOutcomeKind,
  deriveTerminalJarvisState,
  detectFileCreationIntent,
  detectImageGenerationIntent,
  detectWeatherIntent,
  extractImageGenerationPrompt,
  extractWeatherLocation,
  isStopIntent,
  planDesktopInteraction,
} from '../src/host/desktopInteractionRouting';

describe('planDesktopInteraction', () => {
  it('routes ordinary no-folder Dispatch to Core chat (baat_kar)', () => {
    expect(planDesktopInteraction({ hasFolder: false, workerId: 'local-core' })).toEqual({
      mode: 'chat',
      requestedMode: 'baat_kar',
    });
  });

  it('asks for a repository before autonomous mission without a folder', () => {
    const plan = planDesktopInteraction({ hasFolder: false, workerId: 'autonomous-mission' });
    expect(plan.blockReason).toMatch(/select a repository/i);
    expect(plan.mode).toBe('mission');
    expect(plan.needsWorkspace).toBe(true);
  });

  it('keeps Local Core when a folder is selected', () => {
    expect(planDesktopInteraction({ hasFolder: true, workerId: 'local-core' })).toEqual({
      mode: 'local_core',
      requestedMode: 'saath_kar',
    });
  });

  it('keeps mission when a folder is selected', () => {
    expect(planDesktopInteraction({ hasFolder: true, workerId: 'autonomous-mission' })).toEqual({
      mode: 'mission',
      requestedMode: 'saath_kar',
    });
  });

  it('routes a file-creation request through the governed mission path when a repository is selected, even on the default worker', () => {
    const plan = planDesktopInteraction({ hasFolder: true, workerId: 'local-core', goalText: 'write a simple python file that prints hello' });
    expect(plan.mode).toBe('mission');
    expect(plan.requestedMode).toBe('saath_kar');
    expect(plan.blockReason).toBeUndefined();
  });

  it('blocks a file-creation request with no repository selected, asking to select a folder rather than silently downgrading to chat', () => {
    const plan = planDesktopInteraction({ hasFolder: false, workerId: 'local-core', goalText: 'write a simple python file that prints hello' });
    expect(plan.mode).toBe('chat');
    expect(plan.needsWorkspace).toBe(true);
    expect(plan.blockReason).toMatch(/select a repository/i);
  });

  it('an ordinary question with no file-creation intent still routes to chat with no folder, unaffected', () => {
    const plan = planDesktopInteraction({ hasFolder: false, workerId: 'local-core', goalText: 'what does this error mean?' });
    expect(plan).toEqual({ mode: 'chat', requestedMode: 'baat_kar' });
  });

  it('a question about existing code (no create-shaped verb) with a folder selected still uses Local Core, not mission', () => {
    const plan = planDesktopInteraction({ hasFolder: true, workerId: 'local-core', goalText: 'explain what main.py does' });
    expect(plan.mode).toBe('local_core');
  });
});

describe('detectFileCreationIntent', () => {
  it.each([
    'write a simple python file that prints hello world',
    'create hello.py',
    'Create a file called notes.txt',
    'please save this as script.js',
    'generate a new module for parsing',
    'make me a small python script',
  ])('detects file-creation intent in: %s', (text) => {
    expect(detectFileCreationIntent(text)).toBe(true);
  });

  it.each([
    'what does this function do',
    'explain the bug in main.py',
    'can you review this code',
    'what is the npm package name field',
    '',
    '   ',
  ])('does not flag ordinary questions: %s', (text) => {
    expect(detectFileCreationIntent(text)).toBe(false);
  });

  it.each([
    'Create a five-second promotional slideshow from these three test images: D:\\pics\\stall-1.png, D:\\pics\\stall-2.png, D:\\pics\\stall-3.png',
    'make a slideshow of a.jpg and b.jpg',
    'Create a promo video from photo.png',
  ])('a slideshow from pictures is a Workshop video, not a file to write: %s', (text) => {
    expect(detectFileCreationIntent(text)).toBe(false);
  });

  it.each([
    'Open Notepad and write this shopping list, one item per line: eggs, milk, bread, coffee. Save it as a new file named shopping-list.txt in your operator folder',
    'In Paint, draw a red square and save it as a new image file',
    'Use Excel to create a new spreadsheet file with my budget',
  ])('work done in a Windows app needs no repository (task 15, 2026-12-03): %s', (text) => {
    expect(detectFileCreationIntent(text)).toBe(false);
  });
});

describe('detectImageGenerationIntent', () => {
  it.each([
    'generate an image of a cute panda eating dosa',
    'create a photo of a sunset over mountains',
    'draw me a picture of a cyberpunk city',
    'please make an illustration of a dragon',
    'render an artwork of a control center',
    'imagine a 3d cube with all sides of different colour. generate that',
    'imagine a cyberpunk city at night, then draw this',
  ])('detects image-generation intent in: %s', (text) => {
    expect(detectImageGenerationIntent(text)).toBe(true);
  });

  it.each([
    'what does this function do',
    'generate a new module for parsing',
    'create hello.py',
    'explain the bug in main.py',
    'make it work',
    'create that file',
    'imagine why this test fails, then make it work',
    'imagine the bug is in the parser, then create that fix',
    '',
    '   ',
  ])('does not flag file-creation or ordinary coding requests: %s', (text) => {
    expect(detectImageGenerationIntent(text)).toBe(false);
  });
});

describe('extractImageGenerationPrompt', () => {
  it('strips the instructional lead-in, keeping the actual subject', () => {
    expect(extractImageGenerationPrompt('generate an image of a cute panda eating dosa. Indian dosa.'))
      .toBe('a cute panda eating dosa. Indian dosa.');
    expect(extractImageGenerationPrompt('Please create a photo of a sunset over mountains'))
      .toBe('a sunset over mountains');
  });

  it('falls back to the original text when nothing would remain', () => {
    expect(extractImageGenerationPrompt('generate an image')).toBe('generate an image');
  });
});

describe('detectWeatherIntent', () => {
  it.each([
    "what's the weather in Ulm?",
    'what is the temperature in Bengaluru right now',
    'give me the forecast for Paris',
    'is it raining in Seattle',
  ])('detects a weather question in: %s', (text) => {
    expect(detectWeatherIntent(text)).toBe(true);
  });

  it.each([
    'what does this function do',
    'explain the bug in main.py',
    '',
    '   ',
  ])('does not flag ordinary questions: %s', (text) => {
    expect(detectWeatherIntent(text)).toBe(false);
  });
});

describe('extractWeatherLocation', () => {
  it('extracts the place name after in/for/at', () => {
    expect(extractWeatherLocation("what's the weather in Ulm?")).toBe('Ulm');
    expect(extractWeatherLocation('give me the forecast for New York')).toBe('New York');
    expect(extractWeatherLocation('what is the temperature in Bengaluru right now')).toBe('Bengaluru');
    expect(extractWeatherLocation('Please look up the weather in Ulm for today.')).toBe('Ulm');
    expect(extractWeatherLocation('what is the weather in Ulm today?')).toBe('Ulm');
    expect(extractWeatherLocation('weather in Ulm for tomorrow')).toBe('Ulm');
  });

  it('returns null rather than guessing when no location phrase is present', () => {
    expect(extractWeatherLocation('what is the weather like today')).toBeNull();
  });
});

describe('classifyTurnOutcomeKind', () => {
  it('a completed mission turn is workspace_changed', () => {
    expect(classifyTurnOutcomeKind({ outcome: 'completed', mode: 'mission' })).toBe('workspace_changed');
  });

  it('a completed chat turn is answered, never claiming a file was written', () => {
    expect(classifyTurnOutcomeKind({ outcome: 'completed', mode: 'chat' })).toBe('answered');
  });

  it('a completed local_core turn is answered', () => {
    expect(classifyTurnOutcomeKind({ outcome: 'completed', mode: 'local_core' })).toBe('answered');
  });

  it('a failed turn is failed regardless of mode', () => {
    expect(classifyTurnOutcomeKind({ outcome: 'failed', mode: 'mission' })).toBe('failed');
  });

  it('a cancelled turn has no truthful-outcome label', () => {
    expect(classifyTurnOutcomeKind({ outcome: 'cancelled', mode: 'chat' })).toBeNull();
  });
});

describe('deriveTerminalJarvisState', () => {
  it('uses explicit lastTurnOutcome over outcome text', () => {
    expect(deriveTerminalJarvisState({
      lastTurnOutcome: 'failed',
      terminal: true,
      finalOutcome: 'a Local Core repository question requires a selected repository workspace',
    })).toBe('failed');
  });

  it('does not treat a terminal failure reason as Completed when it omits the word fail', () => {
    expect(deriveTerminalJarvisState({
      lastTurnOutcome: null,
      terminal: true,
      diagnostics: [{ kind: 'error', eventType: 'attempt_failed' }],
      finalOutcome: 'a Local Core repository question requires a selected repository workspace',
    })).toBe('failed');
  });

  it('marks Completed only when a result event (or explicit outcome) is present', () => {
    expect(deriveTerminalJarvisState({
      lastTurnOutcome: 'completed',
      terminal: true,
      diagnostics: [{ kind: 'result' }],
      finalOutcome: 'Hello!',
    })).toBe('completed');
  });

  it('never infers success from terminal alone', () => {
    expect(deriveTerminalJarvisState({
      lastTurnOutcome: null,
      terminal: true,
      diagnostics: [],
      finalOutcome: null,
    })).toBe('failed');
  });
});

describe('isStopIntent', () => {
  it('treats a bare stop request as Stop, whatever the wording or punctuation', () => {
    for (const text of ['stop', 'Stop!', 'please cancel', 'cancel that', 'stop it now', 'Halt.', 'abort the task', 'stop everything', 'kill it']) {
      expect(isStopIntent(text), text).toBe(true);
    }
  });

  it('does not treat an instruction that merely contains the word as Stop', () => {
    for (const text of ['stop using tabs and use spaces', 'cancel the Friday meeting reminder', 'add a stop button to the page', 'the cancel flow is wrong, fix it', 'what does halt mean']) {
      expect(isStopIntent(text), text).toBe(false);
    }
  });
});

describe('a development brief is not a picture request (live run 2026-11-23)', () => {
  // What the owner typed into Pandesh; the Image Studio answered with a picture of a house.
  const brief = [
    'Investigate the poor 3D house result in Pandesh Workshop.',
    'The current scene is technically valid but visually unacceptable: an oversized copper cylinder on a grey box, with minimal recognizable landscaping.',
    'Do not treat an artifact existing on disk as proof that the requested scene was created successfully.',
    'Then run one real end-to-end test: Build a detailed, attractive, interactive two-storey independent house.',
    'Use a capable coding agent with Three.js or Blender rather than forcing everything through primitive-only Workshop tools.',
    'Capture and inspect actual screenshots, correct visible defects and repeat until the requested features are recognizable.',
  ].join('\n\n');
  const second = [
    'This is NOT an image-generation task.',
    'You must treat this as a developer task.',
    'Do not call any image-generation model or image-generation workflow as a substitute for the requested work.',
    'Build one real replacement scene and capture screenshots.',
  ].join('\n\n');

  it('neither brief goes to the Image Studio, as a new picture or as an edit of the last one', async () => {
    const { detectImageFollowUp, isDeveloperBrief } = await import('../src/host/desktopInteractionRouting');
    for (const text of [brief, second]) {
      expect(isDeveloperBrief(text)).toBe(true);
      expect(detectImageGenerationIntent(text)).toBe(false);
      expect(detectImageFollowUp(text)).toBeNull();
    }
  });
  it('ordinary picture requests still do', async () => {
    const { detectImageFollowUp, isDeveloperBrief } = await import('../src/host/desktopInteractionRouting');
    expect(isDeveloperBrief('Create a picture of a two-storey house with a garden')).toBe(false);
    expect(detectImageGenerationIntent('Create a picture of a two-storey house with a garden')).toBe(true);
    expect(detectImageGenerationIntent('Render a scene of a sunset over the sea')).toBe(true);
    expect(detectImageFollowUp('make the sky purple')).toEqual({ kind: 'edit' });
  });
});
