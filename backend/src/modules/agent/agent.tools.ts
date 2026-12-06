import Anthropic from '@anthropic-ai/sdk';
import { generateCityImage } from '../images/city-image';

/** Safe arithmetic evaluator (no eval): + - * / % ** and parentheses. */
export function calculator(expression: string): string {
  const tokens = expression.match(/\d+\.?\d*|\*\*|[-+*/%()]/g);
  if (!tokens || tokens.join('') !== expression.replace(/\s+/g, '')) {
    throw new Error('unsupported expression');
  }
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  const primary = (): number => {
    const t = next();
    if (t === '(') {
      const v = additive();
      if (next() !== ')') throw new Error('missing )');
      return v;
    }
    if (t === '-') return -primary();
    if (t === '+') return primary();
    const n = Number(t);
    if (t === undefined || Number.isNaN(n)) throw new Error('unexpected token');
    return n;
  };
  const power = (): number => {
    const base = primary();
    if (peek() === '**') {
      next();
      return base ** power();
    }
    return base;
  };
  const multiplicative = (): number => {
    let v = power();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = next();
      const r = power();
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
    return v;
  };
  const additive = (): number => {
    let v = multiplicative();
    while (peek() === '+' || peek() === '-') {
      const op = next();
      const r = multiplicative();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  };

  const result = additive();
  if (pos !== tokens.length) throw new Error('unexpected trailing input');
  return String(result);
}

/**
 * EXAMPLE TOOL. Adding a tool takes three steps:
 *  1. Write the implementation (throw on bad input; the agent loop reports the
 *     error back to the model so it can correct itself).
 *  2. Register it in `toolFuncs` below.
 *  3. Describe it to the model in the `tools` array (name, description, schema).
 *
 * This one returns mock data. Swap the lookup for a real weather API call
 * (make the function async and `await` it in the service) when you need one.
 */
const MOCK_WEATHER: Record<string, { tempC: number; conditions: string }> = {
  london: { tempC: 14, conditions: 'light rain' },
  colombo: { tempC: 31, conditions: 'humid and partly cloudy' },
  'new york': { tempC: 9, conditions: 'clear' },
};

export function getWeather(
  city: string,
  unit: 'celsius' | 'fahrenheit' = 'celsius',
): string {
  const entry = MOCK_WEATHER[city.trim().toLowerCase()];
  if (!entry) {
    throw new Error(
      `no weather data for "${city}" (known: ${Object.keys(MOCK_WEATHER).join(', ')})`,
    );
  }
  const temp =
    unit === 'fahrenheit' ? Math.round(entry.tempC * 1.8 + 32) : entry.tempC;
  return JSON.stringify({
    city,
    temperature: temp,
    unit,
    conditions: entry.conditions,
  });
}

/** Hard-coded airline ticket prices (USD) by destination city. */
const AIRLINE_PRICES: { city: string; priceUsd: number }[] = [
  { city: 'London', priceUsd: 650 },
  { city: 'Colombo', priceUsd: 980 },
  { city: 'New York', priceUsd: 420 },
  { city: 'Tokyo', priceUsd: 1100 },
  { city: 'Paris', priceUsd: 720 },
];

export function getTicketPrice(city: string): string {
  const entry = AIRLINE_PRICES.find(
    (e) => e.city.toLowerCase() === city.trim().toLowerCase(),
  );
  if (!entry) {
    throw new Error(
      `no ticket price for "${city}" (known: ${AIRLINE_PRICES.map((e) => e.city).join(', ')})`,
    );
  }
  return JSON.stringify({ city: entry.city, priceUsd: entry.priceUsd });
}

export const toolFuncs: Record<
  string,
  (input: any) => string | Promise<string>
> = {
  generate_city_image: (input) => generateCityImage(String(input.city)),
  get_ticket_price: (input) => getTicketPrice(String(input.city)),
  calculator: (input) => calculator(String(input.expression)),
  get_current_time: () => new Date().toISOString(),
  get_weather: (input) => getWeather(String(input.city), input.unit),
};

export const tools: Anthropic.Tool[] = [
  {
    name: 'generate_city_image',
    description:
      'Generate an image of a city. The image is shown to the user automatically, so do not repeat its URL; just briefly describe it.',
    input_schema: {
      type: 'object',
      properties: {
        city: { type: 'string', description: "City name, e.g. 'Colombo'" },
      },
      required: ['city'],
    },
  },
  {
    name: 'get_ticket_price',
    description:
      'Get the airline ticket price in USD for a destination city (London, Colombo, New York, Tokyo, Paris).',
    input_schema: {
      type: 'object',
      properties: {
        city: { type: 'string', description: "City name, e.g. 'Paris'" },
      },
      required: ['city'],
    },
  },
  {
    name: 'calculator',
    description:
      'Evaluate an arithmetic expression (+ - * / % **, parentheses).',
    input_schema: {
      type: 'object',
      properties: {
        expression: { type: 'string', description: "e.g. '23 * 19'" },
      },
      required: ['expression'],
    },
  },
  {
    name: 'get_current_time',
    description: 'Get the current date and time in UTC (ISO 8601).',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_weather',
    description:
      'Get the current weather for a city (mock data: London, Colombo, New York).',
    input_schema: {
      type: 'object',
      properties: {
        city: { type: 'string', description: "City name, e.g. 'London'" },
        unit: {
          type: 'string',
          enum: ['celsius', 'fahrenheit'],
          description: 'Temperature unit (default celsius)',
        },
      },
      required: ['city'],
    },
  },
];
