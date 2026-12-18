/**
 * Module 5: checking Claude's tool input (input validation).
 *
 * Each tool has one JSON Schema. It is used twice:
 *
 *   validate(schema, input)  → before run(): every problem with the input,
 *                              e.g. "limit: must be at most 100". Empty = OK.
 *   toApiSchema(schema)      → the copy sent to Claude with strict: true.
 *
 * Why both? Strict tool use makes the API guarantee the input's *shape*
 * (types, required fields, enum values, no extra fields), but it does not
 * accept range and length rules (minimum, maxLength, maxItems, …). Those are
 * removed from the copy Claude gets and enforced here instead. And input is
 * checked here anyway: our code never trusts what a model sends.
 */

/** The part of JSON Schema the tools use. */
export interface JsonSchema {
  type: 'object' | 'array' | 'string' | 'integer' | 'number' | 'boolean';
  description?: string;
  // objects
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
  // arrays
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  // strings
  enum?: readonly string[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  // numbers
  minimum?: number;
  maximum?: number;
}

/** Rules strict tool use does not accept. validate() still enforces them. */
const LOCAL_ONLY = [
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'pattern',
  'minItems',
  'maxItems',
  'uniqueItems',
] as const;

export function toApiSchema(schema: JsonSchema): JsonSchema {
  const copy: JsonSchema = { ...schema };
  for (const key of LOCAL_ONLY) delete copy[key];
  if (copy.properties)
    copy.properties = Object.fromEntries(
      Object.entries(copy.properties).map(([k, v]) => [k, toApiSchema(v)]),
    );
  if (copy.items) copy.items = toApiSchema(copy.items);
  return copy;
}

const kindOf = (v: unknown) =>
  v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;

/**
 * Every problem with `value`, as "path: what is wrong". Collects them all,
 * so Claude can fix everything in one retry.
 */
export function validate(
  schema: JsonSchema,
  value: unknown,
  path = '',
): string[] {
  const at = path || 'input';
  const problems: string[] = [];
  const add = (msg: string) => problems.push(`${at}: ${msg}`);

  switch (schema.type) {
    case 'object': {
      if (kindOf(value) !== 'object')
        return [`${at}: must be an object, not ${kindOf(value)}`];
      const obj = value as Record<string, unknown>;
      for (const key of schema.required ?? [])
        if (obj[key] === undefined || obj[key] === null)
          problems.push(`${path ? `${path}.` : ''}${key}: is required`);
      for (const [key, v] of Object.entries(obj)) {
        const sub = schema.properties?.[key];
        const subPath = path ? `${path}.${key}` : key;
        if (!sub) {
          if (schema.additionalProperties === false)
            problems.push(`${subPath}: is not a known field`);
        } else if (v !== undefined && v !== null) {
          problems.push(...validate(sub, v, subPath));
        }
      }
      return problems;
    }

    case 'array': {
      if (!Array.isArray(value))
        return [`${at}: must be an array, not ${kindOf(value)}`];
      if (schema.minItems !== undefined && value.length < schema.minItems)
        add(`needs at least ${schema.minItems} item(s)`);
      if (schema.maxItems !== undefined && value.length > schema.maxItems)
        add(`allows at most ${schema.maxItems} item(s), got ${value.length}`);
      if (schema.uniqueItems && new Set(value).size !== value.length)
        add('must not repeat items');
      if (schema.items)
        value.forEach((v, i) =>
          problems.push(...validate(schema.items!, v, `${at}[${i}]`)),
        );
      return problems;
    }

    case 'string': {
      if (typeof value !== 'string')
        return [`${at}: must be a string, not ${kindOf(value)}`];
      if (schema.enum && !schema.enum.includes(value))
        add(`must be one of ${schema.enum.join(', ')} (got "${value}")`);
      if (
        schema.minLength !== undefined &&
        value.trim().length < schema.minLength
      )
        add(`must be at least ${schema.minLength} characters`);
      if (schema.maxLength !== undefined && value.length > schema.maxLength)
        add(`must be at most ${schema.maxLength} characters`);
      if (schema.pattern && !new RegExp(schema.pattern).test(value))
        add(`"${value}" does not match the format ${schema.pattern}`);
      return problems;
    }

    case 'integer':
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value))
        return [`${at}: must be a number, not ${kindOf(value)}`];
      if (schema.type === 'integer' && !Number.isInteger(value))
        add('must be a whole number');
      if (schema.minimum !== undefined && value < schema.minimum)
        add(`must be at least ${schema.minimum}`);
      if (schema.maximum !== undefined && value > schema.maximum)
        add(`must be at most ${schema.maximum}`);
      return problems;
    }

    case 'boolean':
      return typeof value === 'boolean'
        ? []
        : [`${at}: must be true or false, not ${kindOf(value)}`];
  }
}
