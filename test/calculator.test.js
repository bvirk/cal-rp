import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateLine,
  applyBinary,
  formatItem,
  formatNumber,
  CalcError,
  STACK_SIZE,
  DEFAULT_PRECISION,
} from '../calculator.js';

const close = (actual, expected, eps = 1e-12) => {
  assert.ok(Math.abs(actual - expected) < eps, `expected ${expected}, got ${actual}`);
};

/** Run several lines while carrying stack, precision and definitions along, like the UI does. */
const runLines = (lines, initialStack = []) => {
  let state = {
    stack: initialStack,
    precision: DEFAULT_PRECISION,
    definitions: new Map(),
  };
  for (const line of lines) {
    state = evaluateLine(
      state.stack,
      line,
      STACK_SIZE,
      state.precision,
      state.definitions,
    );
  }
  return state;
};

test('plain numbers become one-element arrays', () => {
  assert.deepEqual(evaluateLine([], '5').stack, [[5]]);
  assert.deepEqual(evaluateLine([], '1 2.5 .5 1.23e+6 -4 +5 6e-2').stack, [
    [1],
    [2.5],
    [0.5],
    [1.23e6],
    [-4],
    [5],
    [0.06],
  ]);
});

test('a plain number and c[ n ] push the same item', () => {
  assert.deepEqual(evaluateLine([], '5').stack, [[5]]);
  assert.deepEqual(evaluateLine([], 'c[ 5 ]').stack, [[5]]);
  assert.equal(formatItem(evaluateLine([], '5').stack[0]), '[5]');
});

test('c[ ... ] collects values, including results of operations inside it', () => {
  const result = evaluateLine([], 'c[ 1 2 3 / ]');
  assert.equal(result.stack.length, 1);
  assert.equal(result.stack[0][0], 1);
  assert.equal(result.stack[0][1], 2 / 3);
  assert.equal(formatItem(result.stack[0], result.precision), '[1,0.66667]');

  assert.deepEqual(evaluateLine([], 'c[ 1 2 + 3 * ]').stack, [[9]]);
  assert.deepEqual(evaluateLine([], 'c[ 10 20 30.5 -4 1.23e+6 ]').stack, [
    [10, 20, 30.5, -4, 1.23e6],
  ]);
  // Values already on the stack below c[ stay there, and nested c[ ] flatten into one array.
  assert.deepEqual(evaluateLine([], '7 c[ 1 2 + ]').stack, [[7], [3]]);
  assert.deepEqual(evaluateLine([], 'c[ c[ 1 2 ] c[ 3 4 ] + ]').stack, [[4, 6]]);
});

test('c[ ] supports a long literal without dropping values while collecting', () => {
  const long = Array.from({ length: STACK_SIZE + 5 }, (_, i) => `${i}`).join(' ');
  const result = evaluateLine([], `c[ ${long} ]`).stack;
  assert.equal(result.length, 1);
  assert.equal(result[0].length, STACK_SIZE + 5);
  assert.equal(result[0][0], 0);
  assert.equal(result[0].at(-1), STACK_SIZE + 4);
});

test('elementwise + - * / on equal-length items', () => {
  assert.deepEqual(evaluateLine([], 'c[ 10 20 ] c[ 5 10 ] +').stack, [[15, 30]]);
  assert.deepEqual(evaluateLine([], 'c[ 10 20 ] c[ 5 10 ] -').stack, [[5, 10]]);
  assert.deepEqual(evaluateLine([], 'c[ 10 20 ] c[ 5 10 ] *').stack, [[50, 200]]);
  assert.deepEqual(evaluateLine([], 'c[ 10 20 ] c[ 5 10 ] /').stack, [[2, 2]]);
});

test('shorter array is repeated by modulo indexing when lengths divide', () => {
  assert.deepEqual(evaluateLine([], 'c[ 10 20 30 40 ] c[ 5 10 ] *').stack, [
    [50, 200, 150, 400],
  ]);
  // Order matters for non-commutative operators, including when the shorter item is on the left.
  assert.deepEqual(evaluateLine([], 'c[ 10 20 30 40 ] c[ 1 2 ] -').stack, [
    [9, 18, 29, 38],
  ]);
  assert.deepEqual(evaluateLine([], 'c[ 1 2 ] c[ 10 20 30 40 ] -').stack, [
    [-9, -18, -29, -38],
  ]);
  // Scalar broadcast against a longer array.
  assert.deepEqual(evaluateLine([], '2 c[ 1 2 3 ] *').stack, [[2, 4, 6]]);
  assert.deepEqual(evaluateLine([], 'c[ 1 2 3 ] 10 +').stack, [[11, 12, 13]]);
});

test('incompatible lengths raise an error and leave the stack unchanged', () => {
  const stack = [
    [1, 2],
    [1, 2, 3],
  ];
  assert.throws(() => evaluateLine(stack, '+'), {
    name: 'CalcError',
    message: 'incompatible array lengths: 2 and 3 — largest must be a multiple of the smallest',
  });
  assert.throws(() => evaluateLine([], 'c[ 1 2 3 4 ] c[ 1 2 3 ] +'), CalcError);
  // The stack is left untouched because evaluation is atomic.
  assert.deepEqual(stack, [
    [1, 2],
    [1, 2, 3],
  ]);
});

test('pow is elementwise with the same broadcasting rules', () => {
  assert.deepEqual(evaluateLine([], '2 3 pow').stack, [[8]]);
  assert.deepEqual(evaluateLine([], 'c[ 2 3 ] 2 pow').stack, [[4, 9]]);
  assert.deepEqual(evaluateLine([], 'c[ 2 3 4 ] c[ 2 2 2 ] pow').stack, [[4, 9, 16]]);
  assert.deepEqual(evaluateLine([], 'c[ 2 3 ] c[ 2 3 ] pow').stack, [[4, 27]]);
});

test('degree-based trig unary words work elementwise', () => {
  close(evaluateLine([], '90 sin').stack[0][0], 1);
  close(evaluateLine([], '0 cos').stack[0][0], 1);
  close(evaluateLine([], '45 tan').stack[0][0], 1);
  close(evaluateLine([], '1 atan').stack[0][0], 45);
  close(evaluateLine([], '0 sin').stack[0][0], 0);

  const sinPair = evaluateLine([], 'c[ 0 90 ] sin').stack[0];
  close(sinPair[0], 0);
  close(sinPair[1], 1);

  const cosPair = evaluateLine([], 'c[ 0 90 ] cos').stack[0];
  close(cosPair[0], 1);
  close(cosPair[1], 0);

  // atan of the tangent of 45 degrees returns 45.
  close(evaluateLine([], '45 tan atan').stack[0][0], 45);
});

test('sqrt, log10 and log (natural) work elementwise', () => {
  assert.deepEqual(evaluateLine([], '9 sqrt').stack, [[3]]);
  assert.deepEqual(evaluateLine([], 'c[ 4 9 16 ] sqrt').stack, [[2, 3, 4]]);
  assert.deepEqual(evaluateLine([], 'c[ 1 10 1000 ] log10').stack, [[0, 1, 3]]);
  const [log1, logE] = evaluateLine([], 'c[ 1 2.718281828459045 ] log').stack[0];
  assert.equal(log1, 0);
  close(logE, 1);
});

test('pi pushes the constant as an item', () => {
  assert.deepEqual(evaluateLine([], 'pi').stack, [[Math.PI]]);
  assert.deepEqual(evaluateLine([], '2 pi *').stack, [[2 * Math.PI]]);
});

test('random produces count values in [0, 1)', () => {
  const stack = evaluateLine([], '5 random').stack;
  assert.equal(stack.length, 1);
  assert.equal(stack[0].length, 5);
  for (const value of stack[0]) {
    assert.ok(value >= 0 && value < 1);
  }
  // c[ 5 ] is the same item as 5, so it behaves the same.
  assert.equal(evaluateLine([], 'c[ 5 ] random').stack[0].length, 5);
  // A multi-number item uses its first number as the count.
  assert.equal(evaluateLine([], 'c[ 3 9 ] random').stack[0].length, 3);
  assert.deepEqual(evaluateLine([], '0 random').stack, [[]]);
  assert.throws(() => evaluateLine([], '-1 random'), {
    name: 'CalcError',
    message: 'random needs a non-negative integer count',
  });
  assert.throws(() => evaluateLine([], '1.5 random'), CalcError);
  assert.throws(() => evaluateLine([], 'random'), CalcError);
});

test('dup, swap and rot manipulate whole items', () => {
  assert.deepEqual(evaluateLine([], 'c[ 1 2 ] dup').stack, [
    [1, 2],
    [1, 2],
  ]);
  assert.deepEqual(evaluateLine([], 'c[ 1 2 ] 3 swap').stack, [
    [3],
    [1, 2],
  ]);
  assert.deepEqual(evaluateLine([], '1 c[ 2 3 ] 4 rot').stack, [
    [2, 3],
    [4],
    [1],
  ]);
  assert.throws(() => evaluateLine([], 'dup'), {
    name: 'CalcError',
    message: 'stack underflow: "dup" needs 1 item',
  });
  assert.throws(() => evaluateLine([], '1 swap'), {
    name: 'CalcError',
    message: 'stack underflow: "swap" needs 2 items',
  });
  assert.throws(() => evaluateLine([], '1 2 rot'), {
    name: 'CalcError',
    message: 'stack underflow: "rot" needs 3 items',
  });
});

test('c[ ] syntax errors are reported', () => {
  for (const [input, message] of [
    ['c[ ]', 'empty array: "c[" ... "]" needs at least one value'],
    ['c[ 1 2', 'unclosed "c[": missing "]"'],
    [']', 'unexpected "]" without matching "c["'],
    ['c[ abc ]', 'invalid token: "abc"'],
    ['c[ 1 + 2 ]', 'stack underflow: "+" needs 2 items'],
  ]) {
    assert.throws(() => evaluateLine([], input), { name: 'CalcError', message });
  }
});

test('formatNumber uses significant digits, trims zeros, and switches to exponential', () => {
  assert.equal(formatNumber(2 / 3), '0.66667');
  assert.equal(formatNumber(3.141592653589793), '3.1416');
  assert.equal(formatNumber(3.937007874015748, 5), '3.937');
  assert.equal(formatNumber(1560, 3), '1.56e+3');
  assert.equal(formatNumber(123456, 5), '1.2346e+5');
  assert.equal(formatNumber(1000, 1), '1e+3');
  assert.equal(formatNumber(0, 5), '0');
  assert.equal(formatNumber(-0, 5), '0');
  assert.equal(formatNumber(Infinity, 5), 'Infinity');
  assert.equal(formatNumber(NaN, 5), 'NaN');
});

test('prec pops a value, persists, and affects display only', () => {
  const first = evaluateLine([[1.23456], [3]], 'prec');
  assert.equal(first.precision, 3);
  assert.deepEqual(first.stack, [[1.23456]]);
  assert.equal(formatItem(first.stack[0], first.precision), '[1.23]');

  const second = evaluateLine([], '1 3 /', STACK_SIZE, first.precision, first.definitions);
  assert.equal(second.stack[0][0], 1 / 3); // stored value keeps full precision
  assert.equal(formatItem(second.stack[0], second.precision), '[0.333]');

  // Precision carries into later calls via the returned state.
  const third = evaluateLine(second.stack, '', STACK_SIZE, second.precision, second.definitions);
  assert.equal(third.precision, 3);

  for (const bad of ['0 prec', '16 prec', '1.5 prec', 'prec']) {
    assert.throws(() => evaluateLine([], bad), CalcError);
  }
  assert.throws(() => evaluateLine([], '0 prec'), {
    name: 'CalcError',
    message: 'prec needs an integer between 1 and 15',
  });
});

test('seq( ... ) creates integer and evenly spaced sequences', () => {
  assert.deepEqual(evaluateLine([], 'seq( 1 4 0 )').stack, [[1, 2, 3, 4]]);
  // seq( is decorative; the closing ) does the work.
  assert.deepEqual(evaluateLine([], '1 4 0 )').stack, [[1, 2, 3, 4]]);
  assert.deepEqual(evaluateLine([], 'seq( 1.5 4 6 )').stack, [[1.5, 2, 2.5, 3, 3.5, 4]]);
  assert.deepEqual(evaluateLine([], 'seq( 3 2 / 4 6 )').stack, [[1.5, 2, 2.5, 3, 3.5, 4]]);
  assert.deepEqual(evaluateLine([], 'seq( 4 1 0 )').stack, [[4, 3, 2, 1]]);
  assert.deepEqual(evaluateLine([], 'seq( 2 2 0 )').stack, [[2]]);
  assert.deepEqual(evaluateLine([], 'seq( 5 1 3 )').stack, [[5, 3, 1]]);
  assert.deepEqual(evaluateLine([], 'seq( 5 5 4 )').stack, [[5, 5, 5, 5]]);

  assert.throws(() => evaluateLine([], '1 4 )'), {
    name: 'CalcError',
    message: 'stack underflow: ")" needs 3 items',
  });
  assert.throws(() => evaluateLine([], 'seq( 1.5 4 0 )'), {
    name: 'CalcError',
    message: '")" with count 0 needs integer start and end',
  });
  assert.throws(() => evaluateLine([], 'seq( 1 4 -2 )'), {
    name: 'CalcError',
    message: '")" count must be a non-negative integer (0 for unit steps)',
  });
  assert.throws(() => evaluateLine([], 'seq( 1 4 2.5 )'), CalcError);
});

test(': name ... ; definitions store words and run them when called', () => {
  const inches = runLines([': inches 25.4 / ;', '100 inches']);
  assert.equal(inches.stack.length, 1);
  assert.equal(formatItem(inches.stack[0], inches.precision), '[3.937]');

  const quad = runLines([
    ': f1 dup dup * 3 * swap -10 * 4 + + ;',
    'c[ -1 f1 0 f1 1 f1 ]',
  ]);
  assert.deepEqual(quad.stack, [[17, 4, -3]]);
  assert.equal(formatItem(quad.stack[0], quad.precision), '[17,4,-3]');

  // A definition can be used right after its ; on the same line.
  assert.deepEqual(runLines([': sq dup * ; 5 sq']).stack, [[25]]);
  // Definition itself does not execute anything or touch the stack.
  assert.deepEqual(runLines([': bad + + + ;']).stack, []);
  // User words may be redefined (but not built-ins), and can call each other.
  assert.deepEqual(runLines([': foo 1 ;', ': twice foo foo + ;', ': foo 2 ;', 'twice']).stack, [
    [4],
  ]);
  // A definition can use c[ ] and change precision when called.
  assert.deepEqual(runLines([': pair c[ 1 2 ] ;', 'pair']).stack, [[1, 2]]);
  assert.equal(runLines([': p3 3 prec ;', 'p3 1 3 /']).precision, 3);
});

test('definitions can be used inside c[ and seq( )', () => {
  const state = runLines([': double 2 * ;', 'c[ 1 double 2 double ]']);
  assert.deepEqual(state.stack, [[2, 4]]);
});

test('definition errors and recursion protection', () => {
  assert.throws(() => runLines([': x 1']), {
    name: 'CalcError',
    message: 'unclosed definition: missing ";"',
  });
  assert.throws(() => runLines([';']), {
    name: 'CalcError',
    message: 'unexpected ";" without ":"',
  });
  assert.throws(() => runLines([':']), { name: 'CalcError', message: 'missing name after ":"' });
  assert.throws(() => runLines([': ;']), CalcError);
  assert.throws(() => runLines([': 1 2 ;']), {
    name: 'CalcError',
    message: 'cannot use a number as a definition name: "1"',
  });
  assert.throws(() => runLines([': + 1 ;']), {
    name: 'CalcError',
    message: 'cannot redefine built-in word: "+"',
  });
  assert.throws(() => runLines([': a : b ; ;']), {
    name: 'CalcError',
    message: 'nested definitions are not supported',
  });
  assert.throws(() => runLines([': bad-name 1 ;']), {
    name: 'CalcError',
    message: 'invalid definition name: "bad-name"',
  });
  assert.throws(() => runLines([': loop loop ;', 'loop']), /recursion too deep/);
  assert.throws(() => runLines([': bad + + + ;', 'bad']), CalcError);
  // A failed call leaves the stack unchanged.
  const original = [[9]];
  assert.throws(() => evaluateLine(original, ': bad + + + ; bad'), CalcError);
  assert.deepEqual(original, [[9]]);
});

test('failed lines do not leak definitions or precision', () => {
  const base = evaluateLine([], ': foo 1 ;');
  assert.throws(
    () => evaluateLine([], ': bar 2 ; 3 prec oops', STACK_SIZE, base.precision, base.definitions),
    CalcError,
  );
  assert.equal(base.definitions.has("bar"), false);
  assert.equal(base.precision, DEFAULT_PRECISION);
});

test('stack size default and cap drop the oldest item', () => {
  const items = Array.from({ length: STACK_SIZE + 1 }, (_, i) => `${i}`).join(' ');
  const result = evaluateLine([], items).stack;
  assert.equal(result.length, STACK_SIZE);
  assert.deepEqual(result[0], [1]);
  assert.deepEqual(result.at(-1), [STACK_SIZE]);
  // Custom stack size still works for tests and smaller layouts.
  assert.deepEqual(evaluateLine([], '1 2 3 4 5', 4).stack, [[2], [3], [4], [5]]);
});

test('operators need two items, unary words need one', () => {
  assert.throws(() => evaluateLine([], '+'), {
    name: 'CalcError',
    message: 'stack underflow: "+" needs 2 items',
  });
  assert.throws(() => evaluateLine([], '1 +'), CalcError);
  assert.throws(() => evaluateLine([], 'sin'), CalcError);
});

test('invalid tokens and division by zero are errors', () => {
  for (const bad of ['abc', '1e', '0x10', '2*3', 'Infinity', 'NaN', '1,2']) {
    assert.throws(() => evaluateLine([], bad), {
      name: 'CalcError',
      message: `invalid token: "${bad}"`,
    });
  }
  assert.throws(() => evaluateLine([], 'c[ 1 2 ] c[ 1 0 ] /'), {
    name: 'CalcError',
    message: 'division by zero',
  });
});

test('failed lines leave the stack untouched (atomic)', () => {
  const original = [[1], [2]];
  assert.throws(() => evaluateLine(original, 'c[ 3 4 ] + oops'), CalcError);
  assert.deepEqual(original, [[1], [2]]);
});

test('blank input changes nothing and applyBinary is exported', () => {
  assert.deepEqual(evaluateLine([[1, 2]], '   ').stack, [[1, 2]]);
  assert.deepEqual(applyBinary([1, 2, 3, 4], [5, 10], (a, b) => a * b), [5, 20, 15, 40]);
});
