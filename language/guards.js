import { SourceError } from './lexer.js';
import { typeOf } from './types.js';

const BINARY = new Map([
  ['==', { type: 'matching', run: (a, b) => a === b }],
  ['!=', { type: 'matching', run: (a, b) => a !== b }],
  ['<', { type: 'int', run: (a, b) => a < b }],
  ['<=', { type: 'int', run: (a, b) => a <= b }],
  ['>', { type: 'int', run: (a, b) => a > b }],
  ['>=', { type: 'int', run: (a, b) => a >= b }],
  ['&&', { type: 'bool', run: (a, b) => a && b }],
  ['||', { type: 'bool', run: (a, b) => a || b }],
]);

function binaryType(operator, left, right) {
  const spec = BINARY.get(operator);
  if (spec.type === 'matching') return left === right;
  return left === spec.type && right === spec.type;
}

export function fieldTypes(inputs, outputs) {
  return new Map([
    ['input', new Map(inputs.map(({ name, type }) => [name, type]))],
    ['out', new Map(outputs.map(({ name, type }) => [name, type]))],
  ]);
}

export function compileGuard(tree, fields, filename) {
  const code = [];
  function fail(node, message) {
    throw new SourceError(filename, node.location, message);
  }
  function lower(node) {
    switch (node.form) {
      case 'literal': {
        const type = typeOf(node.value);
        if (!type) fail(node, 'literal exceeds the bounds of its field type');
        code.push(['value', node.value]);
        return type;
      }
      case 'reference': {
        const type = fields.get(node.scope)?.get(node.field);
        if (!type) fail(node, 'unknown field ' + node.scope + '.' + node.field);
        code.push(['read', node.scope, node.field]);
        return type;
      }
      case 'unary':
        if (lower(node.child) !== 'bool') fail(node, '! requires a boolean');
        code.push(['!']);
        return 'bool';
      case 'binary': {
        const left = lower(node.left);
        const right = lower(node.right);
        if (!binaryType(node.operator, left, right)) {
          fail(node, 'incompatible operand types for ' + node.operator + ': ' + left + ' and ' + right);
        }
        code.push([node.operator]);
        return 'bool';
      }
      default:
        fail(node, 'invalid expression');
    }
  }
  if (lower(tree) !== 'bool') fail(tree, 'a route guard must be boolean');
  return code;
}

export function verifyGuard(code, fields) {
  if (!Array.isArray(code) || code.length < 1 || code.length > 256) {
    throw new Error('invalid guard instruction count');
  }
  const stack = [];
  for (const instruction of code) {
    if (!Array.isArray(instruction)) throw new Error('invalid guard instruction');
    const [operator, value, field] = instruction;
    if (operator === 'value') {
      const type = typeOf(value);
      if (instruction.length !== 2 || !type) throw new Error('invalid guard constant');
      stack.push(type);
    } else if (operator === 'read') {
      const type = fields.get(value)?.get(field);
      if (instruction.length !== 3 || !type) throw new Error('invalid guard field reference');
      stack.push(type);
    } else if (operator === '!') {
      if (instruction.length !== 1 || stack.pop() !== 'bool') throw new Error('invalid guard negation');
      stack.push('bool');
    } else {
      if (instruction.length !== 1 || !BINARY.has(operator) || stack.length < 2) {
        throw new Error('unknown guard operation or insufficient operands');
      }
      const right = stack.pop();
      if (!binaryType(operator, stack.pop(), right)) throw new Error('invalid guard operand types');
      stack.push('bool');
    }
  }
  if (stack.length !== 1 || stack[0] !== 'bool') throw new Error('guard must leave one boolean');
}

export function evaluateGuard(code, input, output) {
  const stack = [];
  for (const [operator, value, field] of code) {
    switch (operator) {
      case 'value':
        stack.push(value);
        break;
      case 'read':
        stack.push((value === 'input' ? input : output)[field]);
        break;
      case '!':
        stack.push(!stack.pop());
        break;
      default: {
        const right = stack.pop();
        const left = stack.pop();
        stack.push(BINARY.get(operator).run(left, right));
      }
    }
  }
  return stack[0];
}
