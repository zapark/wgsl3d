export interface WgslDiagnostic {
  type: 'error' | 'warning' | 'info';
  message: string;
  /** 1-based line number. */
  lineNum: number;
  /** 1-based column, in UTF-16 code units. */
  linePos: number;
  offset: number;
  length: number;
}

/**
 * Formats WGSL compilation diagnostics as compiler-style blocks with
 * line numbers, source context and caret markers.
 */
export function formatShaderDiagnostics(
  source: string,
  diagnostics: readonly WgslDiagnostic[],
  label?: string,
): string {
  const hasError = diagnostics.some((d) => d.type === 'error');
  const title = hasError ? 'WGSL compilation failed' : 'WGSL compilation completed with warnings';
  const header = label ? `${title} (${label})` : title;
  if (diagnostics.length === 0) return header;

  const lines = source.split(/\r?\n/);
  const blocks = diagnostics.map((d) => formatDiagnostic(d, lines));
  return [header, ...blocks].join('\n\n');
}

function formatDiagnostic(d: WgslDiagnostic, lines: readonly string[]): string {
  const lineIndex = Math.min(Math.max(d.lineNum - 1, 0), Math.max(lines.length - 1, 0));
  const lineText = lines[lineIndex] ?? '';
  const gutter = String(d.lineNum);
  const pad = ' '.repeat(gutter.length);
  const col = Math.min(Math.max(d.linePos - 1, 0), lineText.length);
  // Spans can cross lines; clamp the caret run to what is visible on this line.
  const remaining = Math.max(lineText.length - col, 1);
  const width = Math.min(Math.max(d.length, 1), remaining);
  const caretPad = lineText.slice(0, col).replace(/[^\t]/g, ' ');

  return [
    `${d.type}: ${d.message}`,
    `${pad}--> line ${d.lineNum}, col ${d.linePos}`,
    `${pad} |`,
    `${gutter} | ${lineText}`,
    `${pad} | ${caretPad}${'^'.repeat(width)}`,
  ].join('\n');
}
