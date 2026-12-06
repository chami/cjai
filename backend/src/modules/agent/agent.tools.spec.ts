import { calculator, getTicketPrice, getWeather } from './agent.tools';

describe('getTicketPrice', () => {
  it('looks up the price case-insensitively', () => {
    expect(JSON.parse(getTicketPrice(' paris '))).toEqual({
      city: 'Paris',
      priceUsd: 720,
    });
  });

  it('throws for unknown cities so the model can recover', () => {
    expect(() => getTicketPrice('Atlantis')).toThrow(/no ticket price/);
  });
});

describe('getWeather', () => {
  it('returns mock data, converting units on request', () => {
    expect(JSON.parse(getWeather('London'))).toMatchObject({
      temperature: 14,
      unit: 'celsius',
    });
    expect(JSON.parse(getWeather(' london ', 'fahrenheit'))).toMatchObject({
      temperature: 57,
    });
  });

  it('throws for unknown cities so the model can recover', () => {
    expect(() => getWeather('Atlantis')).toThrow(/no weather data/);
  });
});

describe('calculator', () => {
  it('handles precedence, parentheses and power', () => {
    expect(calculator('23 * 19')).toBe('437');
    expect(calculator('2 + 3 * 4')).toBe('14');
    expect(calculator('(2 + 3) * 4')).toBe('20');
    expect(calculator('2 ** 3 ** 2')).toBe('512');
    expect(calculator('-4 + 10 % 3')).toBe('-3');
  });

  it('rejects anything that is not arithmetic', () => {
    expect(() => calculator('process.exit(1)')).toThrow();
    expect(() => calculator('2 +')).toThrow();
    expect(() => calculator('(1 + 2')).toThrow();
  });
});
