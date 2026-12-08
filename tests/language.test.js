import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lex, SourceError } from '../language/lexer.js';
import { parse } from '../language/parser.js';
import { bindFields, checkFields, typeOf } from '../language/types.js';
import { evaluateGuard, fieldTypes, verifyGuard } from '../language/guards.js';
import { compile } from '../release/compile.js';

const fleet = { devices: [{ id: 'studio', capabilities: ['view', 'edit'] }] };

function sample(guard, { inputs = 'input urgent: bool = false;', outputs = 'output score: int;' } = {}) {
  return [
    'workflow Studio version "2.0.1" {',
    inputs,
    '  start draft;',
    '  stage draft requires edit {',
    outputs,
    '    goto review when ' + guard + ';',
    '    otherwise done;',
    '  }',
    '  stage review requires view { otherwise done; }',
    '}',
  ].join('\n');
}

test('the lexer tracks CRLF, comments, strings and two-character operators', () => {
  const tokens = lex('# split\r\nname >= -42 "line\\nclip"\r\n!true', 'track.stage');
  assert.deepEqual(tokens.map(({ kind, value, location }) => [kind, value, location.line, location.column]), [
    ['word', 'name', 2, 1],
    ['symbol', '>=', 2, 6],
    ['integer', -42, 2, 9],
    ['string', 'line\nclip', 2, 13],
    ['symbol', '!', 3, 1],
    ['word', 'true', 3, 2],
    ['eof', '', 3, 6],
  ]);
});

test('parser retains required fields and literal defaults separately', () => {
  const program = sample('out.score >= -5', {
    inputs: 'input asset: text; input score: int = -7; input urgent: bool = false;',
  });
  const parsed = parse(program);
  assert.deepEqual(parsed.inputs.map((field) => [field.name, field.type, field.initial?.value]), [
    ['asset', 'text', undefined],
    ['score', 'int', -7],
    ['urgent', 'bool', false],
  ]);
  assert.equal(parsed.stages[0].fallback.target, 'done');
  assert.equal(parsed.stages[0].routes[0].target, 'review');
  assert.equal(parsed.stages[0].routes[0].guard.left.scope, 'out');
});

test('a punctuation or keyword spelling inside a string stays a literal', () => {
  const source = sample('out.take == "input" && out.take != "("', {
    outputs: 'output take: text;',
  });
  const release = compile(source, fleet);
  const code = release.flow.stages[0].routes[0].code;
  assert.equal(evaluateGuard(code, {}, { take: 'input' }), true);
  assert.equal(evaluateGuard(code, {}, { take: '(' }), false);
  assert.equal(evaluateGuard(code, {}, { take: 'out' }), false);
});

test('comparison, negation, conjunction and disjunction have stable precedence', () => {
  const release = compile(sample('!input.urgent || out.score >= 42 && out.score != 49'), fleet);
  const code = release.flow.stages[0].routes[0].code;
  assert.equal(evaluateGuard(code, { urgent: false }, { score: -10 }), true);
  assert.equal(evaluateGuard(code, { urgent: true }, { score: 41 }), false);
  assert.equal(evaluateGuard(code, { urgent: true }, { score: 42 }), true);
  assert.equal(evaluateGuard(code, { urgent: true }, { score: 49 }), false);
  assert.equal(evaluateGuard(code, { urgent: true }, { score: 50 }), true);
});

test('parentheses override precedence and retain scope on matching field names', () => {
  const program = sample('(input.score > out.score || input.score == 10) && !input.urgent', {
    inputs: 'input score: int; input urgent: bool = false;',
  });
  const release = compile(program, fleet);
  const code = release.flow.stages[0].routes[0].code;
  assert.equal(evaluateGuard(code, { urgent: false, score: 10 }, { score: 18 }), true);
  assert.equal(evaluateGuard(code, { urgent: true, score: 10 }, { score: 18 }), false);
  assert.equal(evaluateGuard(code, { urgent: false, score: -5 }, { score: 18 }), false);
});

test('a late guard error identifies the offending scope and file', () => {
  assert.throws(() => compile(sample('out.score > 0 && input.missing'), fleet, 'work.stage'), (error) => {
    assert.ok(error instanceof SourceError);
    assert.match(error.message, /^work\.stage:6:\d+: unknown field input\.missing$/);
    assert.ok(error.location.offset > 0);
    return true;
  });
});

test('guards reject mixed comparisons, invalid negation and non-boolean roots', () => {
  assert.throws(() => compile(sample('out.score == true'), fleet), /incompatible operand types for ==/);
  assert.throws(() => compile(sample('out.score <= "6"'), fleet), /incompatible operand types for <=/);
  assert.throws(() => compile(sample('!out.score'), fleet), /! requires a boolean/);
  assert.throws(() => compile(sample('out.score'), fleet), /guard must be boolean/);
  assert.throws(() => compile(sample('input.urgent || "yes"'), fleet), /incompatible operand types for/);
});

test('lexical limits reject ambiguous numbers and malformed Unicode at original locations', () => {
  assert.throws(() => lex('02', 'number.stage'), /number\.stage:1:1: invalid integer/);
  assert.throws(() => lex('-03', 'number.stage'), /invalid integer/);
  assert.throws(() => lex('1e6', 'number.stage'), /invalid integer/);
  assert.throws(() => lex('9007199254740992', 'number.stage'), /safe range/);
  assert.throws(() => lex('"\\uD800"', 'name.stage'), /unpaired Unicode surrogate/);
  assert.throws(() => lex('"broken\n', 'name.stage'), /control character/);
  assert.throws(() => lex('"unfinished\\', 'name.stage'), /unfinished string escape/);
  assert.throws(() => lex('"bad\\q"', 'name.stage'), /invalid JSON string escape/);
  assert.throws(() => lex('## trivia\nn@me', 'name.stage'), /:2:2: unexpected character/);
});

test('guard complexity limits reject deep and long authored expressions', () => {
  assert.throws(() => compile(sample('!'.repeat(90) + 'true'), fleet), /too complex/);
  assert.throws(() => compile(sample(Array(150).fill('true').join(' && ')), fleet), /too complex/);
  assert.throws(() => compile(sample('('.repeat(64) + 'true' + ')'.repeat(64)), fleet), /too complex/);
});

test('the authored language requires one explicit fallback after conditional routes', () => {
  const withoutFallback = sample('true').replace('    otherwise done;', '');
  assert.throws(() => parse(withoutFallback, 'nofallback.stage'), /expected "otherwise"/);
  const fallbackBeforeRoute = sample('true').replace(
    'goto review when true;\n    otherwise done;',
    'otherwise done;\n    goto review when true;',
  );
  assert.throws(() => parse(fallbackBeforeRoute), /expected "}"/);
  assert.throws(() => parse(sample('true') + '\nworkflow other'), /end of file/);
});

test('declarations report invalid types, duplicate fields and defaults that require no coercion', () => {
  const twice = sample('true', { inputs: 'input x: text; input x: text = "";' });
  assert.throws(() => compile(twice, fleet), /duplicate field x/);
  const wrongType = sample('true', { outputs: 'output duration: decimal;' });
  assert.throws(() => compile(wrongType, fleet), /unknown field type decimal/);
  const wrongValue = sample('true', { inputs: 'input urgent: bool = "false";' });
  assert.throws(() => compile(wrongValue, fleet), /default for urgent must be bool/);
  const invalidVersion = sample('true').replace('2.0.1', '02.0.1');
  assert.throws(() => compile(invalidVersion, fleet), /numeric major.minor.patch/);
});

test('values bind only declared own properties and materialize defaults', () => {
  const fields = [
    { name: '__proto__', type: 'text' },
    { name: 'speed', type: 'int', default: -8 },
    { name: 'constructor', type: 'bool', default: false },
  ];
  checkFields(fields, { defaults: true, label: 'test fields' });
  assert.throws(() => bindFields(fields, {}, 'take'), /missing required field __proto__/);
  const result = bindFields(fields, JSON.parse('{"__proto__":"clip","speed":0}'), 'take');
  assert.equal(Object.getPrototypeOf(result), Object.prototype);
  assert.equal(result.__proto__, 'clip');
  assert.equal(result.speed, 0);
  assert.equal(result.constructor, false);
  assert.throws(() => bindFields(fields, { extra: true }, 'take'), /undeclared field extra/);
});

test('field bounds use UTF-8 bytes and integers retain their exact comparison domain', () => {
  assert.equal(typeOf('🖼'.repeat(1024)), 'text');
  assert.equal(typeOf('🖼'.repeat(1025)), null);
  assert.equal(typeOf('\uDFFF'), null);
  assert.equal(typeOf(Number.MIN_SAFE_INTEGER), 'int');
  assert.equal(typeOf(Number.MAX_SAFE_INTEGER), 'int');
  assert.equal(typeOf(Number.MAX_SAFE_INTEGER + 1), null);
  assert.equal(typeOf(1.5), null);
  assert.equal(typeOf(null), null);
});

test('guard verifier applies stack typing to imported operations even with valid array shape', () => {
  const fields = fieldTypes([{ name: 'enabled', type: 'bool' }], [{ name: 'score', type: 'int' }]);
  verifyGuard([['read', 'out', 'score'], ['value', 0], ['>=']], fields);
  assert.throws(() => verifyGuard([['read', 'input', 'score']], fields), /invalid guard field reference/);
  assert.throws(() => verifyGuard([['value', true], ['value', 0], ['==']], fields), /invalid guard operand/);
  assert.throws(() => verifyGuard([['value', true], ['&&']], fields), /insufficient operands/);
  assert.throws(() => verifyGuard([['value', true], ['value', true]], fields), /leave one boolean/);
  assert.throws(() => verifyGuard([['value', true], ['!','extra']], fields), /invalid guard negation/);
});
