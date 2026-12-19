import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  compileShaderModule,
  WgslCompilationError,
} from '../src/core/shader/compileShaderModule';
import type { WgslDiagnostic } from '../src/core/shader/diagnostics';

interface FakeMessage {
  type: 'error' | 'warning' | 'info';
  message: string;
  lineNum: number;
  linePos: number;
  offset: number;
  length: number;
}

function fakeDevice(messages: FakeMessage[], record?: { label?: string; code?: string }): GPUDevice {
  return {
    createShaderModule(descriptor: GPUShaderModuleDescriptor) {
      if (record) {
        record.label = descriptor.label;
        record.code = descriptor.code;
      }
      return {
        getCompilationInfo: async () => ({ messages }),
      } as unknown as GPUShaderModule;
    },
  } as unknown as GPUDevice;
}

const SOURCE = ['@fragment', 'fn fs_main() -> @location(0) vec4<f32> {', '  return vec4<f32>(colr, 1.0);', '}'].join('\n');

function errorMessage(overrides: Partial<FakeMessage> = {}): FakeMessage {
  return {
    type: 'error',
    message: "unresolved value 'colr'",
    lineNum: 3,
    linePos: 20,
    offset: 60,
    length: 4,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('compileShaderModule', () => {
  it('returns the module and forwards label and code when compilation is clean', async () => {
    const record: { label?: string; code?: string } = {};
    const module = await compileShaderModule(fakeDevice([], record), SOURCE, { label: 'clean' });
    expect(module).toBeDefined();
    expect(record.label).toBe('clean');
    expect(record.code).toBe(SOURCE);
  });

  it('does not warn when there are no messages', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await compileShaderModule(fakeDevice([]), SOURCE);
    expect(warn).not.toHaveBeenCalled();
  });

  it('throws a WgslCompilationError carrying formatted diagnostics, source and label', async () => {
    const device = fakeDevice([errorMessage()]);
    const label = 'broken-shader';
    const error = await compileShaderModule(device, SOURCE, { label }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WgslCompilationError);
    const compilationError = error as WgslCompilationError;
    expect(compilationError.name).toBe('WgslCompilationError');
    expect(compilationError.label).toBe(label);
    expect(compilationError.source).toBe(SOURCE);
    expect(compilationError.diagnostics).toEqual([
      { type: 'error', message: "unresolved value 'colr'", lineNum: 3, linePos: 20, offset: 60, length: 4 } satisfies WgslDiagnostic,
    ]);
    expect(compilationError.message).toContain('WGSL compilation failed (broken-shader)');
    expect(compilationError.message).toContain('--> line 3, col 20');
    expect(compilationError.message).toContain('return vec4<f32>(colr, 1.0);');
    expect(compilationError.message).toContain('^'.repeat(4));
  });

  it('logs warnings through console.warn and still resolves the module', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const warning: FakeMessage = { ...errorMessage(), type: 'warning', message: 'unused variable' };
    const module = await compileShaderModule(fakeDevice([warning]), SOURCE, { label: 'warn-shader' });

    expect(module).toBeDefined();
    expect(warn).toHaveBeenCalledTimes(1);
    const text = warn.mock.calls[0][0] as string;
    expect(text).toContain('WGSL compilation completed with warnings (warn-shader)');
    expect(text).toContain('warning: unused variable');
  });

  it('throws when errors appear alongside warnings or info messages', async () => {
    const messages: FakeMessage[] = [
      { ...errorMessage(), type: 'info', message: 'note' },
      errorMessage(),
      { ...errorMessage(), type: 'warning', message: 'something suspicious' },
    ];
    await expect(compileShaderModule(fakeDevice(messages), SOURCE)).rejects.toThrow(/WGSL compilation failed/);
  });
});
