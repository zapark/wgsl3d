import { Geometry, type PrimitiveGeometrySource } from '../core/buffer/Geometry';
import type { Camera } from '../core/camera/Camera';
import { Mat4 } from '../core/math/Mat4';
import { Vec3 } from '../core/math/Vec3';
import { AmbientLight, DirectionalLight, PointLight, SpotLight } from '../core/scene/Light';
import type { SceneLight } from '../core/scene/Scene';
import { Group } from '../core/scene/Group';
import { InstancedMesh } from '../core/scene/InstancedMesh';
import { Mesh } from '../core/scene/Mesh';
import { Object3D } from '../core/scene/Object3D';
import { Raycaster } from '../core/scene/Raycaster';
import type { Scene } from '../core/scene/Scene';
import { SkinnedMesh } from '../core/scene/SkinnedMesh';
import { Terrain } from '../core/terrain/Terrain';
import { CommandHistory } from './CommandHistory';
import {
  cloneMaterial,
  serializeScene,
  type SceneDocument,
  type SerializeSceneOptions,
} from './sceneDocument';
import {
  isTransformableTarget,
  restoreTargetSnapshot,
  snapshotTarget,
  snapshotsEqual,
  TransformGizmo,
  type GizmoTarget,
  type TransformGizmoHandle,
  type TransformGizmoMode,
  type TransformSnapshot,
} from './TransformGizmo';

/** Anything the editor can select: scene nodes (Object3D) or lights. */
export type SceneSelection = Object3D | SceneLight;

export type CopyableTarget = Object3D | SceneLight;

export interface SceneEditorOptions {
  scene: Scene;
  camera: Camera;
  /** Pass the WebGPU device, or `null` for the WebGL fallback. */
  device?: GPUDevice | null;
  /** Maximum undo depth. Defaults to 100. */
  historyLimit?: number;
  /**
   * Helper objects that stay in the scene (rendered) but are skipped by picking,
   * duplication and serialization (gizmo markers, brush rings...). Register more
   * with `addHelper()`.
   */
  ignore?: readonly Object3D[];
  /** Gizmo world size as a fraction of the visible world height. Defaults to 0.16. */
  gizmoScreenScale?: number;
  /** Suffix appended to duplicated object / light names. Defaults to `'-copy'`. */
  copySuffix?: string;
  /** Undo label for gizmo drags; defaults to `Transform <name>`. */
  transformLabel?: (target: GizmoTarget) => string;
  /** Called after selections, edits and undo/redo so UIs can refresh. */
  onChange?: (editor: SceneEditor) => void;
}

export type SceneEditorSerializeOptions = Pick<
  SerializeSceneOptions,
  'camera' | 'terrainColorAt' | 'geometry'
>;

export function isSceneLight(value: unknown): value is SceneLight {
  return (
    value instanceof AmbientLight ||
    value instanceof DirectionalLight ||
    value instanceof PointLight ||
    value instanceof SpotLight
  );
}

function isDescendantOf(node: Object3D, ancestor: Object3D): boolean {
  for (let current: Object3D | null = node; current; current = current.parent) {
    if (current === ancestor) return true;
  }
  return false;
}

function insertChildAt(parent: Object3D, child: Object3D, index: number): void {
  parent.add(child);
  const last = parent.children.length - 1;
  const target = Math.max(0, Math.min(index, last));
  if (target < last) {
    parent.children.splice(target, 0, parent.children.pop() as Object3D);
  }
}

function assertTransformTuple(value: readonly number[], label: string): void {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  ) {
    throw new Error(`[wgsl-engine] ${label} must be [x, y, z] finite numbers.`);
  }
}

function targetName(target: SceneSelection): string {
  return target.name || '(unnamed)';
}

function cloneLight(light: SceneLight, name: string): SceneLight {
  if (light instanceof AmbientLight) {
    return new AmbientLight({
      name,
      color: [light.color.x, light.color.y, light.color.z],
      intensity: light.intensity,
    });
  }
  if (light instanceof DirectionalLight) {
    return new DirectionalLight({
      name,
      direction: [light.direction.x, light.direction.y, light.direction.z],
      color: [light.color.x, light.color.y, light.color.z],
      intensity: light.intensity,
      castShadow: light.castShadow,
      shadowMapSize: light.shadowMapSize,
      shadowExtent: light.shadowExtent,
      shadowBias: light.shadowBias,
      shadowNormalBias: light.shadowNormalBias,
      shadowStrength: light.shadowStrength,
      shadowSoftness: light.shadowSoftness,
    });
  }
  if (light instanceof PointLight) {
    return new PointLight({
      name,
      position: [light.position.x, light.position.y, light.position.z],
      color: [light.color.x, light.color.y, light.color.z],
      intensity: light.intensity,
      range: light.range,
      decay: light.decay,
      castShadow: light.castShadow,
      shadowMapSize: light.shadowMapSize,
      shadowBias: light.shadowBias,
      shadowNormalBias: light.shadowNormalBias,
      shadowStrength: light.shadowStrength,
      shadowSoftness: light.shadowSoftness,
    });
  }
  return new SpotLight({
    name,
    position: [light.position.x, light.position.y, light.position.z],
    direction: [light.direction.x, light.direction.y, light.direction.z],
    color: [light.color.x, light.color.y, light.color.z],
    intensity: light.intensity,
    range: light.range,
    decay: light.decay,
    angle: light.angle,
    penumbra: light.penumbra,
    castShadow: light.castShadow,
    shadowMapSize: light.shadowMapSize,
    shadowBias: light.shadowBias,
    shadowNormalBias: light.shadowNormalBias,
    shadowStrength: light.shadowStrength,
    shadowSoftness: light.shadowSoftness,
  });
}

/**
 * Releases GPU resources owned by a detached node subtree: every unique mesh
 * geometry, instanced instance buffers and terrain chunk geometry (materials
 * and textures are left to the application). Removes the node from its parent.
 */
export function destroySceneObject(object: Object3D): void {
  const geometries = new Set<Geometry>();
  const terrains: Terrain[] = [];
  const visit = (node: Object3D): void => {
    if (node instanceof Terrain) {
      terrains.push(node);
      return;
    }
    if (node instanceof Mesh) {
      geometries.add(node.geometry);
      if (node instanceof InstancedMesh) node.destroy();
    }
    for (const child of node.children) visit(child);
  };
  visit(object);
  for (const geometry of geometries) geometry.destroy();
  for (const terrain of terrains) terrain.destroy();
  if (object.parent) object.parent.remove(object);
}

/**
 * Scene-graph editor controller: selection, analytic terrain/mesh picking,
 * gizmo drags, undoable add/delete/duplicate/transform/terrain-sculpt commands
 * and scene-document serialization (ignoring gizmo and helper objects).
 *
 * The editor owns a `TransformGizmo` parented to the scene and registers it as
 * an ignored helper, so renderers draw it while `serialize()` leaves it out.
 */
export class SceneEditor {
  readonly scene: Scene;
  readonly camera: Camera;
  readonly device: GPUDevice | null;
  readonly history: CommandHistory;
  readonly gizmo: TransformGizmo;

  private readonly helpers = new Set<Object3D>();
  private readonly raycaster = new Raycaster();
  private readonly copySuffix: string;
  private readonly transformLabel?: (target: GizmoTarget) => string;
  private readonly onChange?: (editor: SceneEditor) => void;
  private selectedValue: SceneSelection | null = null;

  private readonly scratchMatrix = new Mat4();
  private readonly scratchZero = new Vec3();
  private readonly scratchOne = new Vec3(1, 1, 1);

  constructor(options: SceneEditorOptions) {
    this.scene = options.scene;
    this.camera = options.camera;
    this.device = options.device ?? null;
    this.copySuffix = options.copySuffix ?? '-copy';
    this.transformLabel = options.transformLabel;
    this.onChange = options.onChange;
    this.history = new CommandHistory({ limit: options.historyLimit });
    for (const helper of options.ignore ?? []) this.helpers.add(helper);
    this.gizmo = new TransformGizmo({
      device: this.device,
      screenScale: options.gizmoScreenScale,
      onChange: () => this.notifyChange(),
      onDragStart: () => this.notifyChange(),
      onDragEnd: (target, before, after, changed) => {
        if (changed) {
          this.history.push({
            label: this.defaultTransformLabel(target),
            undo: () => {
              restoreTargetSnapshot(target, before);
              this.notifyChange();
            },
            redo: () => {
              restoreTargetSnapshot(target, after);
              this.notifyChange();
            },
          });
        }
        this.notifyChange();
      },
    });
    this.scene.add(this.gizmo);
  }

  /** Currently selected node or light, or null. */
  get selected(): SceneSelection | null {
    return this.selectedValue;
  }

  /** True when `object` (or a descendant) is an editor helper ignored by picking/serialization. */
  isHelper(object: Object3D): boolean {
    for (let current: Object3D | null = object; current; current = current.parent) {
      if (this.helpers.has(current) || current === this.gizmo) return true;
    }
    return false;
  }

  /** Registered helper roots (includes the gizmo). */
  get helperObjects(): ReadonlySet<Object3D> {
    return this.helpers;
  }

  /** Adds `object` as a helper child of `parent` (default: the scene). */
  addHelper<T extends Object3D>(object: T, parent: Object3D = this.scene): T {
    parent.add(object);
    this.helpers.add(object);
    return object;
  }

  /** Unregisters and detaches a helper. Resources are not destroyed. */
  removeHelper(object: Object3D): void {
    this.helpers.delete(object);
    if (object.parent) object.parent.remove(object);
  }

  notifyChange(): void {
    this.onChange?.(this);
  }

  setMode(mode: TransformGizmoMode): void {
    this.gizmo.setMode(mode);
    this.notifyChange();
  }

  /** Selects a node / light (null clears the selection) and attaches the gizmo when supported. */
  select(node: SceneSelection | null): void {
    this.selectInternal(node);
    this.notifyChange();
  }

  /** Picks the nearest visible mesh or terrain at NDC coordinates without changing selection. */
  pick(ndcX: number, ndcY: number): SceneSelection | null {
    const ray = this.raycaster.setFromCamera(this.camera, ndcX, ndcY);
    const meshes: Mesh[] = [];
    const terrains: Terrain[] = [];
    const collect = (object: Object3D): void => {
      if (!object.visible) return;
      if (object === this.gizmo || this.helpers.has(object)) return;
      if (object instanceof Terrain) {
        terrains.push(object);
        return;
      }
      if (object instanceof Mesh) meshes.push(object);
      for (const child of object.children) collect(child);
    };
    for (const child of this.scene.children) collect(child);

    let best: { node: SceneSelection; distance: number } | null = null;
    if (meshes.length > 0) {
      const hits = this.raycaster.intersectObjects(meshes, false);
      if (hits.length > 0) best = { node: hits[0].object, distance: hits[0].distance };
    }
    for (const terrain of terrains) {
      const hit = terrain.raycast(ray.origin, ray.direction);
      if (hit && (!best || hit.distance < best.distance)) best = { node: terrain, distance: hit.distance };
    }
    return best?.node ?? null;
  }

  /** Picks at NDC coordinates and selects the result (null clears selection). */
  selectAt(ndcX: number, ndcY: number): SceneSelection | null {
    const node = this.pick(ndcX, ndcY);
    this.select(node);
    return node;
  }

  hoverGizmo(ndcX: number, ndcY: number): TransformGizmoHandle | null {
    const ray = this.raycaster.setFromCamera(this.camera, ndcX, ndcY);
    return this.gizmo.hitTest(ray, this.camera);
  }

  clearGizmoHover(): void {
    this.gizmo.clearHover();
  }

  /** Starts dragging the gizmo handle under NDC coordinates. Returns false when no handle is hit. */
  beginGizmoDrag(ndcX: number, ndcY: number): boolean {
    const ray = this.raycaster.setFromCamera(this.camera, ndcX, ndcY);
    return this.gizmo.beginDrag(ray, this.camera, ndcX, ndcY);
  }

  updateGizmoDrag(ndcX: number, ndcY: number): void {
    if (!this.gizmo.dragging) return;
    const ray = this.raycaster.setFromCamera(this.camera, ndcX, ndcY);
    this.gizmo.dragUpdate(ray, this.camera, ndcX, ndcY);
  }

  /** Ends the gizmo drag (recording an undo command when the transform changed). */
  endGizmoDrag(): boolean {
    return this.gizmo.endDrag(this.camera);
  }

  /** Refreshes the gizmo placement for the current camera; call once per frame. */
  update(): void {
    this.gizmo.update(this.camera);
  }

  /** Snapshot of a gizmo target's current local transform. */
  getTransform(target: GizmoTarget): TransformSnapshot {
    return snapshotTarget(target);
  }

  /**
   * Applies a partial local transform to a node or positioned light and records
   * an undo command. Returns false (and records nothing) when nothing changed.
   */
  applyTransform(
    target: GizmoTarget,
    next: Partial<TransformSnapshot>,
    label?: string,
  ): boolean {
    if (!isTransformableTarget(target)) {
      throw new Error('[wgsl-engine] SceneEditor.applyTransform expects an Object3D, PointLight or SpotLight.');
    }
    if (!(target instanceof Object3D) && (next.rotation !== undefined || next.scale !== undefined)) {
      throw new Error('[wgsl-engine] Lights only support position transforms.');
    }
    if (next.position !== undefined) assertTransformTuple(next.position, 'position');
    if (next.rotation !== undefined) assertTransformTuple(next.rotation, 'rotation');
    if (next.scale !== undefined) assertTransformTuple(next.scale, 'scale');

    const before = snapshotTarget(target);
    if (next.position) target.position.set(next.position[0], next.position[1], next.position[2]);
    if (target instanceof Object3D) {
      if (next.rotation) target.rotation.set(next.rotation[0], next.rotation[1], next.rotation[2]);
      if (next.scale) target.scale.set(next.scale[0], next.scale[1], next.scale[2]);
    }
    const after = snapshotTarget(target);
    if (snapshotsEqual(before, after)) return false;
    this.recordTransform(target, before, after, label ?? this.defaultTransformLabel(target));
    return true;
  }

  /** Adds an Object3D to `parent` (default: the scene) with undo support. */
  addObject<T extends Object3D>(
    object: T,
    parent: Object3D = this.scene,
    options: { select?: boolean; label?: string } = {},
  ): T {
    const previousSelection = this.selectedValue;
    const index = parent.children.length;
    parent.add(object);
    const undo = (): void => {
      if (object.parent) object.parent.remove(object);
      if (this.selectionInside(object)) this.selectInternal(previousSelection);
      this.notifyChange();
    };
    const redo = (): void => {
      insertChildAt(parent, object, index);
      if (options.select !== false) this.selectInternal(object);
      this.notifyChange();
    };
    this.history.push({
      label: options.label ?? `Add ${targetName(object)}`,
      undo,
      redo,
    });
    if (options.select !== false) this.selectInternal(object);
    this.notifyChange();
    return object;
  }

  /** Adds a light to the scene with undo support. */
  addLight<T extends SceneLight>(
    light: T,
    options: { select?: boolean; label?: string } = {},
  ): T {
    const previousSelection = this.selectedValue;
    const index = this.scene.lights.length;
    this.scene.lights.splice(index, 0, light);
    const removeLight = (): void => {
      const current = this.scene.lights.indexOf(light);
      if (current >= 0) this.scene.lights.splice(current, 1);
    };
    const undo = (): void => {
      removeLight();
      if (this.selectedValue === light) this.selectInternal(previousSelection);
      this.notifyChange();
    };
    const redo = (): void => {
      removeLight();
      this.scene.lights.splice(Math.min(index, this.scene.lights.length), 0, light);
      if (options.select !== false) this.selectInternal(light);
      this.notifyChange();
    };
    this.history.push({
      label: options.label ?? `Add ${targetName(light)}`,
      undo,
      redo,
    });
    if (options.select !== false) this.selectInternal(light);
    this.notifyChange();
    return light;
  }

  /** Deletes `node` (or the current selection) with undo support. */
  deleteSelection(label?: string): boolean {
    const node = this.selectedValue;
    if (!node) return false;
    this.deleteObject(node, label);
    return true;
  }

  /**
   * Detaches a node or light from the scene with undo support. GPU resources of
   * a deleted subtree are released when the undo command is dropped from history
   * while the node is still detached.
   */
  deleteObject(node: SceneSelection, label?: string): void {
    if (isSceneLight(node)) {
      const previousSelection = this.selectedValue;
      const index = this.scene.lights.indexOf(node);
      if (index === -1) return;
      this.scene.lights.splice(index, 1);
      if (this.selectedValue === node) this.selectInternal(null);
      this.history.push({
        label: label ?? `Delete ${targetName(node)}`,
        undo: () => {
          this.scene.lights.splice(Math.min(index, this.scene.lights.length), 0, node);
          if (previousSelection === node) this.selectInternal(node);
          this.notifyChange();
        },
        redo: () => {
          const current = this.scene.lights.indexOf(node);
          if (current >= 0) this.scene.lights.splice(current, 1);
          if (this.selectedValue === node) this.selectInternal(null);
          this.notifyChange();
        },
      });
      this.notifyChange();
      return;
    }
    const parent = node.parent;
    if (!parent) return;
    const index = parent.children.indexOf(node);
    const previousSelection = this.selectedValue;
    const wasSelected = previousSelection !== null && this.selectionInside(node);
    parent.remove(node);
    if (wasSelected) this.selectInternal(null);
    this.history.push({
      label: label ?? `Delete ${targetName(node)}`,
      undo: () => {
        insertChildAt(parent, node, index);
        if (wasSelected) this.selectInternal(previousSelection);
        this.notifyChange();
      },
      redo: () => {
        if (node.parent) node.parent.remove(node);
        if (this.selectionInside(node)) this.selectInternal(null);
        this.notifyChange();
      },
      dispose: () => {
        if (!node.parent) destroySceneObject(node);
      },
    });
    this.notifyChange();
  }

  /** Duplicates the current selection in place (offset for terrains) with undo support. */
  duplicateSelection(label?: string): SceneSelection | null {
    const source = this.selectedValue;
    if (!source) return null;
    if (isSceneLight(source)) {
      const copy = cloneLight(source, this.uniqueName(source.name));
      const index = this.scene.lights.length;
      this.scene.lights.push(copy);
      const undo = (): void => {
        const current = this.scene.lights.indexOf(copy);
        if (current >= 0) this.scene.lights.splice(current, 1);
        if (this.selectedValue === copy) this.selectInternal(source);
        this.notifyChange();
      };
      const redo = (): void => {
        const current = this.scene.lights.indexOf(copy);
        if (current >= 0) this.scene.lights.splice(current, 1);
        this.scene.lights.splice(Math.min(index, this.scene.lights.length), 0, copy);
        this.selectInternal(copy);
        this.notifyChange();
      };
      this.history.push({
        label: label ?? `Duplicate ${targetName(source)}`,
        undo,
        redo,
      });
      this.selectInternal(copy);
      this.notifyChange();
      return copy;
    }
    const copy = this.cloneObject(source);
    const parent = source.parent ?? this.scene;
    const index = parent.children.length;
    parent.add(copy);
    this.history.push({
      label: label ?? `Duplicate ${targetName(source)}`,
      undo: () => {
        if (copy.parent) copy.parent.remove(copy);
        if (this.selectedValue === copy) this.selectInternal(source);
        this.notifyChange();
      },
      redo: () => {
        insertChildAt(parent, copy, index);
        this.selectInternal(copy);
        this.notifyChange();
      },
      dispose: () => {
        if (!copy.parent) destroySceneObject(copy);
      },
    });
    this.selectInternal(copy);
    this.notifyChange();
    return copy;
  }

  /**
   * Records a terrain sculpt stroke. `before` / `after` are full height copies
   * (as returned by `terrain.getHeights()`) and the terrain must currently hold
   * `after`. Returns false (and records nothing) when the samples are identical.
   */
  commitTerrainHeights(
    terrain: Terrain,
    before: Float32Array,
    after: Float32Array,
    label = 'Sculpt terrain',
  ): boolean {
    const expected = terrain.columns * terrain.rows;
    if (before.length !== expected || after.length !== expected) {
      throw new Error(
        `[wgsl-engine] commitTerrainHeights expects ${expected} height samples, got ${before.length} and ${after.length}.`,
      );
    }
    let changed = false;
    for (let i = 0; i < expected; i++) {
      if (before[i] !== after[i]) {
        changed = true;
        break;
      }
    }
    if (!changed) return false;
    const beforeCopy = new Float32Array(before);
    const afterCopy = new Float32Array(after);
    this.history.push({
      label,
      undo: () => {
        terrain.setHeights(beforeCopy);
        this.notifyChange();
      },
      redo: () => {
        terrain.setHeights(afterCopy);
        this.notifyChange();
      },
    });
    this.notifyChange();
    return true;
  }

  /** Serializes the scene, skipping the gizmo and all registered helpers. */
  serialize(options: SceneEditorSerializeOptions = {}): SceneDocument {
    const ignore: Object3D[] = [...this.helpers, this.gizmo];
    return serializeScene(this.scene, {
      camera: options.camera ?? this.camera,
      ignore,
      terrainColorAt: options.terrainColorAt,
      geometry: options.geometry,
    });
  }

  undo(): boolean {
    return this.history.undo();
  }

  redo(): boolean {
    return this.history.redo();
  }

  /** Detaches the gizmo and clears pending commands. Does not destroy the scene. */
  dispose(): void {
    this.selectInternal(null);
    this.history.clear();
    this.gizmo.destroy();
    this.helpers.clear();
  }

  private selectInternal(node: SceneSelection | null): void {
    this.selectedValue = node;
    if (node && isTransformableTarget(node)) {
      this.gizmo.attach(node);
    } else {
      this.gizmo.attach(null);
    }
  }

  private selectionInside(root: Object3D): boolean {
    const selection = this.selectedValue;
    return selection instanceof Object3D && isDescendantOf(selection, root);
  }

  private defaultTransformLabel(target: GizmoTarget): string {
    return this.transformLabel?.(target) ?? `Transform ${targetName(target)}`;
  }

  private recordTransform(
    target: GizmoTarget,
    before: TransformSnapshot,
    after: TransformSnapshot,
    label: string,
  ): void {
    this.history.push({
      label,
      undo: () => {
        restoreTargetSnapshot(target, before);
        this.notifyChange();
      },
      redo: () => {
        restoreTargetSnapshot(target, after);
        this.notifyChange();
      },
    });
    this.notifyChange();
  }

  private uniqueName(name: string): string {
    const base = name || 'object';
    const existing = new Set<string>();
    const collect = (node: Object3D): void => {
      if (node === this.gizmo || this.helpers.has(node)) return;
      if (node.name) existing.add(node.name);
      for (const child of node.children) collect(child);
    };
    for (const child of this.scene.children) collect(child);
    for (const light of this.scene.lights) if (light.name) existing.add(light.name);
    let candidate = `${base}${this.copySuffix}`;
    if (!existing.has(candidate)) return candidate;
    let suffix = 2;
    while (existing.has(`${candidate} ${suffix}`)) suffix++;
    return `${candidate} ${suffix}`;
  }

  private cloneObject(node: Object3D): Object3D {
    if (node instanceof Terrain) {
      const name = this.uniqueName(node.name);
      const copy = node.clone({
        shareGeometry: true,
        material: cloneMaterial(node.material),
        label: name,
        copyTransform: true,
        copyLodEnabled: true,
      });
      copy.name = name;
      // Offset the copy along the original's local +X axis by its full width.
      this.scratchMatrix.compose(this.scratchZero, node.rotation, this.scratchOne);
      const e = this.scratchMatrix.elements;
      const offset = node.width * Math.abs(node.scale.x);
      copy.position.set(
        node.position.x + e[0] * offset,
        node.position.y + e[1] * offset,
        node.position.z + e[2] * offset,
      );
      copy.visible = node.visible;
      return copy;
    }
    if (node instanceof InstancedMesh || node instanceof SkinnedMesh) {
      const kind = node instanceof InstancedMesh ? 'InstancedMesh' : 'SkinnedMesh';
      throw new Error(
        `[wgsl-engine] SceneEditor cannot duplicate ${kind} "${targetName(node)}".`,
      );
    }
    if (node instanceof Mesh) {
      const source = node.geometry;
      const geometry = new Geometry(this.device, {
        vertices: new Float32Array(source.vertices),
        indices:
          source.indices instanceof Uint32Array
            ? new Uint32Array(source.indices)
            : new Uint16Array(source.indices),
        source: (source.source ?? undefined) as PrimitiveGeometrySource | undefined,
        label: targetName(node),
      });
      const copy = new Mesh(geometry, cloneMaterial(node.material));
      copy.name = this.uniqueName(node.name);
      this.copyTransform(node, copy);
      copy.visible = node.visible;
      copy.castShadow = node.castShadow;
      copy.frustumCulled = node.frustumCulled;
      return copy;
    }
    if (node instanceof Group) {
      const copy = new Group();
      copy.name = this.uniqueName(node.name);
      this.copyTransform(node, copy);
      copy.visible = node.visible;
      for (const child of node.children) {
        if (this.helpers.has(child)) continue;
        copy.add(this.cloneObject(child));
      }
      return copy;
    }
    throw new Error(
      `[wgsl-engine] SceneEditor cannot duplicate object "${targetName(node)}" (${node.constructor.name}).`,
    );
  }

  private copyTransform(source: Object3D, target: Object3D): void {
    target.position.set(source.position.x, source.position.y, source.position.z);
    target.rotation.set(source.rotation.x, source.rotation.y, source.rotation.z);
    target.scale.set(source.scale.x, source.scale.y, source.scale.z);
  }
}
