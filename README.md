# cal-rp — interactive RPN calculator

A small terminal app (Node.js, ES modules) that evaluates reverse Polish notation
over a stack of array items and a single editable prompt line.

## Run

```sh
npm start        # or: node app.js
npm test         # unit tests for the evaluator and key parser
```

Requires Node 20+ (developed on Node 26).

## Stack items (arrays)

Every stack item is an array of numbers, shown as `[1,2,3]` using the active precision.

- A plain number pushes a one-element array: `5` → `[5]`.
- `c[` marks the current stack depth; tokens after it run normally, and `]` collects
  the values produced since `c[` into a single array item. So `c[ 1 2 3 / ]` computes
  `2/3` inside the literal and pushes `[1,0.66667]`. Nested `c[ ... ]` arrays are
  flattened into the outer one. An empty collection or unclosed `c[` is an error.
- Numbers use decimal or exponential notation: `42`, `-3.5`, `.5`, `1.23e+6`, `6e-2`.

## Words

| Word | Effect |
| --- | --- |
| `+ - * /` | Elementwise on the top two items |
| `pow` | Elementwise power (`a b pow` = a^b) |
| `sin cos tan atan` | Elementwise trig in **degrees** (`90 sin` = `[1]`) |
| `sqrt log10 log` | Elementwise square root, base-10 log, natural log |
| `pi` | Push `[3.141592653589793]` |
| `random` | Pop an item and push that many random values in `[0,1)`; the count is the item's first number, so `5 random` pushes 5 values |
| `prec` | Pop a value (1–15) and use it as the number of significant digits for display (default 5) |
| `seq(` | Optional readability marker before a sequence |
| `)` | Pop three values `start end flag` and push a sequence array |
| `:` … `;` | Define a word: `: name tokens... ;` |
| `dup` | Duplicate the top item |
| `swap` | Swap the top two items |
| `rot` | Rotate the top three: `(a b c -- b c a)` |

### Broadcasting

Binary words (`+ - * / pow`) on two arrays produce an array as long as the longer
one. The longer length must be a multiple of the shorter length; otherwise an error
is shown. The shorter array is repeated as a whole (modulo indexing) to match.

```
c[ 10 20 ] c[ 5 10 ] +          → [15,30]
c[ 10 20 30 40 ] c[ 5 10 ] *    → [50,200,150,400]
5 c[ 1 2 3 ] *                  → [5,10,15]
c[ 1 2 3 ] 10 +                 → [11,12,13]
c[ 1 2 3 ] c[ 1 2 ] +           → error: incompatible array lengths
```

### seq( ... )

`seq(` does nothing itself; `)` pops three numbers `start end flag`:

- `flag = 0`: every integer from `start` to `end` inclusive (descending if start > end).
  `seq( 1 4 0 )` → `[1,2,3,4]`
- `flag = n > 0`: exactly `n` evenly spaced values from `start` to `end`, both inclusive.
  `seq( 1.5 4 6 )` → `[1.5,2,2.5,3,3.5,4]` and `seq( 3 2 / 4 6 )` gives the same.
- `)` also works without the `seq(` marker, since the marker is only decorative.

### Definitions

`: name tokens... ;` stores the tokens until `;` without executing them. Calling
`name` later runs those tokens on the current stack. Definitions persist for the
session and can be used on later lines (or after the `;` on the same line), and may
call other user words. Names are letters, digits and underscores starting with a
letter or underscore; built-in words and numbers cannot be redefined (user words
can be redefined). Recursion is limited to 64 nested calls.

```
: inches 25.4 / ;
100 inches                       → [3.937]

: f1 dup dup * 3 * swap -10 * 4 + + ;
c[ -1 f1 0 f1 1 f1 ]             → [17,4,-3]
```

Definitions are not executed while being defined, and a line that fails part-way
leaves the stack, precision and definitions untouched.

### Precision (`prec`)

Numbers are stored at full double precision and only formatted for display.
`prec` pops a value and sets how many significant digits are shown (integer 1–15,
default **5**). With the default, `2/3` shows as `0.66667`, `100/25.4` as `3.937`,
and a single digit before the point leaves four decimals (`3.1416`). Larger values
lose decimals and switch to exponential notation when needed, e.g. with precision 3,
`1560` shows as `1.56e+3`. Trailing zeros are trimmed.

## Screen and errors

- The stack shows `STACK_SIZE` slots (currently 20), top of stack nearest the prompt.
  Pushing past the full stack drops the oldest item.
- On a successful line the stack updates and the prompt clears, in the same screen
  positions. Entered lines are kept in history.
- On an error (invalid token, stack underflow, incompatible lengths, division by zero,
  bad `c[ ]` / `seq` / definition) the message appears in red and the input stays so it
  can be edited; stack, precision and definitions are not changed.

## Keys

| Key | Action |
| --- | --- |
| Enter | Evaluate line |
| ↑ / ↓ | Older / newer history entry (current input is saved as a draft) |
| ← / → | Move cursor (also Ctrl-B / Ctrl-F) |
| Home / End | Start / end of line (also Ctrl-A / Ctrl-E) |
| Backspace / Delete | Delete before / at cursor |
| Ctrl-W | Delete word before cursor |
| Ctrl-U / Ctrl-K | Clear line / delete to end of line |
| Ctrl-L | Repaint screen |
| Ctrl-D, Ctrl-C | Quit |

The UI uses the alternate screen buffer, raw mode, and ANSI escape codes for fixed
cursor positions and colors. It restores the terminal on exit and on resize repaints.

## Files

- `app.js` — entry point.
- `calculator.js` — pure RPN evaluation (`evaluateLine`, `applyBinary`, formatting) and `CalcError`.
- `tui.js` — key-sequence parser (`parseKeys`) and the terminal UI (`startApp`).
- `test/` — `node:test` suites.
