import { createHash } from 'node:crypto';
import { record } from '../language/types.js';

const DIGEST = /^[0-9a-f]{64}$/;

export function validDigest(value) {
  return typeof value === 'string' && DIGEST.test(value);
}

export function canonical(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Number.isSafeInteger(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (record(value)) {
    const entries = Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonical(value[key]));
    return '{' + entries.join(',') + '}';
  }
  throw new Error('value is not a canonical release or journal value');
}

export function digest(value) {
  return createHash('sha256').update(canonical(value), 'utf8').digest('hex');
}

export function freezeTree(value) {
  if (Array.isArray(value) || record(value)) {
    for (const item of Object.values(value)) freezeTree(item);
    Object.freeze(value);
  }
  return value;
}
