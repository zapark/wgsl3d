import { describe, expect, it } from 'vitest';
import { formatShaderDiagnostics, type WgslDiagnostic } from '../src/core/shader/diagnostics';

const SOURCE = [
  '@fragment',
  'fn fs_main() -> @location(0) vec4<f32> {',
  '  return vec4<f32>(colr, 1.0);',
  '}',
].join('\n');

function errorAt(lineNum: number, linePos: number, length: number): WgslDiagnostic {
  return {
    type: 'error',
    message: "unresolved value 'colr'",
    lineNum,
    linePos,
    offset: 0,
    length,
  };
}

describe('formatShaderDiagnostics', () => {
  it('prints header, location, source line and caret marker', () => {
    const text = formatShaderDiagnostics(SOURCE, [errorAt(3, 20, 4)], 'broken-shader');

    expect(text).toBe(
      [
        'WGSL compilation failed (broken-shader)',
        '',
        "error: unresolved value 'colr'",
        ' --> line 3, col 20',
        '  |',
        '3 |   return vec4<f32>(colr, 1.0);',
        '  |                    ^^^^',
      ].join('\n'),
    );
  });

  it('omits the label from the header when none is given', () => {
    const text = formatShaderDiagnostics(SOURCE, [errorAt(3, 20, 4)]);
    expect(text.startsWith('WGSL compilation failed\n')).toBe(true);
  });

  it('uses a warnings header when there are no errors', () => {
    const warning: WgslDiagnostic = { ...errorAt(1, 1, 1), type: 'warning', message: 'unused function' };
    const text = formatShaderDiagnostics(SOURCE, [warning], 'demo');
    expect(text.startsWith('WGSL compilation completed with warnings (demo)')).toBe(true);
  });

  it('clamps caret length to the end of the source line', () => {
    const text = formatShaderDiagnostics(SOURCE, [errorAt(4, 1, 99)]);
    expect(text).toContain('4 | }');
    expect(text).toContain('  | ^');
    expect(text).not.toContain('^^^^^');
  });

  it('supports multi-digit line numbers with aligned gutters', () => {
    const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
    const text = formatShaderDiagnostics(lines.join('\n'), [errorAt(12, 6, 2)]);
    expect(text).toContain('12 | line 12');
    expect(text.split('\n').at(-1)).toBe('   | ' + ' '.repeat(5) + '^^');
  });

  it('handles CRLF sources and out-of-range lines without throwing', () => {
    const crlf = '@fragment\r\nfn main() {}\r\n';
    expect(formatShaderDiagnostics(crlf, [errorAt(2, 1, 1)])).toContain('2 | fn main() {}');
    expect(() => formatShaderDiagnostics(SOURCE, [errorAt(99, 1, 1)])).not.toThrow();
  });

  it('returns only the header when there are no diagnostics', () => {
    expect(formatShaderDiagnostics(SOURCE, [])).toBe('WGSL compilation completed with warnings');
  });
});
