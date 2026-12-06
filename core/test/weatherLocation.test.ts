import { describe, expect, it } from 'vitest';
import { extractWeatherComparison, extractWeatherLocation } from '../shared/weatherLocation';

describe('extractWeatherLocation (Build 293, shared by host and Core)', () => {
  it.each([
    // the two real failures from 2026-12-06
    ['yo hows weather in ulm tomorow ?', 'ulm'],
    ['What will the weather be in Berlin tomorrow, and should I take an umbrella?', 'Berlin'],
    // earlier host expectations stay
    ["what's the weather in Ulm?", 'Ulm'],
    ['give me the forecast for New York', 'New York'],
    ['what is the temperature in Bengaluru right now', 'Bengaluru'],
    ['Please look up the weather in Ulm for today.', 'Ulm'],
    ['what is the weather in Ulm today?', 'Ulm'],
    ['weather in Ulm for tomorrow', 'Ulm'],
    ['And the weather in Paris tomorrow? Please stay silent.', 'Paris'],
    // more everyday phrasings
    ["what's the weather like in Frankfurt am Main this weekend", 'Frankfurt am Main'],
    ['Is it going to rain in Munich on Saturday?', 'Munich'],
    ['should I take an umbrella in Hamburg tmrw', 'Hamburg'],
    ['weather for tomorrow in Stuttgart', 'Stuttgart'],
    ['the weather in Berlin, Germany tomorrow', 'Berlin, Germany'],
    ['Ulm weather tomorrow', 'Ulm'],
    ['temperature in Ulm in the evening', 'Ulm'],
    ['wie ist das Wetter in Köln morgen?', 'Köln'],
    ['weather in Ulm and then remind me to call mum', 'Ulm'],
  ])('%s -> %s', (text, place) => {
    expect(extractWeatherLocation(text)).toBe(place);
  });

  it.each([
    'what is the weather like today',
    "what's the weather tomorrow?",
    'weather near me',
    'how is the weather in my area',
    '',
  ])('returns null rather than guessing: %s', (text) => {
    expect(extractWeatherLocation(text)).toBeNull();
  });
});

describe('extractWeatherComparison', () => {
  it('finds two places', () => {
    expect(extractWeatherComparison('compare the weather in Ulm and Munich')).toEqual({ locationA: 'Ulm', locationB: 'Munich' });
    expect(extractWeatherComparison('weather in Ulm vs Paris?')).toEqual({ locationA: 'Ulm', locationB: 'Paris' });
  });
  it('does not treat a follow-up question as a second place', () => {
    expect(extractWeatherComparison('What will the weather be in Berlin tomorrow, and should I take an umbrella?')).toBeNull();
    expect(extractWeatherComparison('weather in Berlin tomorrow, and should I take an umbrella?')).toBeNull();
  });
});
