export const FIELD_TYPES = new Set(['text', 'int', 'bool']);
export const MAX_FIELDS = 64;
export const MAX_TEXT_BYTES = 4096;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const VERSION = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;

export function validName(name) {
  return typeof name === 'string' && NAME.test(name);
}

export function validVersion(version) {
  return typeof version === 'string' && VERSION.test(version);
}

export function typeOf(value) {
  if (typeof value === 'boolean') return 'bool';
  if (Number.isSafeInteger(value)) return 'int';
  if (typeof value === 'string' && value.isWellFormed() && Buffer.byteLength(value) <= MAX_TEXT_BYTES) {
    return 'text';
  }
  return null;
}

export function record(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function exactKeys(value, keys) {
  return record(value) && Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key));
}

export function checkFields(fields, { defaults, label }) {
  if (!Array.isArray(fields) || fields.length > MAX_FIELDS) {
    throw new Error(label + ' has too many fields or an invalid field list');
  }
  const names = new Set();
  for (const field of fields) {
    const hasDefault = record(field) && Object.hasOwn(field, 'default');
    const keys = hasDefault && defaults ? ['name', 'type', 'default'] : ['name', 'type'];
    if (!exactKeys(field, keys) || !validName(field.name) || !FIELD_TYPES.has(field.type)) {
      throw new Error(label + ' has an invalid field declaration');
    }
    if (names.has(field.name)) throw new Error(label + ' repeats field ' + field.name);
    names.add(field.name);
    if (hasDefault && typeOf(field.default) !== field.type) {
      throw new Error(label + ' default for ' + field.name + ' must be ' + field.type);
    }
  }
}

export function bindFields(fields, values, label) {
  if (!record(values)) throw new Error(label + ' must be an object');
  const types = new Map(fields.map((field) => [field.name, field]));
  for (const key of Object.keys(values)) {
    if (!types.has(key)) throw new Error(label + ' contains undeclared field ' + key);
  }
  const result = [];
  for (const field of fields) {
    const present = Object.hasOwn(values, field.name);
    if (!present && !Object.hasOwn(field, 'default')) {
      throw new Error(label + ' is missing required field ' + field.name);
    }
    const value = present ? values[field.name] : field.default;
    if (typeOf(value) !== field.type) {
      throw new Error(label + '.' + field.name + ' must be ' + field.type);
    }
    result.push([field.name, field.type === 'int' && value === 0 ? 0 : value]);
  }
  return Object.fromEntries(result);
}
