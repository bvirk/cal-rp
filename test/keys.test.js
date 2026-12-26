import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseKeys } from '../tui.js';

const names = (input) => parseKeys(input).keys.map((k) => k.name);
const chars = (input) => parseKeys(input).keys.map((k) => k.value);

test('plain characters are individual keys', () => {
  assert.deepEqual(chars('1a+'), ['1', 'a', '+']);
});

test('recognises CSI arrow and navigation keys', () => {
  assert.deepEqual(names('\x1b[A\x1b[B\x1b[C\x1b[D\x1b[H\x1b[F'), [
    'up',
    'down',
    'right',
    'left',
    'home',
    'end',
  ]);
  assert.deepEqual(names('\x1b[1~\x1b[4~\x1b[3~'), ['home', 'end', 'delete']);
});

test('recognises SS3 application-mode arrows', () => {
  assert.deepEqual(names('\x1bOA\x1bOB\x1bOC\x1bOD'), ['up', 'down', 'right', 'left']);
});

test('keeps incomplete escape sequences buffered across chunks', () => {
  const first = parseKeys('1\x1b[');
  assert.deepEqual(first.keys.map((k) => k.value), ['1']);
  assert.equal(first.rest, '\x1b[');

  const second = parseKeys(`${first.rest}A2`);
  assert.deepEqual(
    second.keys.map((k) => k.name),
    ['up', 'char'],
  );
  assert.equal(second.rest, '');
});

test('unknown sequences are ignored without swallowing later keys', () => {
  assert.deepEqual(names('\x1b[15~x'), ['ignore', 'char']);
});

test('control bytes and supplementary-plane characters are passed through', () => {
  assert.deepEqual(chars('\x04\r'), ['\x04', '\r']);
  assert.deepEqual(chars('😀'), ['😀']);
});
