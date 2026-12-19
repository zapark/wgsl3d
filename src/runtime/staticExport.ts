// Single-file static viewer export: embeds a scene document and mounts the runtime viewer from a module URL.
import { validateComponentTextureSize } from '../components/params';
import type { SceneDocument } from '../editor/sceneDocument';

/** Canvas element id used by exported static viewer pages. */
export const STATIC_VIEWER_CANVAS_ID = 'wgsl-viewer-canvas';
/** Status element id used by exported static viewer pages (`dataset.ready` / `dataset.backend`). */
export const STATIC_VIEWER_STATUS_ID = 'wgsl-viewer-status';

const DEFAULT_TITLE = 'wgsl-engine 场景查看器';
const DEFAULT_LIBRARY_URL = './wgsl-engine.js';
const DEFAULT_BACKGROUND: readonly [number, number, number] = [0.76, 0.85, 0.88];

export interface StaticViewerExportOptions {
  /** Scene document embedded in the page (v1 or v2). */
  document: SceneDocument;
  /** Page title. Defaults to `wgsl-engine 场景查看器`. */
  title?: string;
  /** Module URL of the runtime bundle exporting `mountComponentViewer`. Defaults to `./wgsl-engine.js`. */
  libraryUrl?: string;
  /** Start with automatic camera orbit. Defaults to false. */
  autoOrbit?: boolean;
  /** Enable automatic quality control. Defaults to true. */
  autoQuality?: boolean;
  /** Initial error threshold in pixels. Defaults to 2. */
  errorThreshold?: number;
  /** Component texture size. Defaults to 64. */
  textureSize?: number;
  /** Enable shadows. Defaults to true. */
  shadow?: boolean;
  /** Clear color as RGB in 0..1. Defaults to a pale sky blue. */
  backgroundColor?: readonly [number, number, number];
  /** Target frame rate for auto quality. Defaults to 60. */
  targetFps?: number;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function jsLiteral(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function resolveBackground(value: readonly [number, number, number] | undefined): [number, number, number] {
  if (value === undefined) return [DEFAULT_BACKGROUND[0], DEFAULT_BACKGROUND[1], DEFAULT_BACKGROUND[2]];
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error('[wgsl-engine] Static viewer backgroundColor must be an [r, g, b] tuple.');
  }
  for (let i = 0; i < 3; i++) {
    const channel = value[i];
    if (typeof channel !== 'number' || !Number.isFinite(channel) || channel < 0 || channel > 1) {
      throw new Error(
        `[wgsl-engine] Static viewer backgroundColor[${i}] must be a finite number in [0, 1], got ${String(channel)}.`,
      );
    }
  }
  return [value[0], value[1], value[2]];
}

function rgbCss(background: readonly [number, number, number]): string {
  return `rgb(${Math.round(background[0] * 255)}, ${Math.round(background[1] * 255)}, ${Math.round(background[2] * 255)})`;
}

/**
 * Exports a self-contained static viewer HTML page: the scene document is
 * embedded as JSON (with `<` escaped as `\u003c` so it cannot close the
 * inline module script) and a bootstrap script imports `mountComponentViewer`
 * from `libraryUrl`, mounts it on `#wgsl-viewer-canvas` and mirrors live stats
 * to `#wgsl-viewer-status` plus `window.__wgslViewer` / `window.__wgslViewerReady`.
 */
export function exportStaticViewerHtml(options: StaticViewerExportOptions): string {
  if (!options || typeof options !== 'object') {
    throw new Error('[wgsl-engine] Static viewer export requires options with a scene document.');
  }
  const document: unknown = options.document;
  if (document === null || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error('[wgsl-engine] Static viewer export requires a scene document object.');
  }
  const title = options.title ?? DEFAULT_TITLE;
  if (typeof title !== 'string' || title.trim() === '') {
    throw new Error('[wgsl-engine] Static viewer title must be a non-empty string.');
  }
  const libraryUrl = options.libraryUrl ?? DEFAULT_LIBRARY_URL;
  if (typeof libraryUrl !== 'string' || libraryUrl.trim() === '') {
    throw new Error('[wgsl-engine] Static viewer libraryUrl must be a non-empty string.');
  }
  const errorThreshold = options.errorThreshold ?? 2;
  if (typeof errorThreshold !== 'number' || !Number.isFinite(errorThreshold) || errorThreshold <= 0) {
    throw new Error(
      `[wgsl-engine] Static viewer errorThreshold must be a finite number > 0, got ${String(errorThreshold)}.`,
    );
  }
  const targetFps = options.targetFps ?? 60;
  if (typeof targetFps !== 'number' || !Number.isFinite(targetFps) || targetFps <= 0) {
    throw new Error(
      `[wgsl-engine] Static viewer targetFps must be a finite number > 0, got ${String(targetFps)}.`,
    );
  }
  const textureSize = validateComponentTextureSize(options.textureSize ?? 64, 'static viewer textureSize');
  const background = resolveBackground(options.backgroundColor);
  const autoOrbit = options.autoOrbit ?? false;
  const autoQuality = options.autoQuality ?? true;
  const shadow = options.shadow ?? true;

  const viewerOptions = {
    libraryUrl,
    autoOrbit,
    autoQuality,
    errorThreshold,
    textureSize,
    shadow,
    backgroundColor: background,
    targetFps,
  };

  const bootstrap = [
    "const status = document.getElementById('" + STATIC_VIEWER_STATUS_ID + "');",
    "const canvas = document.getElementById('" + STATIC_VIEWER_CANVAS_ID + "');",
    `const sceneDocument = ${jsLiteral(document)};`,
    `const viewerOptions = ${jsLiteral(viewerOptions)};`,
    'window.__wgslViewer = null;',
    'window.__wgslViewerReady = false;',
    'window.__wgslViewerError = null;',
    'try {',
    '  const runtime = await import(viewerOptions.libraryUrl);',
    '  const viewer = await runtime.mountComponentViewer({',
    '    canvas,',
    '    document: sceneDocument,',
    '    autoOrbit: viewerOptions.autoOrbit,',
    '    autoQuality: viewerOptions.autoQuality,',
    '    errorThreshold: viewerOptions.errorThreshold,',
    '    textureSize: viewerOptions.textureSize,',
    '    shadow: viewerOptions.shadow,',
    '    backgroundColor: viewerOptions.backgroundColor,',
    '    targetFps: viewerOptions.targetFps,',
    '  });',
    '  window.__wgslViewer = viewer;',
    '  const sync = () => {',
    '    const stats = viewer.getStats();',
    "    status.dataset.ready = stats.ready ? 'true' : 'false';",
    '    status.dataset.backend = stats.backend;',
    '    status.dataset.mode = stats.mode;',
    '    status.dataset.instances = String(stats.instances);',
    '    status.dataset.variants = String(stats.variants);',
    '    status.dataset.triangles = String(stats.triangles);',
    '    status.dataset.fps = stats.fps.toFixed(1);',
    '    status.dataset.qualityState = stats.qualityState;',
    '    status.dataset.tau = stats.tau.toFixed(2);',
    '    status.dataset.renderScale = stats.renderScale.toFixed(2);',
    "    const backendText = stats.backend === 'webgpu' ? 'WebGPU' : 'WebGL 2';",
    "    const modeText = stats.mode === 'gpu' ? 'GPU Compute' : 'CPU 切面';",
    '    status.textContent =',
    "      '运行时查看器 · ' + backendText + ' · ' + modeText + ' · ' + stats.instances + ' 实例 · ' +",
    "      stats.variants + ' 变体 · ' + stats.triangles + ' 三角形 · ' +",
    "      stats.fps.toFixed(1) + ' FPS · tau ' + stats.tau.toFixed(2) + ' · 缩放 ' + stats.renderScale.toFixed(2);",
    '    requestAnimationFrame(sync);',
    '  };',
    '  sync();',
    '  window.__wgslViewerReady = true;',
    '} catch (error) {',
    '  const message = error instanceof Error ? (error.message || String(error)) : String(error);',
    '  window.__wgslViewerError = message;',
    "  status.dataset.ready = 'error';",
    '  status.dataset.error = message;',
    "  status.classList.add('error');",
    "  status.textContent = '运行时查看器初始化失败：' + message;",
    '  console.error(error);',
    '}',
  ].join('\n');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; background: ${rgbCss(background)}; }
#${STATIC_VIEWER_CANVAS_ID} { position: fixed; inset: 0; width: 100%; height: 100%; display: block; touch-action: none; }
#${STATIC_VIEWER_STATUS_ID} {
  position: fixed; left: 12px; right: 12px; bottom: 12px; margin: 0; padding: 6px 10px;
  border-radius: 8px; background: rgba(8, 14, 22, 0.74); color: #dce8f4;
  font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none;
}
#${STATIC_VIEWER_STATUS_ID}.error { color: #ffd0d0; white-space: normal; }
</style>
</head>
<body>
<canvas id="${STATIC_VIEWER_CANVAS_ID}"></canvas>
<p id="${STATIC_VIEWER_STATUS_ID}" data-ready="false">正在初始化运行时查看器…</p>
<script type="module">
${bootstrap}
</script>
</body>
</html>
`;
}
