import { JsonSchema, toApiSchema, validate } from './json-schema';

const schema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['ids'],
  properties: {
    ids: {
      type: 'array',
      minItems: 1,
      maxItems: 2,
      uniqueItems: true,
      items: { type: 'string', pattern: '^P-\\d{4}$' },
    },
    status: { type: 'string', enum: ['open', 'done'] },
    note: { type: 'string', minLength: 2, maxLength: 5 },
    limit: { type: 'integer', minimum: 1, maximum: 10 },
    urgent: { type: 'boolean' },
  },
};

describe('validate', () => {
  it('accepts valid input', () => {
    expect(
      validate(schema, {
        ids: ['P-1001'],
        status: 'open',
        note: 'hi',
        limit: 3,
        urgent: true,
      }),
    ).toEqual([]);
  });

  it('treats missing and null optional fields as left out', () => {
    expect(validate(schema, { ids: ['P-1001'], status: null })).toEqual([]);
  });

  it('lists every problem at once, with where it is', () => {
    expect(
      validate(schema, {
        ids: ['P-1001', 'P-1001', 'bob'],
        status: 'closed',
        note: 'too long',
        limit: 2.5,
        urgent: 'yes',
        extra: 1,
      }),
    ).toEqual([
      'ids: allows at most 2 item(s), got 3',
      'ids: must not repeat items',
      'ids[2]: "bob" does not match the format ^P-\\d{4}$',
      'status: must be one of open, done (got "closed")',
      'note: must be at most 5 characters',
      'limit: must be a whole number',
      'urgent: must be true or false, not string',
      'extra: is not a known field',
    ]);
  });

  it('checks required fields, types and lower bounds', () => {
    expect(validate(schema, {})).toEqual(['ids: is required']);
    expect(validate(schema, { ids: 'P-1001' })).toEqual([
      'ids: must be an array, not string',
    ]);
    expect(validate(schema, { ids: [], note: ' a ', limit: 0 })).toEqual([
      'ids: needs at least 1 item(s)',
      'note: must be at least 2 characters',
      'limit: must be at least 1',
    ]);
    expect(validate(schema, 'hello')).toEqual([
      'input: must be an object, not string',
    ]);
  });
});

describe('toApiSchema', () => {
  it('keeps shape rules and removes range and length rules', () => {
    expect(toApiSchema(schema)).toEqual({
      type: 'object',
      additionalProperties: false,
      required: ['ids'],
      properties: {
        ids: { type: 'array', items: { type: 'string' } },
        status: { type: 'string', enum: ['open', 'done'] },
        note: { type: 'string' },
        limit: { type: 'integer' },
        urgent: { type: 'boolean' },
      },
    });
  });

  it('does not change the original schema', () => {
    toApiSchema(schema);
    expect(schema.properties!.limit.maximum).toBe(10);
  });
});
