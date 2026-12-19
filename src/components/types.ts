// Component asset library interfaces (see docs/component-platform.md).
import type { NaniteBounds, NaniteDag } from '../core/nanite/types';

/** Scalar values accepted by component parameters. */
export type ParamValue = number | string | boolean;

/** Default texture size used when a component build does not specify one. */
export const DEFAULT_COMPONENT_TEXTURE_SIZE = 64;

/** Flat parameter bag used by untyped library APIs. */
export type ComponentParams = Record<string, ParamValue>;

interface ParamSpecBase {
  key: string;
  label: string;
  description?: string;
}

/** Schema entry describing one editable component parameter. */
export type ParamSpec =
  | (ParamSpecBase & {
      kind: 'number';
      min: number;
      max: number;
      step: number;
      default: number;
      unit?: string;
    })
  | (ParamSpecBase & {
      kind: 'integer';
      min: number;
      max: number;
      step?: number;
      default: number;
      unit?: string;
    })
  | (ParamSpecBase & {
      kind: 'boolean';
      default: boolean;
    })
  | (ParamSpecBase & {
      kind: 'select';
      options: readonly { value: string; label: string }[];
      default: string;
    })
  | (ParamSpecBase & {
      kind: 'color';
      default: string;
    })
  | (ParamSpecBase & {
      kind: 'seed';
      default: number;
    });

export interface ComponentBuildOptions {
  /** Square texture size for bark / leaf layers. Defaults to 64 by the library. */
  textureSize?: number;
}

export interface ComponentBuildStats {
  barkTris: number;
  leafTris: number;
  barkClusters: number;
  leafClusters: number;
  /** Deepest LOD level across bark and leaf DAGs. */
  levels: number;
}

/** Generated renderable asset for one parameter variant of a component template. */
export interface ComponentBuildResult {
  /** Full bark + leaf Nanite DAG. */
  dag: NaniteDag;
  /** RGBA bark texture (rows from the top), already tinted with the template colors. */
  barkTexture: Uint8Array;
  /** RGBA leaf texture (rows from the top, alpha = coverage), already tinted. */
  leafTexture: Uint8Array;
  /** Side length of both textures. */
  textureSize: number;
  /** Local height above the base plane (y = 0), used for instance bounds. */
  height: number;
  bounds: NaniteBounds;
  stats: ComponentBuildStats;
}

/**
 * Component template: a versioned generator that turns parameters into a
 * renderable asset plus the schema needed by editors to edit those parameters.
 */
export interface ComponentTemplate<P extends object = ComponentParams> {
  /** Stable template id, e.g. `tree`. */
  id: string;
  /** Bump when parameters or generation output change to invalidate cached variants. */
  version: number;
  /** Display name shown in asset browsers. */
  name: string;
  /** Asset category, e.g. 植被. */
  category: string;
  description: string;
  /** Editable parameter schema. */
  params: readonly ParamSpec[];
  /** Default parameter values; keys must match `params`. */
  defaults: Readonly<P>;
  /** Builds the renderable asset; synchronous for now, may move to a worker later. */
  build(params: P, options?: ComponentBuildOptions): ComponentBuildResult;
}

/** One placed component instance. Only overrides of the template defaults are stored. */
export interface ComponentInstance<P extends object = ComponentParams> {
  id: string;
  templateId: string;
  /** Template version at instance creation; runtime rebuilds with the current template and warns on mismatch. */
  templateVersion?: number;
  name?: string;
  position: [number, number, number];
  /** Rotation around +Y in radians. */
  rotationY: number;
  /** Uniform scale. */
  scale: number;
  /** Per-instance RGB multiplier applied on top of the variant texture colors (defaults to white). */
  tint?: [number, number, number];
  /** Partial parameter overrides on top of the template defaults. */
  params?: Partial<P>;
  tags?: string[];
}

/** Input accepted by `ComponentLibrary.createInstance`. */
export interface ComponentPlacement<P extends object = ComponentParams> {
  id?: string;
  name?: string;
  position?: readonly [number, number, number];
  rotationY?: number;
  scale?: number;
  tint?: readonly [number, number, number];
  params?: Partial<P>;
  tags?: readonly string[];
}
