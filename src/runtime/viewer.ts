// Browser runtime viewer: scene document + component library on WebGPU Nanite or WebGL 2 CPU cuts.
import { FrameMetrics } from '../core/benchmark/FrameMetrics';
import { OrbitController } from '../core/camera/OrbitController';
import { PerspectiveCamera } from '../core/camera/PerspectiveCamera';
import { LambertMaterial } from '../core/material/materials';
import type { ColorValue } from '../core/math/Color';
import type { NaniteStats } from '../core/nanite/gpu/NaniteRenderer';
import { Renderer } from '../core/Renderer';
import { InstancedMesh } from '../core/scene/InstancedMesh';
import { DirectionalLight } from '../core/scene/Light';
import { Scene } from '../core/scene/Scene';
import { createFallbackRenderer, type FallbackRenderer } from '../core/webgl/createFallbackRenderer';
import { buildRuntimeScene, type RuntimeScene } from '../components/runtime';
import type { ComponentLibrary } from '../components/library';
import type { ComponentTemplate } from '../components/types';
import { applyCameraDocument, type SceneDocument } from '../editor/sceneDocument';
import { averageTextureColor, buildCpuCutGeometry, cpuErrorForThreshold } from './cpuFallback';
import { createDefaultComponentLibrary } from './library';
import {
  AutoQualityController,
  type AutoQualityDecision,
  type AutoQualityState,
} from './quality';

const DEFAULT_BACKGROUND: readonly [number, number, number] = [0.76, 0.85, 0.88];
const MAX_PIXEL_RATIO = 2;
const STATS_POLL_MS = 200;

export interface ComponentViewerOptions {
  canvas: HTMLCanvasElement;
  /** Initial scene document; can be replaced later with `loadDocument()`. */
  document?: SceneDocument;
  /** Custom component library. When omitted, a default library is built from `templates`. */
  library?: ComponentLibrary;
  /** Templates for the default library (defaults to tree / rock / bush / grass). */
  templates?: readonly ComponentTemplate<object>[];
  /** `'webgl'` skips WebGPU entirely; `'auto'` (default) prefers WebGPU. */
  prefer?: 'auto' | 'webgl';
  /** Component texture size. Defaults to 64. */
  textureSize?: number;
  /** Initial Nanite error threshold in pixels. Defaults to 2. */
  errorThreshold?: number;
  /** Enable automatic quality control. Defaults to true. */
  autoQuality?: boolean;
  /** Target frame rate for auto quality. Defaults to 60. */
  targetFps?: number;
  /** Slowly orbit the camera automatically. Defaults to false. */
  autoOrbit?: boolean;
  /** Enable shadows. Defaults to true. */
  shadow?: boolean;
  /** Clear color as RGB in 0..1. Defaults to a pale sky blue. */
  backgroundColor?: readonly [number, number, number];
  /** Start the render loop immediately. Defaults to true. */
  autoStart?: boolean;
}

export interface ComponentViewerStats {
  ready: boolean;
  backend: 'webgpu' | 'webgl';
  mode: 'gpu' | 'cpu';
  /** Instances in the loaded document. */
  instances: number;
  /** Distinct component variants. */
  variants: number;
  /** Renderable component types (Nanite types on GPU, variants on CPU). */
  types: number;
  clusters: number;
  triangles: number;
  barkClusters: number;
  leafClusters: number;
  barkTris: number;
  leafTris: number;
  items: number;
  contributingInstances: number;
  errorThreshold: number;
  tau: number;
  renderScale: number;
  autoQuality: boolean;
  targetFps: number;
  qualityState: AutoQualityState;
  qualityAdjustments: number;
  fps: number;
  frameMs: number;
  statsReadbacks: number;
  buildMs: number;
  autoOrbit: boolean;
  shadow: boolean;
  cameraDistance: number;
  width: number;
  height: number;
  warnings: readonly string[];
}

export interface ComponentViewer {
  readonly backend: 'webgpu' | 'webgl';
  readonly mode: 'gpu' | 'cpu';
  readonly canvas: HTMLCanvasElement;
  readonly camera: PerspectiveCamera;
  readonly library: ComponentLibrary;
  start(): void;
  stop(): void;
  destroy(): void;
  loadDocument(document: SceneDocument): void;
  setErrorThreshold(pixels: number): void;
  setAutoQuality(enabled: boolean): void;
  setTargetFps(fps: number): void;
  setAutoOrbit(enabled: boolean): void;
  setRenderScale(scale: number): void;
  setShadow(enabled: boolean): void;
  getStats(): ComponentViewerStats;
}

interface CpuStats {
  clusters: number;
  triangles: number;
  barkClusters: number;
  leafClusters: number;
  barkTris: number;
  leafTris: number;
}

function resolveBackground(value: readonly [number, number, number] | undefined): [number, number, number] {
  if (value === undefined) return [DEFAULT_BACKGROUND[0], DEFAULT_BACKGROUND[1], DEFAULT_BACKGROUND[2]];
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error('[wgsl-engine] Viewer backgroundColor must be an [r, g, b] tuple.');
  }
  for (let i = 0; i < 3; i++) {
    const channel = value[i];
    if (typeof channel !== 'number' || !Number.isFinite(channel) || channel < 0 || channel > 1) {
      throw new Error(
        `[wgsl-engine] Viewer backgroundColor[${i}] must be a finite number in [0, 1], got ${String(channel)}.`,
      );
    }
  }
  return [value[0], value[1], value[2]];
}

/**
 * Mounts a standalone component viewer on a canvas: builds the renderer
 * (WebGPU with WebGL 2 fallback), renders the scene document with GPU Nanite
 * cuts or CPU-fallback cut meshes, and runs orbit controls, auto orbit, stats
 * polling and automatic quality control.
 */
export async function mountComponentViewer(options: ComponentViewerOptions): Promise<ComponentViewer> {
  if (!options || !options.canvas) {
    throw new Error('[wgsl-engine] mountComponentViewer requires a canvas element.');
  }
  const canvas = options.canvas;
  const background = resolveBackground(options.backgroundColor);
  const quality = new AutoQualityController({
    enabled: options.autoQuality ?? true,
    targetFps: options.targetFps ?? 60,
    initialTau: options.errorThreshold ?? 2,
  });
  const textureSize = options.textureSize ?? 64;
  const library =
    options.library ??
    (options.templates ? createDefaultComponentLibrary({ templates: options.templates }) : createDefaultComponentLibrary());

  const app: FallbackRenderer = await createFallbackRenderer({
    canvas,
    prefer: options.prefer ?? 'auto',
    clearColor: { r: background[0], g: background[1], b: background[2], a: 1 },
    msaa: 1,
    label: 'wgsl-engine:viewer',
  });
  const webgpuRenderer = app.renderer instanceof Renderer ? app.renderer : null;
  const device = app.device;
  const gpuReady = app.backend === 'webgpu' && webgpuRenderer !== null && device !== null;

  const camera = new PerspectiveCamera({
    fov: 50,
    aspect: 16 / 9,
    near: 0.2,
    far: 500,
    position: [20, 14, 26],
    target: [0, 2, 0],
  });
  const controls = new OrbitController(camera, canvas, {
    minDistance: 1.2,
    maxDistance: 360,
    maxPolarAngle: Math.PI * 0.49,
  });
  const frameMetrics = new FrameMetrics(60);
  const cpuMaterial = new LambertMaterial({ color: 0xffffff, cullMode: 'none' });
  const emptyScene = new Scene();

  let runtime: RuntimeScene | null = null;
  let cpuMeshes: InstancedMesh[] = [];
  let cpuStats: CpuStats | null = null;
  let shadowLights: DirectionalLight[] = [];
  let shadowEnabled = options.shadow ?? true;
  let autoOrbit = options.autoOrbit ?? false;

  let latestStats: NaniteStats | null = null;
  let statsReadbacks = 0;
  let statsInFlight = false;
  let lastStatsPoll = 0;
  let statsGeneration = 0;
  let buildMs = 0;
  let hasRenderedFrame = false;
  let stopLoop: (() => void) | null = null;
  let destroyed = false;

  const isGpuActive = (): boolean => gpuReady && runtime !== null && runtime.nanite !== null && webgpuRenderer !== null;

  const pixelRatioForScale = (): number => {
    const base = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    return Math.min(MAX_PIXEL_RATIO, base * quality.renderScale);
  };

  const syncCameraAspect = (): void => {
    camera.aspect = canvas.width / Math.max(1, canvas.height);
  };

  const disposeCpuMeshes = (): void => {
    for (const mesh of cpuMeshes) {
      runtime?.scene.remove(mesh);
      mesh.geometry.destroy();
      mesh.destroy();
    }
    cpuMeshes = [];
    cpuStats = null;
  };

  const rebuildCpuMeshes = (): void => {
    disposeCpuMeshes();
    if (!runtime) return;
    const err = cpuErrorForThreshold(quality.tau);
    const componentScene = runtime.componentScene;
    const components = runtime.components;
    let clusters = 0;
    let triangles = 0;
    let barkClusters = 0;
    let leafClusters = 0;
    let barkTris = 0;
    let leafTris = 0;
    for (let variantIndex = 0; variantIndex < componentScene.variants.length; variantIndex++) {
      const variant = componentScene.variants[variantIndex];
      const memberIndices: number[] = [];
      for (let i = 0; i < componentScene.instanceVariant.length && i < components.length; i++) {
        if (componentScene.instanceVariant[i] === variantIndex) memberIndices.push(i);
      }
      if (memberIndices.length === 0) continue;
      const result = variant.result;
      const barkRgb = averageTextureColor(result.barkTexture, result.textureSize, false);
      const leafRgb = averageTextureColor(result.leafTexture, result.textureSize, true);
      const cut = buildCpuCutGeometry(device, result.dag, err, barkRgb, leafRgb);
      clusters += cut.clusters;
      triangles += cut.triangles;
      barkClusters += cut.barkClusters;
      leafClusters += cut.leafClusters;
      barkTris += cut.barkTris;
      leafTris += cut.leafTris;
      if (cut.triangles <= 0) {
        cut.geometry.destroy();
        continue;
      }
      const mesh = new InstancedMesh(device, cut.geometry, cpuMaterial, memberIndices.length, {
        gpuCulling: true,
      });
      mesh.name = `${variant.templateName} cut`;
      mesh.castShadow = shadowEnabled;
      for (let slot = 0; slot < memberIndices.length; slot++) {
        const instance = components[memberIndices[slot]];
        mesh.setTransformAt(
          slot,
          instance.position,
          [0, instance.rotationY, 0],
          [instance.scale, instance.scale, instance.scale],
        );
        const tint = instance.tint ?? [1, 1, 1];
        mesh.setColorAt(slot, [tint[0], tint[1], tint[2]] as ColorValue);
      }
      mesh.setCount(memberIndices.length);
      mesh.computeBoundingSphere();
      runtime.scene.add(mesh);
      cpuMeshes.push(mesh);
    }
    cpuStats = { clusters, triangles, barkClusters, leafClusters, barkTris, leafTris };
  };

  const applyErrorThreshold = (tau: number): void => {
    if (!runtime) return;
    if (isGpuActive() && runtime.nanite) {
      runtime.nanite.setErrorThreshold(tau);
    } else {
      rebuildCpuMeshes();
    }
  };

  const applyRenderScale = (): void => {
    app.resizeToDisplaySize(pixelRatioForScale());
    syncCameraAspect();
  };

  const applyDecision = (decision: AutoQualityDecision): void => {
    if (decision.changed === 'tau') {
      applyErrorThreshold(decision.tau);
    } else {
      applyRenderScale();
    }
  };

  const resetStatsState = (): void => {
    latestStats = null;
    statsReadbacks = 0;
    statsInFlight = false;
    lastStatsPoll = 0;
    statsGeneration++;
  };

  const pollStats = (now: number): void => {
    if (!isGpuActive() || !runtime?.nanite || statsInFlight) return;
    if (now - lastStatsPoll < STATS_POLL_MS) return;
    lastStatsPoll = now;
    statsInFlight = true;
    const activeNanite = runtime.nanite;
    const generation = statsGeneration;
    void activeNanite
      .readStats()
      .then((stats) => {
        if (!runtime || runtime.nanite !== activeNanite || generation !== statsGeneration) return;
        latestStats = stats;
        statsReadbacks++;
      })
      .catch(() => undefined)
      .finally(() => {
        if (generation === statsGeneration) statsInFlight = false;
      });
  };

  const onFrame = (frame: { delta: number }): void => {
    if (destroyed) return;
    app.resizeToDisplaySize(pixelRatioForScale());
    syncCameraAspect();
    if (autoOrbit) {
      controls.rotate(Math.min(Math.max(frame.delta, 0), 0.05) * 0.18, 0);
    }
    controls.update();
    if (runtime) {
      for (const terrain of runtime.deserialized.terrains) terrain.update(camera.position);
      app.render(runtime.scene, camera);
    } else {
      app.render(emptyScene, camera);
    }
    hasRenderedFrame = true;
    const frameMs = Math.max(0, frame.delta * 1000);
    frameMetrics.add(frameMs);
    if (frameMs > 0 && frameMs <= 1000) {
      const decision = quality.addSample(frameMs);
      if (decision) applyDecision(decision);
    }
    pollStats(performance.now());
  };

  const start = (): void => {
    if (destroyed || stopLoop !== null) return;
    stopLoop = app.start(onFrame);
  };

  const stop = (): void => {
    if (stopLoop !== null) {
      stopLoop();
      stopLoop = null;
    }
  };

  const disposeRuntime = (): void => {
    if (!runtime) return;
    webgpuRenderer?.setNanite(null);
    runtime.destroy();
    runtime = null;
    shadowLights = [];
  };

  const loadDocument = (document: SceneDocument): void => {
    if (destroyed) {
      throw new Error('[wgsl-engine] Cannot load a document into a destroyed viewer.');
    }
    const t0 = performance.now();
    const buildOptions = {
      textureSize,
      errorThreshold: quality.tau,
      shadow: { enabled: shadowEnabled },
      label: 'runtime-viewer',
    };
    const next = buildRuntimeScene(document, library, gpuReady ? device : null, buildOptions);
    disposeCpuMeshes();
    disposeRuntime();
    runtime = next;
    resetStatsState();
    const lights: DirectionalLight[] = [];
    for (const light of runtime.deserialized.lights) {
      if (light instanceof DirectionalLight && light.castShadow) {
        lights.push(light);
        light.castShadow = shadowEnabled;
      }
    }
    shadowLights = lights;
    if (runtime.deserialized.camera) {
      applyCameraDocument(camera, runtime.deserialized.camera);
      syncCameraAspect();
      controls.syncFromCamera();
    }
    if (isGpuActive() && runtime.nanite && webgpuRenderer) {
      webgpuRenderer.setNanite(runtime.nanite);
    } else {
      webgpuRenderer?.setNanite(null);
      rebuildCpuMeshes();
    }
    buildMs = performance.now() - t0;
    applyRenderScale();
  };

  const getStats = (): ComponentViewerStats => {
    const activeMode: 'gpu' | 'cpu' = isGpuActive() ? 'gpu' : 'cpu';
    const active = runtime;
    const variants = active?.componentScene.variants.length ?? 0;
    const instances = active?.components.length ?? 0;
    const typeCount = activeMode === 'gpu' && active?.nanite ? active.nanite.info.types.length : variants;
    let barkClusters = 0;
    let leafClusters = 0;
    let barkTris = 0;
    let leafTris = 0;
    let items = 0;
    let contributingInstances = 0;
    if (activeMode === 'gpu') {
      if (latestStats) {
        barkClusters = latestStats.barkClusters;
        leafClusters = latestStats.leafClusters;
        barkTris = latestStats.barkTris;
        leafTris = latestStats.leafTris;
        items = latestStats.items;
        contributingInstances = latestStats.instances;
      }
    } else if (cpuStats) {
      barkClusters = cpuStats.barkClusters;
      leafClusters = cpuStats.leafClusters;
      barkTris = cpuStats.barkTris;
      leafTris = cpuStats.leafTris;
      items = instances;
      contributingInstances = instances;
    }
    const snapshot = frameMetrics.snapshot();
    const dx = camera.position.x - camera.target.x;
    const dy = camera.position.y - camera.target.y;
    const dz = camera.position.z - camera.target.z;
    return {
      ready: hasRenderedFrame,
      backend: app.backend,
      mode: activeMode,
      instances,
      variants,
      types: typeCount,
      clusters: barkClusters + leafClusters,
      triangles: barkTris + leafTris,
      barkClusters,
      leafClusters,
      barkTris,
      leafTris,
      items,
      contributingInstances,
      errorThreshold: quality.tau,
      tau: quality.tau,
      renderScale: quality.renderScale,
      autoQuality: quality.enabled,
      targetFps: quality.targetFps,
      qualityState: quality.qualityState,
      qualityAdjustments: quality.adjustments,
      fps: snapshot.fps,
      frameMs: snapshot.averageMs,
      statsReadbacks,
      buildMs,
      autoOrbit,
      shadow: shadowEnabled,
      cameraDistance: Math.hypot(dx, dy, dz),
      width: canvas.width,
      height: canvas.height,
      warnings: active ? active.warnings : [],
    };
  };

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    stop();
    disposeCpuMeshes();
    disposeRuntime();
    controls.dispose();
    frameMetrics.reset();
    app.destroy();
  };

  if (options.document) {
    loadDocument(options.document);
  }
  if (options.autoStart ?? true) start();

  return {
    get backend() {
      return app.backend;
    },
    get mode() {
      return isGpuActive() ? 'gpu' : 'cpu';
    },
    canvas,
    camera,
    library,
    start,
    stop,
    destroy,
    loadDocument,
    setErrorThreshold(pixels: number): void {
      if (typeof pixels !== 'number' || !Number.isFinite(pixels) || pixels <= 0) {
        throw new Error(
          `[wgsl-engine] Viewer errorThreshold must be a finite number > 0, got ${String(pixels)}.`,
        );
      }
      const tau = quality.setTau(pixels);
      applyErrorThreshold(tau);
    },
    setAutoQuality(enabled: boolean): void {
      quality.setEnabled(Boolean(enabled));
    },
    setTargetFps(fps: number): void {
      quality.setTargetFps(fps);
    },
    setAutoOrbit(enabled: boolean): void {
      autoOrbit = Boolean(enabled);
    },
    setRenderScale(scale: number): void {
      const applied = quality.setRenderScale(scale);
      if (applied > 0) applyRenderScale();
    },
    setShadow(enabled: boolean): void {
      shadowEnabled = Boolean(enabled);
      for (const light of shadowLights) light.castShadow = shadowEnabled;
      for (const mesh of cpuMeshes) mesh.castShadow = shadowEnabled;
      runtime?.nanite?.setShadowEnabled(shadowEnabled);
    },
    getStats,
  };
}
