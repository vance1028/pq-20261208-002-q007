import { lex, SourceError } from './lexer.js';

const BINDING = new Map([
  ['||', 1],
  ['&&', 2],
  ['==', 3],
  ['!=', 3],
  ['<', 4],
  ['<=', 4],
  ['>', 4],
  ['>=', 4],
]);
const MAX_GUARD_NODES = 256;
const MAX_NESTING = 48;

export function parse(source, file) {
  const tokens = lex(source, file);
  let index = 0;
  let guardNodes = 0;
  function current() {
    return tokens[index];
  }
  function fail(token, message) {
    throw new SourceError(file ?? '<workflow>', token.location, message);
  }
  function at(value) {
    return current().value === value && (current().kind === 'word' || current().kind === 'symbol');
  }
  function expect(value) {
    if (!at(value)) fail(current(), 'expected ' + JSON.stringify(value));
    return tokens[index++];
  }
  function has(value) {
    if (!at(value)) return false;
    index++;
    return true;
  }
  function ofKind(kind, description) {
    if (current().kind !== kind) fail(current(), 'expected ' + description);
    return tokens[index++];
  }
  function literal() {
    const token = current();
    if (token.kind === 'word' && (token.value === 'true' || token.value === 'false')) {
      index++;
      return { form: 'literal', value: token.value === 'true', location: token.location };
    }
    if (token.kind !== 'integer' && token.kind !== 'string') fail(token, 'expected a literal');
    index++;
    return { form: 'literal', value: token.value, location: token.location };
  }
  function field(acceptDefault) {
    const name = ofKind('word', 'a field name');
    expect(':');
    const type = ofKind('word', 'a field type');
    const initial = acceptDefault && has('=') ? literal() : undefined;
    expect(';');
    return { name: name.value, type: type.value, initial, location: name.location };
  }
  function countNode(token, depth) {
    guardNodes++;
    if (guardNodes > MAX_GUARD_NODES || depth > MAX_NESTING) {
      fail(token, 'guard expression is too complex');
    }
  }
  function prefix(depth) {
    const token = current();
    countNode(token, depth);
    if (has('!')) return { form: 'unary', child: prefix(depth + 1), location: token.location };
    if (has('(')) {
      const child = expression(1, depth + 1);
      expect(')');
      return child;
    }
    if (has('input') || has('out')) {
      expect('.');
      const fieldName = ofKind('word', 'a field name');
      return { form: 'reference', scope: token.value, field: fieldName.value, location: token.location };
    }
    return literal();
  }
  function expression(minimum, depth) {
    let left = prefix(depth);
    while (current().kind === 'symbol' && (BINDING.get(current().value) ?? 0) >= minimum) {
      const operator = tokens[index++];
      countNode(operator, depth);
      const right = expression(BINDING.get(operator.value) + 1, depth + 1);
      left = { form: 'binary', operator: operator.value, left, right, location: operator.location };
    }
    return left;
  }
  function readStage() {
    const name = ofKind('word', 'a stage name');
    expect('requires');
    const capabilities = [ofKind('word', 'a capability')];
    while (has(',')) capabilities.push(ofKind('word', 'a capability'));
    expect('{');
    const outputs = [];
    while (has('output')) outputs.push(field(false));
    const routes = [];
    while (has('goto')) {
      const target = ofKind('word', 'a route target');
      expect('when');
      guardNodes = 0;
      const guard = expression(1, 0);
      expect(';');
      routes.push({ target: target.value, guard, location: target.location });
    }
    expect('otherwise');
    const target = ofKind('word', 'a fallback target');
    expect(';');
    expect('}');
    return {
      name: name.value,
      location: name.location,
      capabilities,
      outputs,
      routes,
      fallback: { target: target.value, location: target.location },
    };
  }
  expect('workflow');
  const name = ofKind('word', 'a workflow name');
  expect('version');
  const version = ofKind('string', 'a version string');
  expect('{');
  const inputs = [];
  while (has('input')) inputs.push(field(true));
  expect('start');
  const entry = ofKind('word', 'a start stage');
  expect(';');
  const stages = [];
  while (has('stage')) stages.push(readStage());
  expect('}');
  ofKind('eof', 'end of file');
  return { name, version, inputs, entry, stages };
}
