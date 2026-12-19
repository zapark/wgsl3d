import { formatShaderDiagnostics, type WgslDiagnostic } from './diagnostics';

export class WgslCompilationError extends Error {
  readonly diagnostics: readonly WgslDiagnostic[];
  readonly source: string;
  readonly label?: string;

  constructor(source: string, diagnostics: readonly WgslDiagnostic[], label?: string) {
    super(formatShaderDiagnostics(source, diagnostics, label));
    this.name = 'WgslCompilationError';
    this.source = source;
    this.diagnostics = diagnostics;
    this.label = label;
  }
}

export interface CompileShaderOptions {
  label?: string;
}

/**
 * Creates a shader module and waits for compilation info so WGSL errors are
 * reported with line numbers and source context instead of a generic failure.
 */
export async function compileShaderModule(
  device: GPUDevice,
  code: string,
  options: CompileShaderOptions = {},
): Promise<GPUShaderModule> {
  const { label } = options;
  const module = device.createShaderModule({ label, code });
  const info = await module.getCompilationInfo();
  const diagnostics: WgslDiagnostic[] = info.messages.map((m) => ({
    type: m.type,
    message: m.message,
    lineNum: m.lineNum,
    linePos: m.linePos,
    offset: m.offset,
    length: m.length,
  }));

  if (diagnostics.some((d) => d.type === 'error')) {
    throw new WgslCompilationError(code, diagnostics, label);
  }
  if (diagnostics.length > 0) {
    console.warn(formatShaderDiagnostics(code, diagnostics, label));
  }
  return module;
}
