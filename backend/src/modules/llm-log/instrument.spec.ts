import { systemOf, textOf, tokensOf } from './instrument';

describe('textOf', () => {
  it('joins text blocks as before', () => {
    expect(
      textOf([
        { type: 'text', text: 'Hello ' },
        { type: 'text', text: 'world' },
      ]),
    ).toBe('Hello world');
  });

  it('logs a reply that only calls a tool', () => {
    expect(
      textOf([
        {
          type: 'tool_use',
          id: 'tu_1',
          name: 'submit_query',
          input: { sql: 'SELECT 1' },
        },
      ]),
    ).toBe('[tool_use submit_query] {\n  "sql": "SELECT 1"\n}');
  });

  it('keeps text and tool calls in order', () => {
    expect(
      textOf([
        { type: 'text', text: 'Let me check.' },
        { type: 'tool_use', name: 'get_time', input: {} },
      ]),
    ).toBe('Let me check.\n\n[tool_use get_time] {}');
  });

  it('returns an empty string for missing content', () => {
    expect(textOf(undefined)).toBe('');
  });
});

describe('systemOf', () => {
  it('keeps a string and joins text blocks (with cache_control)', () => {
    expect(systemOf('plain')).toBe('plain');
    expect(
      systemOf([
        { type: 'text', text: 'A', cache_control: { type: 'ephemeral' } },
        { type: 'text', text: 'B' },
      ]),
    ).toBe('A\n\nB');
    expect(systemOf(undefined)).toBeNull();
  });
});

describe('tokensOf', () => {
  it('reads input, output and cache tokens', () => {
    expect(
      tokensOf({
        input_tokens: 86,
        output_tokens: 241,
        cache_read_input_tokens: 3100,
        cache_creation_input_tokens: null,
      }),
    ).toEqual({
      inputTokens: 86,
      outputTokens: 241,
      cacheReadTokens: 3100,
      cacheWriteTokens: undefined,
    });
  });
});
