// Core RPN (reverse Polish notation) evaluation, independent of the terminal UI.
// Every stack item is an array of numbers: a plain number pushes a one-element array
// ([5]), and `c[` / `]` collect values produced between them into an array.
// Binary operations broadcast the shorter item by repeating it, requiring the longer
// length to be a multiple of the shorter one.

/** Number of visible stack slots. When the stack grows past this, the oldest item falls off. */
export const STACK_SIZE = 20;

/** Default significant digits used when printing numbers. */
export const DEFAULT_PRECISION = 5;
export const MIN_PRECISION = 1;
export const MAX_PRECISION = 15;

/** Maximum nesting of user-defined words, protecting against runaway recursion. */
const MAX_CALL_DEPTH = 64;

/** Error raised for user mistakes (bad token, stack underflow, incompatible lengths, ...). */
export class CalcError extends Error {
  constructor(message) {
    super(message);
    this.name = "CalcError";
  }
}

/** Decimal or exponential notation, with optional sign — the subset of JS number syntax we accept. */
const NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** Letters/digits/underscore names for `:` definitions. */
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Elementwise binary operations; each receives (a, b) where b was pushed after a. */
export const BINARY_WORDS = new Map([
  ["+", (a, b) => a + b],
  ["-", (a, b) => a - b],
  ["*", (a, b) => a * b],
  [
    "/",
    (a, b) => {
      if (b === 0) throw new CalcError("division by zero");
      return a / b;
    },
  ],
  ["pow", (a, b) => a ** b],
]);

const DEG = Math.PI / 180;

/** Elementwise unary words. Trig functions work in degrees (sin(90) = 1). */
export const UNARY_WORDS = new Map([
  ["sin", (x) => Math.sin(x * DEG)],
  ["cos", (x) => Math.cos(x * DEG)],
  ["tan", (x) => Math.tan(x * DEG)],
  ["atan", (x) => Math.atan(x) / DEG],
  ["sqrt", (x) => Math.sqrt(x)],
  ["log10", (x) => Math.log10(x)],
  ["log", (x) => Math.log(x)], // natural logarithm
]);

/** Built-in tokens; user definitions may not take these names. */
export const BUILTIN_WORDS = new Set([
  ...BINARY_WORDS.keys(),
  ...UNARY_WORDS.keys(),
  "random",
  "pi",
  "dup",
  "swap",
  "rot",
  "prec",
  "seq(",
  ")",
  "c[",
  "]",
  ":",
  ";",
]);

/**
 * Apply a binary function elementwise to two arrays, broadcasting the shorter one.
 * The longer length must be a multiple of the shorter length; the shorter array is then
 * repeated as a whole (modulo indexing) until both lengths match.
 *
 * Example: [10,20,30,40] and [5,10] with `*` gives [50,200,150,400].
 *
 * @param {number[]} a - Left operand.
 * @param {number[]} b - Right operand.
 * @param {(a: number, b: number) => number} fn - Elementwise operation.
 * @returns {number[]} Array with the longer of the two lengths.
 * @throws {CalcError} When the lengths are incompatible, or division by zero occurs.
 */
export function applyBinary(a, b, fn) {
  const longest = Math.max(a.length, b.length);
  const shortest = Math.min(a.length, b.length);
  if (shortest === 0 || longest % shortest !== 0) {
    throw new CalcError(
      `incompatible array lengths: ${a.length} and ${b.length} — largest must be a multiple of the smallest`,
    );
  }
  const result = new Array(longest);
  for (let i = 0; i < longest; i++) {
    result[i] = fn(a[i % a.length], b[i % b.length]);
  }
  return result;
}

/**
 * Format one number with the active precision (significant digits).
 * Values are rounded to `precision` significant digits; fixed notation is used while
 * comfortable, switching to exponential notation such as `1.56e+3` for large or tiny
 * magnitudes, following `Number.prototype.toPrecision`. Trailing zeros are trimmed.
 *
 * @param {number} value
 * @param {number} [precision=DEFAULT_PRECISION] - Significant digits (1..15).
 * @returns {string}
 */
export function formatNumber(value, precision = DEFAULT_PRECISION) {
  if (!Number.isFinite(value)) return String(value);
  if (Object.is(value, -0)) value = 0;

  let text = value.toPrecision(precision);
  const [mantissa, exponent] = text.split("e");
  let trimmed = mantissa;
  if (trimmed.includes(".")) trimmed = trimmed.replace(/\.?0+$/, "");
  text = exponent === undefined ? trimmed : `${trimmed}e${exponent}`;
  return text;
}

/** Render a stack item in the [1,2,3] notation used by the UI. */
export function formatItem(item, precision = DEFAULT_PRECISION) {
  return `[${item.map((value) => formatNumber(value, precision)).join(",")}]`;
}

/**
 * Evaluate one line of RPN input against a copy of the stack.
 * Tokens are whitespace separated; processing is atomic: if any token fails, the caller's
 * stack, precision and definitions are left untouched.
 *
 * @param {number[][]} stack - Current stack, last item is the top.
 * @param {string} line - Raw user input from the prompt.
 * @param {number} [stackSize=STACK_SIZE] - Maximum number of items kept on the stack.
 * @param {number} [precision=DEFAULT_PRECISION] - Current display precision (significant digits).
 * @param {Map<string, string[]>} [definitions] - User-defined words from earlier lines.
 * @returns {{ stack: number[][], tokens: string[], precision: number, definitions: Map<string, string[]> }}
 * @throws {CalcError} On any invalid input or operation.
 */
export function evaluateLine(
  stack,
  line,
  stackSize = STACK_SIZE,
  precision = DEFAULT_PRECISION,
  definitions = new Map(),
) {
  const next = [...stack];
  const nextDefinitions = new Map(definitions);
  let nextPrecision = precision;
  const tokens = line.trim().split(/\s+/).filter(Boolean);

  /** Baseline stack depths of open `c[` markers (a stack, so nesting works). */
  const marks = [];

  /**
   * Push an item. Capacity is only enforced outside `c[ ... ]`, so a long array literal
   * cannot drop values below its own marker while it is being collected.
   */
  const push = (item) => {
    next.push(item);
    if (marks.length === 0 && next.length > stackSize) next.shift();
  };

  /** Ensure at least `count` items are available, otherwise report a stack underflow. */
  const requireItems = (word, count) => {
    if (next.length < count) {
      throw new CalcError(
        `stack underflow: "${word}" needs ${count} item${count === 1 ? "" : "s"}`,
      );
    }
  };

  /** Read the leading number of a scalar argument item. */
  const scalar = (item) => item[0];

  /**
   * Execute a token list. User-defined words are expanded by recursively executing
   * their stored bodies (looked up at call time, not definition time).
   */
  const run = (list, depth) => {
    let i = 0;
    while (i < list.length) {
      const token = list[i++];

      // Definition: `: name ... ;` stores raw tokens until `;` without executing them.
      if (token === ":") {
        if (i >= list.length) throw new CalcError('missing name after ":"');
        const name = list[i++];
        if (name === ";" || name === ":") throw new CalcError('missing name after ":"');
        if (NUMBER_PATTERN.test(name)) {
          throw new CalcError(`cannot use a number as a definition name: "${name}"`);
        }
        if (BUILTIN_WORDS.has(name)) {
          throw new CalcError(`cannot redefine built-in word: "${name}"`);
        }
        if (!NAME_PATTERN.test(name)) {
          throw new CalcError(`invalid definition name: "${name}"`);
        }
        const body = [];
        while (i < list.length && list[i] !== ";") {
          if (list[i] === ":") throw new CalcError("nested definitions are not supported");
          body.push(list[i++]);
        }
        if (i >= list.length) throw new CalcError('unclosed definition: missing ";"');
        i++; // consume the terminating ";"
        nextDefinitions.set(name, body);
        continue;
      }
      if (token === ";") throw new CalcError('unexpected ";" without ":"');

      // A user-defined word runs its body now; the body itself was captured at definition.
      const customBody = nextDefinitions.get(token);
      if (customBody !== undefined) {
        if (depth >= MAX_CALL_DEPTH) {
          throw new CalcError(`recursion too deep while executing "${token}"`);
        }
        run(customBody, depth + 1);
        continue;
      }

      // c[ marks the current stack depth; ] turns items pushed since then into one array.
      if (token === "c[") {
        marks.push(next.length);
        continue;
      }
      if (token === "]") {
        if (marks.length === 0) {
          throw new CalcError('unexpected "]" without matching "c["');
        }
        const mark = marks.pop();
        // Operators inside c[ may have consumed items below the marker; clamp the baseline.
        const base = Math.min(mark, next.length);
        const collected = next.splice(base);
        const values = collected.flat();
        if (values.length === 0) {
          throw new CalcError('empty array: "c[" ... "]" needs at least one value');
        }
        push(values);
        continue;
      }

      // seq( is a readability marker; the closing ) does the work of building a sequence.
      if (token === "seq(") continue;
      if (token === ")") {
        requireItems(")", 3);
        const third = next.pop();
        const second = next.pop();
        const first = next.pop();
        const start = scalar(first);
        const end = scalar(second);
        const flag = scalar(third);
        if (!Number.isFinite(start) || !Number.isFinite(end)) {
          throw new CalcError('")" needs finite start and end values');
        }
        if (!Number.isInteger(flag) || flag < 0) {
          throw new CalcError('")" count must be a non-negative integer (0 for unit steps)');
        }
        let values;
        if (flag === 0) {
          // Flag 0: every integer from start to end inclusive (descending if start > end).
          if (!Number.isInteger(start) || !Number.isInteger(end)) {
            throw new CalcError('")" with count 0 needs integer start and end');
          }
          const step = end >= start ? 1 : -1;
          values = [];
          for (let v = start; step > 0 ? v <= end : v >= end; v += step) values.push(v);
        } else if (flag === 1) {
          values = [start];
        } else {
          // Flag n > 1: n evenly spaced values from start to end, both inclusive.
          const step = (end - start) / (flag - 1);
          values = Array.from({ length: flag }, (_, index) =>
            index === flag - 1 ? end : start + index * step,
          );
        }
        push(values);
        continue;
      }

      // prec pops a value and changes the number of significant digits used for display.
      if (token === "prec") {
        requireItems("prec", 1);
        const digits = scalar(next.pop());
        if (
          !Number.isInteger(digits) ||
          digits < MIN_PRECISION ||
          digits > MAX_PRECISION
        ) {
          throw new CalcError(
            `prec needs an integer between ${MIN_PRECISION} and ${MAX_PRECISION}`,
          );
        }
        nextPrecision = digits;
        continue;
      }

      const binary = BINARY_WORDS.get(token);
      if (binary) {
        requireItems(token, 2);
        const b = next.pop();
        const a = next.pop();
        push(applyBinary(a, b, binary));
        continue;
      }

      const unary = UNARY_WORDS.get(token);
      if (unary) {
        requireItems(token, 1);
        push(next.pop().map(unary));
        continue;
      }

      if (token === "random") {
        // The count comes from the item's first number, so `5 random` and `c[ 5 ] random`
        // both produce five random values in [0, 1).
        requireItems("random", 1);
        const count = scalar(next.pop());
        if (!Number.isInteger(count) || count < 0) {
          throw new CalcError("random needs a non-negative integer count");
        }
        push(Array.from({ length: count }, () => Math.random()));
        continue;
      }

      if (token === "pi") {
        push([Math.PI]);
        continue;
      }

      if (token === "dup") {
        requireItems("dup", 1);
        push([...next.at(-1)]);
        continue;
      }

      if (token === "swap") {
        requireItems("swap", 2);
        const b = next.pop();
        const a = next.pop();
        next.push(b, a);
        continue;
      }

      if (token === "rot") {
        // Forth-style: (a b c -- b c a), moving the third item to the top.
        requireItems("rot", 3);
        const c = next.pop();
        const b = next.pop();
        const a = next.pop();
        next.push(b, c, a);
        continue;
      }

      if (!NUMBER_PATTERN.test(token)) {
        throw new CalcError(`invalid token: "${token}"`);
      }
      push([Number(token)]);
    }
  };

  run(tokens, 0);

  if (marks.length > 0) {
    throw new CalcError('unclosed "c[": missing "]"');
  }

  return { stack: next, tokens, precision: nextPrecision, definitions: nextDefinitions };
}
