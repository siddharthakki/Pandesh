import { describe, expect, it } from 'vitest';
import { isMemoryRecallIntent } from '../runtime/piAgentEngine';
import { detectVideoGenerationIntent, detectWeatherIntent } from '../../apps/desktop/src/host/desktopInteractionRouting';

/** Rules made of words start something before or instead of the model. An everyday question must not set them off (49 sentences tried, 27 Dec 2026). */
describe('everyday questions do not set off a shortcut', () => {
  it('what Pandesh knows about the world is no question about its memory', () => {
    for (const q of ['What do you know about Norway?', 'Do you know a good film?', 'do you know how to fold a shirt']) expect(isMemoryRecallIntent(q), q).toBe(false);
    for (const q of ['What do you know about me?', 'do you know my birthday', 'Do you know what I like?', 'What do you remember?', 'what did I tell you about the car']) expect(isMemoryRecallIntent(q), q).toBe(true);
  });
  it('advice about videos and a video call make no video', () => {
    for (const q of ['How do I make a good holiday video?', 'Make a video call with grandma easier, any tips?', 'Wie mache ich ein gutes Video?']) expect(detectVideoGenerationIntent(q), q).toBe(false);
    expect(detectVideoGenerationIntent('Generate a short clip of a fox in the snow')).toBe(true);
  });
  it('a temperature for the oven or a poem about snow is no weather', () => {
    for (const q of ['At what temperature do I roast carrots?', 'Write a poem about snow', 'How does rain form?']) expect(detectWeatherIntent(q), q).toBe(false);
    expect(detectWeatherIntent('what is the weather in Ulm today?')).toBe(true);
  });
});
