/**
 * Splits a WGSL source into its top-level function declarations, keyed by
 * function name. Comments and nested braces are handled so helper functions
 * and entry-like `fn` blocks survive intact. This is what lets a multi-function
 * material chunk (helpers + ambient + light) be handed to hosts whose native
 * function wrappers accept exactly one function per node (three.js `wgslFn`).
 */
export function splitWgslFunctions(source: string): Map<string, string> {
  const functions = new Map<string, string>();
  const length = source.length;
  let i = 0;

  while (i < length) {
    const ch = source[i];

    if (ch === '/' && source[i + 1] === '/') {
      i = skipLineComment(source, i);
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i = skipBlockComment(source, i);
      continue;
    }

    if (ch === 'f' && source[i + 1] === 'n' && !isIdentChar(source[i - 1]) && !isIdentChar(source[i + 2])) {
      const openBrace = findOpeningBrace(source, i + 2);
      if (openBrace === -1) break;

      const closeBrace = findClosingBrace(source, openBrace);
      if (closeBrace === -1) break;

      const text = source.slice(i, closeBrace + 1);
      const nameMatch = /^fn\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(text);
      if (nameMatch !== null) {
        functions.set(nameMatch[1], text);
      }

      i = closeBrace + 1;
      continue;
    }

    i++;
  }

  return functions;
}

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

function skipLineComment(source: string, index: number): number {
  const newline = source.indexOf('\n', index);
  return newline === -1 ? source.length : newline + 1;
}

function skipBlockComment(source: string, index: number): number {
  const end = source.indexOf('*/', index + 2);
  return end === -1 ? source.length : end + 2;
}

/** Finds the `{` that opens the function body, skipping comments. */
function findOpeningBrace(source: string, from: number): number {
  let i = from;
  while (i < source.length) {
    if (source[i] === '/' && source[i + 1] === '/') {
      i = skipLineComment(source, i);
      continue;
    }
    if (source[i] === '/' && source[i + 1] === '*') {
      i = skipBlockComment(source, i);
      continue;
    }
    if (source[i] === '{') return i;
    i++;
  }
  return -1;
}

/** Returns the index of the `}` matching the `{` at `openBrace`. */
function findClosingBrace(source: string, openBrace: number): number {
  let depth = 0;
  let i = openBrace;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      i = skipLineComment(source, i);
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i = skipBlockComment(source, i);
      continue;
    }
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}
