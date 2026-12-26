// Terminal UI for the RPN calculator. Plain functions and module-level state — no classes.

import {
  CalcError,
  DEFAULT_PRECISION,
  evaluateLine,
  formatItem,
} from "./calculator.js";

const ESC = "\x1b";

// ANSI style codes; RESET closes every styled span.
const RESET = `${ESC}[0m`;
const BOLD = `${ESC}[1m`;
const DIM = `${ESC}[2m`;
const RED = `${ESC}[31m`;
const GREEN = `${ESC}[32m`;
const BRIGHT_GREEN = `${ESC}[92m`;
const CYAN = `${ESC}[36m`;
const GRAY = `${ESC}[90m`;

// Screen/cursor control: alternate screen, hidden cursor while repainting, clear-line, clear-screen.
const ENTER_ALT = `${ESC}[?1049h`;
const LEAVE_ALT = `${ESC}[?1049l`;
const HIDE_CURSOR = `${ESC}[?25l`;
const SHOW_CURSOR = `${ESC}[?25h`;
const CLEAR_LINE = `${ESC}[2K`;
const CLEAR_SCREEN = `${ESC}[2J`;

/** Cursor position escape for 1-based row and column. */
const at = (row, col) => `${ESC}[${row};${col}H`;

const STACK_SIZE = 20;
// Fixed rows keep the stack and prompt in place across every repaint.
const ROW_TITLE = 1;
const ROW_STACK = 3; // stack slots start at row 3
const ROW_STATUS = ROW_STACK + STACK_SIZE;
const ROW_INPUT = ROW_STATUS + 1;
const PROMPT = "> ";

// ---------------------------------------------------------------------------
// Key sequence parsing
// ---------------------------------------------------------------------------

/** Map a CSI sequence ("\x1b[A", "\x1b[3~", ...) to an action name. */
function mapCsi(sequence) {
  const final = sequence.at(-1);
  const params = sequence.slice(2, -1);
  switch (final) {
    case "A":
      return "up";
    case "B":
      return "down";
    case "C":
      return "right";
    case "D":
      return "left";
    case "H":
      return "home";
    case "F":
      return "end";
    case "~": {
      const n = Number.parseInt(params, 10);
      if (n === 1 || n === 7) return "home";
      if (n === 4 || n === 8) return "end";
      if (n === 3) return "delete";
      return "ignore";
    }
    default:
      return "ignore";
  }
}

/** Map an SS3 sequence (application cursor mode, "\x1bOA" etc.) to an action name. */
function mapSs3(final) {
  return (
    { A: "up", B: "down", C: "right", D: "left", H: "home", F: "end" }[final] ??
    "ignore"
  );
}

/**
 * Split raw terminal input into key events. An incomplete escape sequence or surrogate pair
 * at the end is returned in `rest` so the caller can prepend it to the next chunk.
 *
 * @param {string} input - Buffered raw input text.
 * @returns {{ keys: Array<{name: string, value?: string}>, rest: string }}
 */
export function parseKeys(input) {
  const keys = [];
  let i = 0;

  while (i < input.length) {
    if (input[i] === ESC) {
      if (i + 1 >= input.length) break; // wait for the rest of the sequence
      const next = input[i + 1];

      if (next === "[") {
        // CSI: ESC "[" then parameter bytes until a final byte in 0x40..0x7e.
        let j = i + 2;
        while (
          j < input.length &&
          !(input.charCodeAt(j) >= 0x40 && input.charCodeAt(j) <= 0x7e)
        )
          j++;
        if (j >= input.length) break; // incomplete CSI
        keys.push({ name: mapCsi(input.slice(i, j + 1)) });
        i = j + 1;
      } else if (next === "O") {
        if (i + 2 >= input.length) break; // incomplete SS3
        keys.push({ name: mapSs3(input[i + 2]) });
        i += 3;
      } else {
        // Alt+key or a lone ESC followed by something: swallow the pair.
        keys.push({ name: "ignore" });
        i += 2;
      }
      continue;
    }

    // One full code point (keeps astral characters like emoji as a single edit unit).
    const value = String.fromCodePoint(input.codePointAt(i));
    keys.push({ name: "char", value });
    i += value.length;
  }

  return { keys, rest: input.slice(i) };
}

// ---------------------------------------------------------------------------
// Application state (module-level; the app is a singleton per process)
// ---------------------------------------------------------------------------

/** Stack of array items; last element is the top. */
let stack = [];
/** Number of significant digits used when rendering stack items (set by `prec`). */
let precision = DEFAULT_PRECISION;
/** User-defined words from `: name ... ;` lines, available in later lines. */
let definitions = new Map();
/** Prompt contents as code points so the cursor index maps directly to an array slot. */
let line = [];
let cursor = 0;
/** Submitted lines, oldest first; historyIndex -1 means editing the current draft. */
let history = [];
let historyIndex = -1;
let draft = [];
/** Error text shown on the status row until the next key press. */
let errorMsg = "";
/** Incomplete escape sequence waiting for the next stdin chunk. */
let pendingInput = "";
let exited = false;
let stdin;
let stdout;

// ---------------------------------------------------------------------------
// Prompt editing helpers
// ---------------------------------------------------------------------------

/** Editing a recalled history entry turns it into the working draft. */
function detachHistory() {
  if (historyIndex !== -1) {
    draft = [...line];
    historyIndex = -1;
  }
}

/** Replace the prompt contents and put the cursor at the end. */
function setLine(text) {
  line = Array.from(text);
  cursor = line.length;
}

/** Insert a printable character at the cursor. */
function insert(char) {
  detachHistory();
  line.splice(cursor, 0, char);
  cursor++;
}

/** Delete the whitespace-delimited word before the cursor (Ctrl-W). */
function deleteWordBack() {
  if (cursor === 0) return;
  detachHistory();
  let start = cursor;
  while (start > 0 && line[start - 1] === " ") start--;
  while (start > 0 && line[start - 1] !== " ") start--;
  line.splice(start, cursor - start);
  cursor = start;
}

/** Arrow Up: save the draft if needed, then step toward older history entries. */
function historyUp() {
  if (history.length === 0) return;
  if (historyIndex === -1) {
    draft = [...line];
    historyIndex = history.length - 1;
  } else if (historyIndex > 0) {
    historyIndex--;
  } else {
    return; // already at the oldest entry
  }
  setLine(history[historyIndex]);
}

/** Arrow Down: step toward newer entries, restoring the saved draft past the newest one. */
function historyDown() {
  if (historyIndex === -1) return;
  if (historyIndex < history.length - 1) {
    historyIndex++;
    setLine(history[historyIndex]);
  } else {
    historyIndex = -1;
    setLine(draft.join(""));
  }
}

/** Evaluate the prompt on Enter. Errors keep the input so it can be corrected. */
function submit() {
  const text = line.join("");
  try {
    const result = evaluateLine(stack, text, STACK_SIZE, precision, definitions);
    stack = result.stack;
    precision = result.precision;
    definitions = result.definitions;
  } catch (error) {
    if (error instanceof CalcError) {
      errorMsg = error.message;
      return;
    }
    throw error;
  }

  if (text.trim() !== "") history.push(text);
  line = [];
  cursor = 0;
  historyIndex = -1;
  draft = [];
}

// ---------------------------------------------------------------------------
// Terminal lifecycle
// ---------------------------------------------------------------------------

/** Restore the terminal once, then exit. */
function cleanup() {
  if (exited) return;
  exited = true;
  stdout.off("resize", onResize);
  process.off("SIGTERM", cleanup);
  process.off("SIGINT", cleanup);
  try {
    stdin.setRawMode(false);
  } catch {
    // stdin already closed: nothing to restore.
  }
  stdin.pause();
  stdout.write(`${RESET}${SHOW_CURSOR}${LEAVE_ALT}`);
  process.exit(0);
}

/** Repaint from scratch after a terminal resize so no stale cells remain. */
function onResize() {
  stdout.write(`${CLEAR_SCREEN}${at(1, 1)}`);
  render();
}

/** Handle one chunk of input; quit keys restore the terminal and exit. */
function onData(chunk) {
  const { keys, rest } = parseKeys(pendingInput + chunk);
  pendingInput = rest;
  for (const key of keys) {
    if (handleKey(key)) {
      cleanup();
      return;
    }
  }
  if (!exited) render();
}

/**
 * Apply a single key event.
 * @returns {boolean} True when the app should exit.
 */
function handleKey(key) {
  if (key.name === "ignore") return false;
  errorMsg = "";

  if (key.name !== "char") {
    switch (key.name) {
      case "up":
        historyUp();
        break;
      case "down":
        historyDown();
        break;
      case "left":
        if (cursor > 0) cursor--;
        break;
      case "right":
        if (cursor < line.length) cursor++;
        break;
      case "home":
        cursor = 0;
        break;
      case "end":
        cursor = line.length;
        break;
      case "delete":
        if (cursor < line.length) {
          detachHistory();
          line.splice(cursor, 1);
        }
        break;
    }
    return false;
  }

  const char = key.value;
  const code = char.codePointAt(0);
  switch (char) {
    case "\r":
    case "\n":
      submit();
      return false;
    case "\x03": // Ctrl-C
    case "\x04": // Ctrl-D (documented quit key)
      return true;
    case "\x7f":
    case "\b":
      if (cursor > 0) {
        detachHistory();
        line.splice(--cursor, 1);
      }
      return false;
    case "\x01":
      cursor = 0;
      return false; // Ctrl-A: home
    case "\x05":
      cursor = line.length;
      return false; // Ctrl-E: end
    case "\x02":
      if (cursor > 0) cursor--;
      return false; // Ctrl-B: left
    case "\x06":
      if (cursor < line.length) cursor++;
      return false; // Ctrl-F: right
    case "\x15": // Ctrl-U: clear line
      if (line.length > 0) detachHistory();
      line = [];
      cursor = 0;
      return false;
    case "\x0b": // Ctrl-K: kill to end of line
      if (cursor < line.length) {
        detachHistory();
        line.splice(cursor);
      }
      return false;
    case "\x17":
      deleteWordBack();
      return false; // Ctrl-W: delete word
    case "\x0c":
      stdout.write(`${CLEAR_SCREEN}${at(1, 1)}`);
      return false; // Ctrl-L: repaint
    default:
      // Insert printable characters only; ignore other control bytes (e.g. Ctrl-Z).
      if (code >= 0x20 && code !== 0x7f) insert(char);
      return false;
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** Clip plain text to a column budget, ending with an ellipsis when shortened. */
function clip(text, width) {
  if (text.length <= width) return text;
  return `${text.slice(0, Math.max(0, width - 1))}…`;
}

/** Repaint title, stack slots, status line, and the editable prompt. */
function render() {
  const cols = Math.max(20, stdout.columns || 80);
  const out = [HIDE_CURSOR];

  // Title bar; the hint is only shown while space remains.
  const title = clip(" RPN Calculator", cols - 1);
  const hint = "  + - * / · Enter evaluates · Ctrl-D quits";
  const room = cols - title.length - 1;
  let titleLine = `${BOLD}${CYAN}${title}${RESET}`;
  if (room > 1) titleLine += `${DIM}${clip(hint, room)}${RESET}`;
  out.push(at(ROW_TITLE, 1), CLEAR_LINE, titleLine);

  // Stack slots: deepest (highest label) at the top, top of stack (label 1) nearest the prompt.
  for (let slot = 0; slot < STACK_SIZE; slot++) {
    const index = stack.length - STACK_SIZE + slot;
    const label = `${STACK_SIZE - slot}:`;
    out.push(at(ROW_STACK + slot, 1), CLEAR_LINE, `${GRAY}${label}${RESET} `);
    if (index < 0) {
      out.push(`${DIM}${GRAY}·${RESET}`);
    } else {
      const isTop = index === stack.length - 1;
      const style = isTop ? `${BOLD}${BRIGHT_GREEN}` : GREEN;
      out.push(`${style}${clip(formatItem(stack[index], precision), cols - 4)}${RESET}`);
    }
  }

  // Status row: the latest error, otherwise blank.
  out.push(at(ROW_STATUS, 1), CLEAR_LINE);
  if (errorMsg) out.push(`${RED}${clip(` ✗ ${errorMsg}`, cols - 1)}${RESET}`);

  // Prompt with horizontal scrolling so the cursor stays on screen for long lines.
  const available = Math.max(1, cols - PROMPT.length - 1);
  let start = 0;
  if (line.length > available) {
    start = Math.min(
      Math.max(0, cursor - available + 1),
      line.length - available,
    );
  }
  out.push(
    at(ROW_INPUT, 1),
    CLEAR_LINE,
    `${CYAN}${PROMPT}${RESET}`,
    line.slice(start, start + available).join(""),
    at(ROW_INPUT, PROMPT.length + (cursor - start) + 1),
    SHOW_CURSOR,
  );

  stdout.write(out.join(""));
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Start the calculator on the given streams (defaults are the real terminal). */
export function startApp(inStream = process.stdin, outStream = process.stdout) {
  stdin = inStream;
  stdout = outStream;
  stdout.write(`${ENTER_ALT}${HIDE_CURSOR}${CLEAR_SCREEN}${at(1, 1)}`);
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdin.resume();
  stdin.on("data", onData);
  stdin.on("end", cleanup);
  stdin.on("close", cleanup);
  stdout.on("resize", onResize);
  process.on("SIGTERM", cleanup);
  process.on("SIGINT", cleanup);
  render();
}
