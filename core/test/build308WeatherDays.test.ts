import { describe, expect, it, vi } from 'vitest';
import { createWeatherCapabilityAdapter, dailyForecastLines, daysArgument } from '../runtime/weatherCapability';

// Owner, 2026-12-08: "how will it be tomorrow and next 4 days" got today's weather line again: get_weather had no
// forecast. The tool can now list several days; WHICH days is the model's call from the conversation (no phrase rule).
describe('get_weather lists one line per day when asked for several days', () => {
  const forecast = {
    utc_offset_seconds: 3600, timezone_abbreviation: 'CET',
    current: { time: '2026-12-08T18:45', temperature_2m: 0, relative_humidity_2m: 94, wind_speed_10m: 8.2, weather_code: 71 },
    current_units: { temperature_2m: '°C', wind_speed_10m: 'km/h' },
    daily: {
      time: ['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14'],
      weather_code: [71, 61, 3, 2, 0, 61, 3],
      temperature_2m_max: [1.2, 2.5, 3, 4.1, 2, 5, 3.3],
      temperature_2m_min: [-1, 0.2, -0.5, 1, -2, 1.5, 0],
      precipitation_probability_max: [80, 65, 20, 10, 0, 70, 30],
    },
  };
  it('labels today and tomorrow, then weekdays, with low to high and rain chance', () => {
    const lines = dailyForecastLines(forecast, 6);
    expect(lines).toHaveLength(6);
    expect(lines[0]).toBe('- Tue (today) 2026-12-08: slight snow, -1 to 1.2°C, rain chance 80%');
    expect(lines[1]).toBe('- Wed (tomorrow) 2026-12-09: slight rain, 0.2 to 2.5°C, rain chance 65%');
    expect(lines[5]).toBe('- Sun 2026-12-13: slight rain, 1.5 to 5°C, rain chance 70%');
  });
  it('the tool adds the list only when days > 1, and asks Open-Meteo for the rain chance', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('geocoding-api')) return new Response(JSON.stringify({ results: [{ name: 'Ulm', admin1: 'Baden-Wurttemberg', country: 'Germany', latitude: 48.4, longitude: 9.98 }] }), { status: 200 });
      return new Response(JSON.stringify(forecast), { status: 200 });
    });
    const adapter = createWeatherCapabilityAdapter({ fetchImpl: fetchImpl as typeof fetch, now: () => Date.parse('2026-12-08T17:50:00Z') });
    const five = await adapter.run({ name: 'get_weather', arguments: { location: 'Ulm', days: 5 } }, { cwd: process.cwd() });
    expect(five.status).toBe('succeeded');
    expect(five.output).toMatch(/\n\nForecast, 5 days:\n- Tue \(today\) 2026-12-08: /);
    expect(five.output.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(5);
    const one = await adapter.run({ name: 'get_weather', arguments: { location: 'Ulm' } }, { cwd: process.cwd() });
    expect(one.output).not.toMatch(/Forecast, /);
    expect(fetchImpl.mock.calls.some(([u]) => String(u).includes('precipitation_probability_max'))).toBe(true);
  });
  it('a days argument outside 1..7 or not a number is made safe', () => {
    expect(daysArgument(undefined)).toBe(1);
    expect(daysArgument('6')).toBe(6);
    expect(daysArgument(30)).toBe(7);
    expect(daysArgument(-2)).toBe(1);
    expect(daysArgument('soon')).toBe(1);
  });
});
