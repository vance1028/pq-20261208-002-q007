const WORD_START = /^[A-Za-z_]$/;
const WORD_CHAR = /^[A-Za-z0-9_]$/;
const DIGIT = /^[0-9]$/;
const TWO_CHAR = new Set(['==', '!=', '<=', '>=', '&&', '||']);
const ONE_CHAR = new Set(['{', '}', ':', ';', ',', '.', '=', '(', ')', '!', '<', '>']);
const MAX_SOURCE = 1024 * 1024;
const MAX_TOKENS = 40000;

export class SourceError extends Error {
  constructor(file, location, message) {
    super(file + ':' + location.line + ':' + location.column + ': ' + message);
    this.name = 'SourceError';
    this.file = file;
    this.location = location;
  }
}

export function lex(source, file = '<workflow>') {
  let cursor = 0;
  let line = 1;
  let column = 1;
  const tokens = [];
  function position() {
    return { line, column, offset: cursor };
  }
  function fail(location, message) {
    throw new SourceError(file, location, message);
  }
  if (typeof source !== 'string' || Buffer.byteLength(source) > MAX_SOURCE) {
    fail(position(), 'workflow source exceeds 1 MiB or is not text');
  }
  function advance() {
    const char = source[cursor++];
    if (char === '\r' || char === '\n') {
      if (char === '\r' && source[cursor] === '\n') cursor++;
      line++;
      column = 1;
    } else {
      column++;
    }
    return char;
  }
  function peek(distance = 0) {
    return source[cursor + distance] ?? '';
  }
  function emit(kind, value, location) {
    if (tokens.length >= MAX_TOKENS) fail(location, 'workflow has too many tokens');
    tokens.push({ kind, value, location });
  }
  function readString(start) {
    advance();
    while (peek() && peek() !== '"') {
      if (peek() < ' ') fail(position(), 'control character in string');
      if (advance() === '\\') {
        if (!peek() || peek() < ' ') fail(position(), 'unfinished string escape');
        advance();
      }
    }
    if (!peek()) fail(start, 'unterminated string');
    advance();
    let decoded;
    try {
      decoded = JSON.parse(source.slice(start.offset, cursor));
    } catch {
      fail(start, 'invalid JSON string escape');
    }
    if (!decoded.isWellFormed()) fail(start, 'unpaired Unicode surrogate in string');
    emit('string', decoded, start);
  }
  while (peek()) {
    const current = peek();
    if (/^[ \t\r\n]$/.test(current)) {
      advance();
      continue;
    }
    if (current === '#') {
      while (peek() && peek() !== '\r' && peek() !== '\n') advance();
      continue;
    }
    const start = position();
    if (WORD_START.test(current)) {
      advance();
      while (WORD_CHAR.test(peek())) advance();
      emit('word', source.slice(start.offset, cursor), start);
    } else if (DIGIT.test(current) || (current === '-' && DIGIT.test(peek(1)))) {
      advance();
      while (DIGIT.test(peek())) advance();
      const raw = source.slice(start.offset, cursor);
      if (!/^-?(0|[1-9][0-9]*)$/.test(raw) || WORD_START.test(peek())) {
        fail(start, 'invalid integer literal');
      }
      const value = Number(raw);
      if (!Number.isSafeInteger(value)) fail(start, 'integer exceeds the safe range');
      emit('integer', value === 0 ? 0 : value, start);
    } else if (current === '"') {
      readString(start);
    } else {
      const pair = current + peek(1);
      if (TWO_CHAR.has(pair)) {
        advance();
        advance();
        emit('symbol', pair, start);
      } else if (ONE_CHAR.has(current)) {
        advance();
        emit('symbol', current, start);
      } else {
        fail(start, 'unexpected character ' + JSON.stringify(current));
      }
    }
  }
  emit('eof', '', position());
  return tokens;
}
