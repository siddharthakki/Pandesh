import { describe, expect, it } from 'vitest';
import { wakeModelFile, wakeModelVerified, wakePhraseFor } from '../src/host/wakeWordConfig';

describe('the wake phrase shown is the one the loaded model was trained on', () => {
  it('is Hey Jarvis with the bundled model', () => {
    expect(wakeModelFile({})).toBe('hey_jarvis_v0.1.onnx');
    expect(wakePhraseFor(wakeModelFile({}))).toBe('Hey Jarvis');
    expect(wakeModelVerified(wakeModelFile({}))).toBe(true);
  });
  it('is Hey Pandesh, not verified, when that model is chosen', () => {
    const file = wakeModelFile({ KARKEDIKHA_WAKE_MODEL: ' hey_pandesh.onnx ' });
    expect(wakePhraseFor(file)).toBe('Hey Pandesh');
    expect(wakeModelVerified(file)).toBe(false);
  });
});
