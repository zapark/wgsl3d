// Runtime assembly: scene document + component library -> plain Scene + optional GPU NaniteRenderer.
import { NaniteRenderer, type NaniteTextures } from '../core/nanite/gpu/NaniteRenderer';
import type { TerrainColorFn } from '../core/terrain/TerrainGeometry';
import { Scene } from '../core/scene/Scene';
import {
  deserializeScene,
  type DeserializedScene,
  type SceneDocument,
  type TerrainNodeDocument,
} from '../editor/sceneDocument';
import type { BuildComponentSceneOptions, ComponentLibrary, ComponentScene } from './library';
import type { ComponentInstance } from './types';

export interface BuildRuntimeSceneOptions {
  textureSize?: number;
  errorThreshold?: number;
  maxDistance?: number;
  shadow?: BuildComponentSceneOptions['shadow'];
  label?: string;
  /** Resolves terrain colorAt palette ids stored in the document. */
  terrainColorAt?: (id: string, node: TerrainNodeDocument) => TerrainColorFn | undefined;
}

export interface RuntimeScene {
  /** Decoded scene document nodes / lights / fog / camera / terrains / components. */
  deserialized: DeserializedScene;
  /** Ready scene containing the decoded meshes, terrains, lights and fog (components are rendered by `nanite`). */
  scene: Scene;
  /** Component instances used for rendering (same order as the document). */
  components: ComponentInstance[];
  /** Packed component variants, instances and CPU fallback data. */
  componentScene: ComponentScene;
  /** GPU renderer when a device was supplied and components exist; `null` on WebGL / CPU-only. */
  nanite: NaniteRenderer | null;
  /** GPU bark/leaf texture arrays owned by this runtime scene (null without a device or components). */
  textures: NaniteTextures | null;
  /** English warnings raised while assembling (e.g. template version mismatches). */
  warnings: string[];
  /** Destroys GPU textures, NaniteRenderer buffers and scene geometries (idempotent). */
  destroy(): void;
}

/**
 * Builds a complete runtime scene from a scene document (v1 or v2) and a
 * component library. Regular nodes are deserialized into a fresh `Scene`;
 * component nodes are grouped into variants, uploaded as GPU texture arrays
 * when a device is available, and wrapped in a `NaniteRenderer`. Component
 * instances whose saved `templateVersion` differs from the registered
 * template are rebuilt with the current template and reported in `warnings`.
 */
export function buildRuntimeScene(
  document: SceneDocument,
  library: ComponentLibrary,
  device: GPUDevice | null,
  options: BuildRuntimeSceneOptions = {},
): RuntimeScene {
  const deserialized = deserializeScene(document, {
    device,
    ...(options.terrainColorAt ? { terrainColorAt: options.terrainColorAt } : {}),
  });
  const warnings: string[] = [];
  for (const instance of deserialized.components) {
    const template = library.get(instance.templateId);
    if (!template) continue;
    if (instance.templateVersion !== undefined && instance.templateVersion !== template.version) {
      warnings.push(
        `[wgsl-engine] Component instance "${instance.id}" references template "${template.id}" ` +
          `v${instance.templateVersion}, but v${template.version} is registered; rebuilt with the current template.`,
      );
    }
  }

  const scene = new Scene();
  deserialized.applyTo(scene);

  const buildOptions: BuildComponentSceneOptions = {};
  if (options.textureSize !== undefined) buildOptions.textureSize = options.textureSize;
  if (options.errorThreshold !== undefined) buildOptions.errorThreshold = options.errorThreshold;
  if (options.maxDistance !== undefined) buildOptions.maxDistance = options.maxDistance;
  if (options.shadow !== undefined) buildOptions.shadow = options.shadow;
  if (options.label !== undefined) buildOptions.label = options.label;
  if (device) buildOptions.device = device;

  const componentScene = library.buildNaniteScene(deserialized.components, buildOptions);
  const textures = componentScene.textures;
  let nanite: NaniteRenderer | null = null;
  try {
    if (device && componentScene.rendererOptions) {
      nanite = new NaniteRenderer(device, componentScene.rendererOptions);
    }
  } catch (error) {
    textures?.bark.destroy();
    textures?.leaf.destroy();
    scene.destroy();
    throw error;
  }

  let destroyed = false;
  return {
    deserialized,
    scene,
    components: deserialized.components,
    componentScene,
    nanite,
    textures,
    warnings,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      nanite?.destroy();
      textures?.bark.destroy();
      textures?.leaf.destroy();
      scene.destroy();
    },
  };
}
