import { readBoundedText, withoutBom } from './read.js';

const MAX_NEST = 36;
const MAX_ITEMS = 1200000;

export class JsonInputError extends Error {
  constructor(file, text, cursor, message) {
    const lines = text.slice(0, cursor).split(/\r\n|\r|\n/);
    super(file + ':' + lines.length + ':' + (lines.at(-1).length + 1) + ': ' + message);
    this.name = 'JsonInputError';
  }
}

export function parseJson(text, file) {
  let cursor = 0;
  let count = 0;
  const next = () => text[cursor];
  function fail(message, at = cursor) {
    throw new JsonInputError(file, text, at, message);
  }
  function spaces() {
    while (next() === ' ' || next() === '\r' || next() === '\n' || next() === '\t') cursor++;
  }
  function expect(char) {
    if (next() !== char) fail('expected ' + JSON.stringify(char));
    cursor++;
  }
  function readString() {
    const start = cursor;
    expect('"');
    while (cursor < text.length) {
      const char = text[cursor++];
      if (char === '"') {
        let value;
        try {
          value = JSON.parse(text.slice(start, cursor));
        } catch {
          fail('invalid JSON string escape', start);
        }
        if (!value.isWellFormed()) fail('unpaired Unicode surrogate', start);
        return value;
      }
      if (char < ' ') fail('control character in JSON string', cursor - 1);
      if (char === '\\' && cursor < text.length) cursor++;
    }
    fail('unterminated JSON string', start);
  }
  function readInteger() {
    const start = cursor;
    const isDigit = () => next() >= '0' && next() <= '9';
    if (next() === '-') cursor++;
    if (next() === '0') {
      cursor++;
      if (isDigit()) fail('leading zero in number', start);
    } else {
      if (!isDigit()) fail('expected an integer', start);
      while (isDigit()) cursor++;
    }
    if (next() === '.' || next() === 'e' || next() === 'E') {
      fail('JSON number must use an integer literal', start);
    }
    const value = Number(text.slice(start, cursor));
    if (!Number.isSafeInteger(value)) fail('integer exceeds the safe range', start);
    return value === 0 ? 0 : value;
  }
  function keyword(literal, value) {
    if (!text.startsWith(literal, cursor)) fail('invalid JSON value');
    cursor += literal.length;
    return value;
  }
  function readList(depth) {
    const items = [];
    expect('[');
    spaces();
    if (next() !== ']') {
      for (;;) {
        items.push(readValue(depth + 1));
        spaces();
        if (next() !== ',') break;
        cursor++;
      }
    }
    expect(']');
    return items;
  }
  function readRecord(depth) {
    const fields = new Map();
    expect('{');
    spaces();
    if (next() !== '}') {
      for (;;) {
        spaces();
        const fieldStart = cursor;
        const name = readString();
        if (fields.has(name)) fail('duplicate JSON key ' + JSON.stringify(name), fieldStart);
        spaces();
        expect(':');
        fields.set(name, readValue(depth + 1));
        spaces();
        if (next() !== ',') break;
        cursor++;
      }
    }
    expect('}');
    return Object.fromEntries(fields);
  }
  function readValue(depth) {
    count++;
    if (depth > MAX_NEST) fail('JSON document nests too deeply');
    if (count > MAX_ITEMS) fail('JSON document has too many values');
    spaces();
    switch (next()) {
      case '{': return readRecord(depth);
      case '[': return readList(depth);
      case '"': return readString();
      case 't': return keyword('true', true);
      case 'f': return keyword('false', false);
      case 'n': return keyword('null', null);
      default: return readInteger();
    }
  }
  const value = readValue(0);
  spaces();
  if (cursor !== text.length) fail('unexpected data after JSON value');
  return value;
}

export async function readStrictJson(path, limit) {
  let text;
  try {
    text = await readBoundedText(path, limit);
  } catch (error) {
    throw new Error('cannot read JSON ' + path + ': ' + error.message);
  }
  return parseJson(withoutBom(text), path);
}
