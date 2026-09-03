// Minimal JSON Schema (draft-07 subset) validator for the output-spec tests.
//
// configs/schemas/*.schema.json で実際に使っているキーワードだけを実装する
// （依存ライブラリ無し・自己完結）:
//   type (文字列または文字列配列) / required / properties / items / const / enum /
//   pattern / minimum / maximum / additionalProperties (false または schema) / propertyNames
// 未対応のキーワードを含む schema を渡した場合は throw して気付けるようにする。

const SUPPORTED_KEYWORDS = new Set([
  'type', 'required', 'properties', 'items', 'const', 'enum', 'pattern',
  'minimum', 'maximum', 'additionalProperties', 'propertyNames',
]);

const NON_INSTANCE_KEYWORDS = new Set([
  '$schema', '$id', 'title', 'description', 'definitions', '$defs',
]);

function typeMatches(value, type) {
  switch (type) {
    case 'object': return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'array': return Array.isArray(value);
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'null': return value === null;
    default: throw new Error(`schema-validator: unsupported type "${type}"`);
  }
}

export function validateInstance(instance, schema) {
  const errors = [];
  check(instance, schema, '$', errors);
  return errors;
}

function check(value, schema, path, errors) {
  if (schema === true || schema === undefined) return;
  if (schema === false) {
    errors.push(`${path}: schema is false`);
    return;
  }
  if (typeof schema !== 'object') throw new Error(`schema-validator: bad schema at ${path}`);

  for (const keyword of Object.keys(schema)) {
    if (keyword.startsWith('$') || NON_INSTANCE_KEYWORDS.has(keyword)) continue;
    if (!SUPPORTED_KEYWORDS.has(keyword)) {
      throw new Error(`schema-validator: unsupported keyword "${keyword}" at ${path}`);
    }
  }

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => typeMatches(value, type))) {
      const actual = Array.isArray(value)
        ? 'array'
        : value === null ? 'null' : typeof value;
      errors.push(`${path}: expected type ${types.join('|')}, got ${actual}`);
    }
  }
  if (schema.const !== undefined && !Object.is(value, schema.const)) {
    errors.push(`${path}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
  }
  if (schema.enum !== undefined && !schema.enum.includes(value)) {
    errors.push(`${path}: value ${JSON.stringify(value)} not in enum [${schema.enum.join(', ')}]`);
  }
  if (typeof value === 'string' && schema.pattern !== undefined) {
    if (!new RegExp(schema.pattern).test(value)) errors.push(`${path}: "${value}" does not match ${schema.pattern}`);
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: ${value} below minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: ${value} above maximum ${schema.maximum}`);
  }

  if (Array.isArray(value)) {
    if (schema.items !== undefined) {
      const tuple = Array.isArray(schema.items);
      value.forEach((item, index) => {
        const itemSchema = tuple ? schema.items[index] : schema.items;
        if (itemSchema !== undefined) check(item, itemSchema, `${path}[${index}]`, errors);
      });
    }
    return;
  }

  if (typeof value === 'object' && value !== null) {
    if (schema.properties !== undefined) {
      for (const [name, subSchema] of Object.entries(schema.properties)) {
        if (Object.hasOwn(value, name)) check(value[name], subSchema, `${path}.${name}`, errors);
      }
    }
    if (schema.required !== undefined) {
      for (const name of schema.required) {
        if (!Object.hasOwn(value, name)) errors.push(`${path}: missing required property "${name}"`);
      }
    }
    if (schema.propertyNames !== undefined) {
      for (const name of Object.keys(value)) {
        check(name, schema.propertyNames, `${path} key "${name}"`, errors);
      }
    }
    if (schema.additionalProperties !== undefined) {
      const known = new Set(schema.properties ? Object.keys(schema.properties) : []);
      for (const name of Object.keys(value)) {
        if (known.has(name)) continue;
        if (schema.additionalProperties === false) {
          errors.push(`${path}: unexpected property "${name}"`);
        } else if (typeof schema.additionalProperties === 'object') {
          check(value[name], schema.additionalProperties, `${path}.${name}`, errors);
        }
      }
    }
  }
}
