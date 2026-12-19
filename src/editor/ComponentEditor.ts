// Headless component-scene editor controller: selection, gizmo proxy, transactions,
// scatter/erase operations and scene-document serialization. DOM- and GPU-free.
import { Camera } from '../core/camera/Camera';
import { Raycaster } from '../core/scene/Raycaster';
import { Scene } from '../core/scene/Scene';
import { Object3D } from '../core/scene/Object3D';
import { snapPositionToTerrain, sampleTerrainHeight } from '../components/scatter';
import type {
  ScatterComponentInstancesOptions,
  TerrainHeightSource,
} from '../components/scatter';
import { scatterComponentInstances } from '../components/scatter';
import { ComponentLibrary } from '../components/library';
import {
  colorHexToRgb,
  normalizeColorHex,
  normalizeParamValue,
  sanitizeParamOverrides,
} from '../components/params';
import type {
  ComponentInstance,
  ComponentParams,
  ComponentTemplate,
  ParamValue,
} from '../components/types';
import { CommandHistory, type EditorCommand } from './CommandHistory';
import {
  TransformGizmo,
  snapshotTarget,
  type TransformGizmoMode,
  type TransformSnapshot,
} from './TransformGizmo';
import { serializeScene, type SceneDocument } from './sceneDocument';

export type ComponentEditorChangeReason =
  | 'selection'
  | 'preview'
  | 'commit'
  | 'undo'
  | 'redo'
  | 'adopt'
  | 'mode'
  | 'helper';

export type ComponentTintInput = readonly [number, number, number] | string | null;

export interface ComponentEditorOptions {
  scene: Scene;
  camera: Camera;
  library: ComponentLibrary;
  device?: GPUDevice | null;
  /** Terrain height source used for snapping, scatter and picking bounds. */
  terrain?: TerrainHeightSource | null;
  instances?: readonly ComponentInstance[];
  /** Texture size used for variant keys and builds. Defaults to the library default. */
  textureSize?: number;
  historyLimit?: number;
  gizmoScreenScale?: number;
  onChange?: (reason: ComponentEditorChangeReason) => void;
}

export interface PlaceInstanceOptions {
  id?: string;
  name?: string;
  rotationY?: number;
  scale?: number;
  tint?: readonly [number, number, number];
  params?: Record<string, unknown>;
  snap?: boolean;
  select?: boolean;
  label?: string;
}

export interface TransformPatch {
  position?: readonly [number, number, number];
  rotationY?: number;
  scale?: number;
}

export interface EditOptions {
  /** When true the change is previewed without recording undo history. */
  live?: boolean;
  label?: string;
}

export interface EditParamsOptions extends EditOptions {
  /** Ignore the active transaction and push immediately (default false). */
  replace?: boolean;
}

export interface ComponentScatterOptions
  extends Omit<ScatterComponentInstancesOptions<Record<string, unknown>>, 'terrain' | 'center'> {
  templateId: string;
  center: readonly [number, number];
  snapToTerrain?: boolean;
  terrain?: TerrainHeightSource;
}

export interface ComponentScatterEditOptions {
  /** Preview only; the caller commits the surrounding transaction. */
  live?: boolean;
}

export interface ScatterEraseOptions extends EditOptions {
  includeTags?: readonly string[];
}

interface EditorState {
  instances: ComponentInstance[];
  selection: string[];
  activeId: string | null;
}

function cloneInstance(instance: ComponentInstance): ComponentInstance {
  const copy: ComponentInstance = {
    ...instance,
    position: [instance.position[0], instance.position[1], instance.position[2]],
  };
  if (instance.tint) copy.tint = [instance.tint[0], instance.tint[1], instance.tint[2]];
  if (instance.params) copy.params = { ...instance.params };
  if (instance.tags) copy.tags = [...instance.tags];
  return copy;
}

function cloneInstances(instances: readonly ComponentInstance[]): ComponentInstance[] {
  return instances.map(cloneInstance);
}

function isFiniteTuple(value: unknown, length: number): value is number[] {
  return Array.isArray(value) && value.length === length && value.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function normalizeTintInput(tint: ComponentTintInput | undefined): [number, number, number] | undefined {
  if (tint === null || tint === undefined) return undefined;
  if (typeof tint === 'string') {
    const hex = normalizeColorHex(tint);
    if (!hex) throw new Error(`[wgsl-engine] Invalid component tint color '${tint}'.`);
    return colorHexToRgb(hex);
  }
  if (!isFiniteTuple(tint, 3)) {
    throw new Error('[wgsl-engine] Component tint must be a hex color or three finite numbers.');
  }
  return [Math.max(0, tint[0]), Math.max(0, tint[1]), Math.max(0, tint[2])];
}

function positionsEqual(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/**
 * Component-aware editor controller. Owns the component instance list, a
 * multi-selection, a proxy object driven by `TransformGizmo`, undo/redo via
 * `CommandHistory`, and transactional previews for brush strokes and sliders.
 */
export class ComponentEditor {
  readonly library: ComponentLibrary;
  readonly history: CommandHistory;
  readonly gizmo: TransformGizmo;
  readonly device: GPUDevice | null;

  private sceneValue: Scene;
  private cameraValue: Camera;
  private terrainValue: TerrainHeightSource | null;
  private readonly textureSize: number | undefined;
  private readonly onChange?: (reason: ComponentEditorChangeReason) => void;
  private readonly proxy: Object3D;
  private readonly helpers = new Set<Object3D>();
  private readonly raycaster = new Raycaster();
  private readonly gizmoProxyName = '__component_gizmo_proxy';

  private instanceList: ComponentInstance[] = [];
  private selected: string[] = [];
  private active: string | null = null;
  private mode: TransformGizmoMode = 'translate';
  private txBefore: EditorState | null = null;
  private dragBeforeState: EditorState | null = null;
  private dragProxyBefore: TransformSnapshot | null = null;
  private dragMode: TransformGizmoMode = 'translate';
  private dragLabel: string | undefined;
  private duplicates = 0;
  private scatters = 0;
  private disposed = false;

  constructor(options: ComponentEditorOptions) {
    this.sceneValue = options.scene;
    this.cameraValue = options.camera;
    this.library = options.library;
    this.device = options.device ?? null;
    this.terrainValue = options.terrain ?? null;
    this.textureSize = options.textureSize;
    this.onChange = options.onChange;
    this.history = new CommandHistory({ limit: options.historyLimit });
    this.proxy = new Object3D();
    this.proxy.name = this.gizmoProxyName;
    this.proxy.visible = false;
    this.gizmo = new TransformGizmo({
      device: this.device,
      screenScale: options.gizmoScreenScale,
      onChange: () => this.applyGizmoDrag(),
      onDragStart: () => {
        this.dragBeforeState = this.captureState();
        this.dragProxyBefore = snapshotTarget(this.proxy);
        this.dragMode = this.mode;
        this.dragLabel = undefined;
      },
      onDragEnd: (_target, _before, _after, changed) => this.finishGizmoDrag(changed),
    });
    this.sceneValue.add(this.gizmo);
    this.sceneValue.add(this.proxy);
    if (options.instances) this.instanceList = this.normalizeInstances(options.instances);
    this.syncGizmo();
  }

  get scene(): Scene {
    return this.sceneValue;
  }

  get camera(): Camera {
    return this.cameraValue;
  }

  get terrain(): TerrainHeightSource | null {
    return this.terrainValue;
  }

  get instances(): readonly ComponentInstance[] {
    return this.instanceList;
  }

  get selectedIds(): readonly string[] {
    return this.selected.slice();
  }

  get activeId(): string | null {
    return this.active;
  }

  get selectedCount(): number {
    return this.selected.length;
  }

  get transformMode(): TransformGizmoMode {
    return this.mode;
  }

  get transactionActive(): boolean {
    return this.txBefore !== null;
  }

  get helperObjects(): ReadonlySet<Object3D> {
    return this.helpers;
  }

  /** True when `object` is the gizmo, the transform proxy or a registered helper. */
  isHelper(object: Object3D): boolean {
    for (let current: Object3D | null = object; current; current = current.parent) {
      if (this.helpers.has(current) || current === this.gizmo || current === this.proxy) return true;
    }
    return false;
  }

  /** Adds an editor helper child of the current scene (ignored by serialization/picking). */
  addHelper<T extends Object3D>(object: T): T {
    const target: Object3D = object;
    if (target !== this.gizmo && target !== this.proxy) {
      this.helpers.add(target);
      if (target.parent !== this.sceneValue) this.sceneValue.add(target);
    }
    return object;
  }

  removeHelper(object: Object3D): void {
    this.helpers.delete(object);
    if (object.parent) object.parent.remove(object);
  }

  setTerrain(terrain: TerrainHeightSource | null): void {
    this.terrainValue = terrain;
  }

  setTransformMode(mode: TransformGizmoMode): void {
    this.mode = mode;
    this.gizmo.setMode(mode);
    this.syncGizmo();
    this.notify('mode');
  }

  // ---------------------------------------------------------------- selection

  select(ids: readonly string[] | string | null, activeId?: string | null): void {
    const requested = ids === null ? [] : typeof ids === 'string' ? [ids] : ids;
    this.setSelection(requested, activeId, 'selection');
  }

  selectOne(id: string | null): void {
    this.select(id === null ? [] : [id], id);
  }

  toggleSelection(id: string): void {
    if (!this.instanceList.some((instance) => instance.id === id)) return;
    const index = this.selected.indexOf(id);
    if (index >= 0) {
      const next = this.selected.slice();
      next.splice(index, 1);
      this.setSelection(next, this.active === id ? (next[next.length - 1] ?? null) : this.active, 'selection');
    } else {
      const next = this.selected.concat(id);
      this.setSelection(next, id, 'selection');
    }
  }

  /** Replaces the selection with the inclusive range between two instance ids. */
  selectRange(fromId: string, toId: string): void {
    const from = this.instanceList.findIndex((instance) => instance.id === fromId);
    const to = this.instanceList.findIndex((instance) => instance.id === toId);
    if (from < 0 || to < 0) return;
    const start = Math.min(from, to);
    const end = Math.max(from, to);
    const ids = this.instanceList.slice(start, end + 1).map((instance) => instance.id);
    this.setSelection(ids, toId, 'selection');
  }

  selectAll(): void {
    this.setSelection(this.instanceList.map((instance) => instance.id), this.active, 'selection');
  }

  clearSelection(): void {
    this.setSelection([], null, 'selection');
  }

  selectedInstances(): ComponentInstance[] {
    if (this.selected.length === 0) return [];
    const set = new Set(this.selected);
    return this.instanceList.filter((instance) => set.has(instance.id));
  }

  selectedInstance(): ComponentInstance | null {
    if (this.active) {
      const found = this.instanceList.find((instance) => instance.id === this.active);
      if (found) return found;
    }
    const first = this.selectedInstances();
    return first[0] ?? null;
  }

  // ---------------------------------------------------------------- transactions

  beginTransaction(): void {
    if (this.txBefore) return;
    this.txBefore = this.captureState();
  }

  previewInstances(next: readonly ComponentInstance[], reason: ComponentEditorChangeReason = 'preview'): void {
    if (this.txBefore === null) this.beginTransaction();
    this.instanceList = this.normalizeInstances(next);
    this.sanitizeSelection();
    this.syncGizmo();
    this.notify(reason);
  }

  /** Appends instances without recording history; commits with the active transaction. */
  addInstancesLive(instances: readonly ComponentInstance[]): ComponentInstance[] {
    if (instances.length === 0) return [];
    if (this.txBefore === null) this.beginTransaction();
    const added = this.uniqueInstances(instances);
    this.instanceList = this.instanceList.concat(added);
    this.notify('preview');
    return added;
  }

  commitTransaction(label = 'Edit'): boolean {
    const before = this.txBefore;
    if (!before) return false;
    this.txBefore = null;
    const after = this.captureState();
    if (this.statesEqual(before, after)) return false;
    this.pushSnapshotCommand(label, before, after);
    this.notify('commit');
    return true;
  }

  rollbackTransaction(): boolean {
    const before = this.txBefore;
    if (!before) return false;
    this.txBefore = null;
    this.restoreState(before);
    this.notify('preview');
    return true;
  }

  undo(): boolean {
    if (this.txBefore) this.commitTransaction();
    const done = this.history.undo();
    if (done) this.notify('undo');
    return done;
  }

  redo(): boolean {
    if (this.txBefore) this.commitTransaction();
    const done = this.history.redo();
    if (done) this.notify('redo');
    return done;
  }

  // ---------------------------------------------------------------- instances

  /** Replaces all component instances as one undoable edit. */
  setInstances(next: readonly ComponentInstance[], label = 'Replace instances'): boolean {
    return this.mutateInstances(label, false, () => {
      this.instanceList = this.normalizeInstances(next);
      this.sanitizeSelection();
      return true;
    });
  }

  /** Adds instances above the current list as one undoable edit. */
  addInstances(
    instances: readonly ComponentInstance[],
    options: { select?: boolean; label?: string; live?: boolean } = {},
  ): ComponentInstance[] {
    if (instances.length === 0) return [];
    const added = this.uniqueInstances(instances);
    const label = options.label ?? `Add ${added.length} instance${added.length === 1 ? '' : 's'}`;
    const select = options.select ?? true;
    this.mutateInstances(label, options.live === true, () => {
      this.instanceList = this.instanceList.concat(added);
      if (select) {
        this.selected = added.map((instance) => instance.id);
        this.active = added[added.length - 1]?.id ?? null;
      }
      return true;
    }, true);
    return added;
  }

  /** Places a new template instance, snapped to the terrain unless `snap: false`. */
  placeInstance(
    templateId: string,
    position: readonly [number, number, number],
    options: PlaceInstanceOptions = {},
  ): ComponentInstance {
    if (!isFiniteTuple(position, 3)) {
      throw new Error('[wgsl-engine] placeInstance position must be [x, y, z] finite numbers.');
    }
    const template = this.requireTemplate(templateId);
    const snap = options.snap ?? true;
    const snapped =
      snap && this.terrainValue
        ? snapPositionToTerrain(position as [number, number, number], this.terrainValue)
        : ([position[0], position[1], position[2]] as [number, number, number]);
    const instance = this.library.createInstance<ComponentParams>(templateId, {
      id: options.id,
      name: options.name,
      position: snapped,
      rotationY: options.rotationY,
      scale: options.scale,
      tint: options.tint,
      params: options.params as Partial<ComponentParams> | undefined,
    });
    const resolved = this.library.resolveParams(templateId, instance.params);
    const sparse = this.sparseParams(template, resolved);
    if (sparse === undefined) delete instance.params;
    else instance.params = sparse;
    const [added] = this.uniqueInstances([instance]);
    const label = options.label ?? `Add ${template.name}`;
    this.mutateInstances(label, false, () => {
      this.instanceList = this.instanceList.concat(added);
      if (options.select !== false) {
        this.selected = [added.id];
        this.active = added.id;
      }
      return true;
    });
    return added;
  }

  deleteInstances(ids: readonly string[], label?: string): number {
    const remove = new Set(ids);
    if (remove.size === 0) return 0;
    const count = this.instanceList.filter((instance) => remove.has(instance.id)).length;
    if (count === 0) return 0;
    this.mutateInstances(label ?? `Delete ${count} instance${count === 1 ? '' : 's'}`, false, () => {
      this.instanceList = this.instanceList.filter((instance) => !remove.has(instance.id));
      this.selected = this.selected.filter((id) => !remove.has(id));
      this.sanitizeSelection();
      return true;
    });
    return count;
  }

  deleteSelected(label?: string): number {
    return this.deleteInstances(this.selected, label);
  }

  duplicateSelected(options: { offset?: readonly [number, number]; label?: string } = {}): ComponentInstance[] {
    const selected = this.selectedInstances();
    if (selected.length === 0) return [];
    this.duplicates++;
    const offset = options.offset ?? [1, 1];
    const prefix = selected.length === 1 ? selected[0].id : `copy-${this.duplicates}`;
    const copies = selected.map((instance) => {
      const copy = cloneInstance(instance);
      copy.id = prefix;
      copy.position = [instance.position[0] + offset[0], instance.position[1], instance.position[2] + offset[1]];
      const template = this.library.get(instance.templateId);
      const baseName = instance.name ?? template?.name ?? instance.templateId;
      copy.name = `${baseName} copy`;
      return copy;
    });
    const added = this.uniqueInstances(copies);
    const label = options.label ?? `Duplicate ${added.length} instance${added.length === 1 ? '' : 's'}`;
    this.mutateInstances(label, false, () => {
      this.instanceList = this.instanceList.concat(added);
      this.selected = added.map((instance) => instance.id);
      this.active = added[added.length - 1]?.id ?? null;
      return true;
    });
    return added;
  }

  setSelectedName(name: string | undefined | null, options: EditOptions = {}): boolean {
    const target = this.selectedInstance();
    if (!target) return false;
    const cleaned = typeof name === 'string' && name.trim() !== '' ? name.trim() : undefined;
    if ((target.name ?? undefined) === cleaned) return false;
    return this.mutateInstances(options.label ?? 'Rename', options.live === true, () => {
      this.instanceList = this.instanceList.map((instance) => {
        if (instance.id !== target.id) return instance;
        const next = cloneInstance(instance);
        if (cleaned === undefined) delete next.name;
        else next.name = cleaned;
        return next;
      });
      return true;
    }, true);
  }

  // ---------------------------------------------------------------- transform

  setSelectedTransform(patch: TransformPatch, options: EditOptions = {}): boolean {
    const selected = this.selectedInstances();
    if (selected.length === 0) return false;
    if (patch.position !== undefined && !isFiniteTuple(patch.position, 3)) {
      throw new Error('[wgsl-engine] Transform position must be [x, y, z] finite numbers.');
    }
    if (patch.rotationY !== undefined && !Number.isFinite(patch.rotationY)) {
      throw new Error('[wgsl-engine] Transform rotationY must be a finite number.');
    }
    if (patch.scale !== undefined && (!Number.isFinite(patch.scale) || patch.scale <= 0)) {
      throw new Error('[wgsl-engine] Transform scale must be a positive finite number.');
    }
    const activeInstance = this.selectedInstance() ?? selected[0];
    const oldPos = activeInstance.position;
    const oldYaw = activeInstance.rotationY;
    const oldScale = activeInstance.scale;
    const newPos = patch.position ?? oldPos;
    const dPos: [number, number, number] = [newPos[0] - oldPos[0], newPos[1] - oldPos[1], newPos[2] - oldPos[2]];
    const dYaw = patch.rotationY !== undefined ? patch.rotationY - oldYaw : 0;
    const scaleFactor = patch.scale !== undefined ? patch.scale / oldScale : 1;
    const eps = 1e-9;
    if (
      Math.abs(dPos[0]) <= eps && Math.abs(dPos[1]) <= eps && Math.abs(dPos[2]) <= eps &&
      Math.abs(dYaw) <= eps && Math.abs(scaleFactor - 1) <= eps
    ) {
      return false;
    }
    const set = new Set(selected.map((instance) => instance.id));
    let label = options.label;
    if (!label) {
      if (patch.position !== undefined && patch.rotationY === undefined && patch.scale === undefined) label = 'Move';
      else if (patch.rotationY !== undefined && patch.position === undefined && patch.scale === undefined) label = 'Rotate';
      else if (patch.scale !== undefined && patch.position === undefined && patch.rotationY === undefined) label = 'Scale';
      else label = 'Transform';
    }
    label += ` ${selected.length} instance${selected.length === 1 ? '' : 's'}`;
    const changed = this.mutateInstances(label, options.live === true, () => {
      this.instanceList = this.instanceList.map((instance) => {
        if (!set.has(instance.id)) return instance;
        const next = cloneInstance(instance);
        next.position = [
          instance.position[0] + dPos[0],
          instance.position[1] + dPos[1],
          instance.position[2] + dPos[2],
        ];
        next.rotationY = instance.rotationY + dYaw;
        next.scale = Math.max(0.01, instance.scale * scaleFactor);
        return next;
      });
      return true;
    }, true);
    return changed;
  }

  snapSelectedToTerrain(options: EditOptions = {}): boolean {
    const selected = this.selectedInstances();
    if (selected.length === 0 || !this.terrainValue) return false;
    const terrain = this.terrainValue;
    const set = new Set(selected.map((instance) => instance.id));
    let changed = false;
    const next = this.instanceList.map((instance) => {
      if (!set.has(instance.id)) return instance;
      const y = sampleTerrainHeight(terrain, instance.position[0], instance.position[2]);
      if (Math.abs(y - instance.position[1]) <= 1e-9) return instance;
      changed = true;
      const copy = cloneInstance(instance);
      copy.position = [instance.position[0], y, instance.position[2]];
      return copy;
    });
    if (!changed) return false;
    const label = options.label ?? `Snap ${selected.length} to terrain`;
    return this.mutateInstances(label, options.live === true, () => {
      this.instanceList = next;
      return true;
    }, true);
  }

  /** Updates tint for every selected instance; `null` clears the per-instance tint. */
  setSelectedTint(tint: ComponentTintInput, options: EditOptions = {}): boolean {
    const selected = this.selectedInstances();
    if (selected.length === 0) return false;
    const normalized = normalizeTintInput(tint);
    const set = new Set(selected.map((instance) => instance.id));
    let changed = false;
    const next = this.instanceList.map((instance) => {
      if (!set.has(instance.id)) return instance;
      if (normalized === undefined) {
        if (instance.tint === undefined) return instance;
        changed = true;
        const copy = cloneInstance(instance);
        delete copy.tint;
        return copy;
      }
      if (instance.tint && positionsEqual(instance.tint, normalized)) return instance;
      changed = true;
      const copy = cloneInstance(instance);
      copy.tint = [normalized[0], normalized[1], normalized[2]];
      return copy;
    });
    if (!changed) return false;
    return this.mutateInstances(options.label ?? (normalized ? 'Change tint' : 'Clear tint'), options.live === true, () => {
      this.instanceList = next;
      return true;
    }, true);
  }

  // ---------------------------------------------------------------- params

  /** Resolved parameter values of the active/selected instance, or null. */
  getSelectedParams(): ComponentParams | null {
    const instance = this.selectedInstance();
    if (!instance) return null;
    const template = this.library.get(instance.templateId);
    if (!template) return null;
    const resolved = this.library.resolveParams(instance.templateId, instance.params);
    return { ...resolved };
  }

  /**
   * Merges parameter overrides into every selected instance. Only values that
   * differ from template defaults are stored. With `live: true` the caller is
   * expected to `commitTransaction()` once a slider drag ends.
   */
  setSelectedParams(
    overrides: Record<string, unknown>,
    options: EditParamsOptions = {},
  ): boolean {
    const selected = this.selectedInstances();
    if (selected.length === 0) return false;
    const set = new Set(selected.map((instance) => instance.id));
    let changed = false;
    const next = this.instanceList.map((instance) => {
      if (!set.has(instance.id)) return instance;
      const template = this.library.get(instance.templateId);
      if (!template) return instance;
      const oldParams = instance.params ?? {};
      const base = options.replace ? {} : this.library.resolveParams(instance.templateId, oldParams);
      const sanitized = sanitizeParamOverrides(template.params, {
        ...base,
        ...overrides,
      }) as Partial<ComponentParams> | undefined;
      const resolved = this.library.resolveParams(instance.templateId, sanitized);
      const sparse = this.sparseParams(template, resolved);
      if (JSON.stringify(sparse ?? {}) === JSON.stringify(instance.params ?? {})) return instance;
      changed = true;
      const copy = cloneInstance(instance);
      if (sparse === undefined) delete copy.params;
      else copy.params = sparse;
      return copy;
    });
    if (!changed) return false;
    const label = options.label ?? 'Edit params';
    return this.mutateInstances(label, options.live === true, () => {
      this.instanceList = next;
      return true;
    }, true);
  }

  /** Variant cache key for an instance (`templateId@version#hash@textureSize`). */
  variantKeyFor(instance: Pick<ComponentInstance, 'templateId' | 'params'>): string {
    return this.library.variantKey(instance.templateId, instance.params, this.buildOptions());
  }

  /** Builds (or fetches) the variant result of an instance. */
  buildInstance(instance: Pick<ComponentInstance, 'templateId' | 'params'>) {
    return this.library.build(instance.templateId, instance.params, this.buildOptions());
  }

  // ---------------------------------------------------------------- scatter / erase

  /**
   * Deterministic scatter around `center` (world X/Z). One call is one undo
   * command unless `live` previews inside the active transaction.
   */
  scatterAt(
    options: ComponentScatterOptions,
    edit: ComponentScatterEditOptions = {},
  ): ComponentInstance[] {
    const template = this.requireTemplate(options.templateId);
    if (!isFiniteTuple(options.center, 2)) {
      throw new Error('[wgsl-engine] scatter center must be [x, z] finite numbers.');
    }
    const snap = options.snapToTerrain ?? true;
    const terrain = options.terrain ?? (snap ? this.terrainValue ?? undefined : undefined);
    const scatterOptions: ScatterComponentInstancesOptions<ComponentParams> = {
      templateId: options.templateId,
      count: options.count,
      radius: options.radius,
      center: options.center,
      idPrefix: options.idPrefix ?? `${options.templateId}-scatter-${this.scatters + 1}`,
      namePrefix: options.namePrefix ?? template.name,
    };
    if (options.innerRadius !== undefined) scatterOptions.innerRadius = options.innerRadius;
    if (options.seed !== undefined) scatterOptions.seed = options.seed;
    if (options.minSpacing !== undefined) scatterOptions.minSpacing = options.minSpacing;
    if (options.scale !== undefined) scatterOptions.scale = options.scale;
    if (options.yaw !== undefined) scatterOptions.yaw = options.yaw;
    if (options.tint !== undefined) scatterOptions.tint = options.tint;
    if (options.tintJitter !== undefined) scatterOptions.tintJitter = options.tintJitter;
    if (terrain !== undefined) scatterOptions.terrain = terrain;
    if (options.yOffset !== undefined) scatterOptions.yOffset = options.yOffset;
    if (options.variantCount !== undefined) scatterOptions.variantCount = options.variantCount;
    if (options.maxAttempts !== undefined) scatterOptions.maxAttempts = options.maxAttempts;
    if (options.params !== undefined) scatterOptions.params = options.params as Partial<ComponentParams>;
    if (options.paramsVariants !== undefined) {
      scatterOptions.paramsVariants = options.paramsVariants.map(
        (variant) => variant as Partial<ComponentParams> | undefined,
      );
    }
    if (options.tags !== undefined) scatterOptions.tags = options.tags;
    const created = scatterComponentInstances<ComponentParams>(this.library, scatterOptions);
    if (created.length === 0) return [];
    if (edit.live) {
      if (this.txBefore === null) this.beginTransaction();
      const added = this.uniqueInstances(created);
      this.scatters++;
      this.instanceList = this.instanceList.concat(added);
      this.notify('preview');
      return added;
    }
    this.scatters++;
    const added = this.uniqueInstances(created);
    const label = `Scatter ${added.length} ${template.name}`;
    this.mutateInstances(label, false, () => {
      this.instanceList = this.instanceList.concat(added);
      this.selected = [added[added.length - 1].id];
      this.active = added[added.length - 1].id;
      return true;
    });
    return added;
  }

  /** Removes instances whose X/Z lies inside `radius` around `center`. */
  eraseAt(
    center: readonly [number, number],
    radius: number,
    options: ScatterEraseOptions = {},
  ): ComponentInstance[] {
    if (!isFiniteTuple(center, 2)) {
      throw new Error('[wgsl-engine] erase center must be [x, z] finite numbers.');
    }
    if (!Number.isFinite(radius) || radius <= 0) {
      throw new Error('[wgsl-engine] erase radius must be positive, got ' + String(radius) + '.');
    }
    const radiusSq = radius * radius;
    const include = options.includeTags && options.includeTags.length > 0 ? new Set(options.includeTags) : null;
    const removed: ComponentInstance[] = [];
    const removeIds = new Set<string>();
    for (const instance of this.instanceList) {
      const dx = instance.position[0] - center[0];
      const dz = instance.position[2] - center[1];
      if (dx * dx + dz * dz > radiusSq) continue;
      if (include && !(instance.tags ?? []).some((tag) => include.has(tag))) continue;
      removed.push(instance);
      removeIds.add(instance.id);
    }
    if (removed.length === 0) return [];
    const label = options.label ?? `Erase ${removed.length} instance${removed.length === 1 ? '' : 's'}`;
    this.mutateInstances(label, options.live === true, () => {
      if (this.txBefore === null && options.live) this.beginTransaction();
      this.instanceList = this.instanceList.filter((instance) => !removeIds.has(instance.id));
      this.selected = this.selected.filter((id) => !removeIds.has(id));
      this.sanitizeSelection();
      return true;
    });
    return removed;
  }

  // ---------------------------------------------------------------- gizmo / picking

  hoverGizmo(ndcX: number, ndcY: number) {
    const ray = this.raycaster.setFromCamera(this.cameraValue, ndcX, ndcY);
    const handle = this.gizmo.hitTest(ray, this.cameraValue);
    if (handle && !this.isSupportedGizmoHandle(handle)) return null;
    return handle;
  }

  clearGizmoHover(): void {
    this.gizmo.clearHover();
  }

  beginGizmoDrag(ndcX: number, ndcY: number): boolean {
    const ray = this.raycaster.setFromCamera(this.cameraValue, ndcX, ndcY);
    const handle = this.gizmo.hitTest(ray, this.cameraValue);
    if (handle && !this.isSupportedGizmoHandle(handle)) return false;
    return this.gizmo.beginDrag(ray, this.cameraValue, ndcX, ndcY);
  }

  updateGizmoDrag(ndcX: number, ndcY: number): void {
    if (!this.gizmo.dragging) return;
    const ray = this.raycaster.setFromCamera(this.cameraValue, ndcX, ndcY);
    this.gizmo.dragUpdate(ray, this.cameraValue, ndcX, ndcY);
  }

  endGizmoDrag(): boolean {
    return this.gizmo.endDrag(this.cameraValue);
  }

  update(): void {
    this.gizmo.update(this.cameraValue);
  }

  /** Picks the nearest component instance whose approximate vertical cylinder contains the ray. */
  pickInstance(camera: Camera, ndcX: number, ndcY: number): ComponentInstance | null {
    const ray = this.raycaster.setFromCamera(camera, ndcX, ndcY);
    return this.pickInstanceRay(
      ray.origin.x, ray.origin.y, ray.origin.z,
      ray.direction.x, ray.direction.y, ray.direction.z,
    );
  }

  // ---------------------------------------------------------------- serialization

  /** Serializes the current scene as a v2 scene document (gizmo/helpers/proxy excluded). */
  serialize(options: { camera?: Camera } = {}): SceneDocument {
    return serializeScene(this.sceneValue, {
      camera: options.camera ?? this.cameraValue,
      components: this.instanceList,
      ignore: [this.gizmo, this.proxy, ...this.helpers],
    });
  }

  /** Swaps in a runtime-built scene and instance list (after loading a document or preset). */
  adoptScene(
    scene: Scene,
    terrain: TerrainHeightSource | null,
    instances: readonly ComponentInstance[],
  ): void {
    const previous = this.sceneValue;
    if (previous !== scene) {
      if (this.gizmo.parent) this.gizmo.parent.remove(this.gizmo);
      if (this.proxy.parent) this.proxy.parent.remove(this.proxy);
      for (const helper of this.helpers) {
        if (helper.parent) helper.parent.remove(helper);
      }
      scene.add(this.gizmo);
      scene.add(this.proxy);
      for (const helper of this.helpers) scene.add(helper);
    }
    this.sceneValue = scene;
    this.terrainValue = terrain;
    this.history.clear();
    this.txBefore = null;
    this.dragBeforeState = null;
    this.dragProxyBefore = null;
    this.instanceList = this.normalizeInstances(instances);
    this.selected = [];
    this.active = null;
    this.syncGizmo();
    this.notify('adopt');
  }

  /** Releases the gizmo geometry and history. Scene objects are owned by the caller. */
  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.history.clear();
    this.gizmo.destroy();
    if (this.proxy.parent) this.proxy.parent.remove(this.proxy);
    for (const helper of this.helpers) {
      if (helper.parent) helper.parent.remove(helper);
    }
    this.helpers.clear();
  }

  // ---------------------------------------------------------------- internals

  private buildOptions(): { textureSize?: number } {
    return this.textureSize !== undefined ? { textureSize: this.textureSize } : {};
  }

  private requireTemplate(templateId: string): ComponentTemplate<object> {
    const template = this.library.get(templateId);
    if (!template) {
      throw new Error(`[wgsl-engine] Unknown component template '${templateId}'.`);
    }
    return template;
  }

  private normalizeInstances(instances: readonly ComponentInstance[]): ComponentInstance[] {
    return instances.map(cloneInstance);
  }

  private uniqueInstances(instances: readonly ComponentInstance[]): ComponentInstance[] {
    const used = new Set(this.instanceList.map((instance) => instance.id));
    const out: ComponentInstance[] = [];
    for (const source of instances) {
      const copy = cloneInstance(source);
      const baseId = copy.id;
      let id = baseId;
      if (used.has(baseId)) {
        let suffix = 2;
        while (used.has(`${baseId}-${suffix}`)) suffix++;
        id = `${baseId}-${suffix}`;
      }
      copy.id = id;
      used.add(id);
      out.push(copy);
    }
    return out;
  }

  private sparseParams(
    template: ComponentTemplate<object>,
    resolved: ComponentParams,
  ): Partial<ComponentParams> | undefined {
    const defaults = template.defaults as Record<string, unknown>;
    const out: Record<string, ParamValue> = {};
    let count = 0;
    for (const spec of template.params) {
      const value = normalizeParamValue(spec, resolved[spec.key]);
      const fallback = normalizeParamValue(spec, defaults[spec.key]);
      if (value !== fallback) {
        out[spec.key] = value;
        count++;
      }
    }
    return count > 0 ? (out as Partial<ComponentParams>) : undefined;
  }

  private setSelection(
    ids: readonly string[],
    activeId: string | null | undefined,
    reason: ComponentEditorChangeReason,
  ): void {
    const known = new Set(this.instanceList.map((instance) => instance.id));
    const next: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (!known.has(id) || seen.has(id)) continue;
      seen.add(id);
      next.push(id);
    }
    this.selected = next;
    if (activeId && seen.has(activeId)) this.active = activeId;
    else this.active = next.length > 0 ? next[next.length - 1] : null;
    this.sanitizeSelection();
    this.syncGizmo();
    this.notify(reason);
  }

  private sanitizeSelection(): void {
    const known = new Set(this.instanceList.map((instance) => instance.id));
    this.selected = this.selected.filter((id, index) => known.has(id) && this.selected.indexOf(id) === index);
    if (this.active && !known.has(this.active)) this.active = null;
    if (this.active && !this.selected.includes(this.active)) this.active = this.selected[this.selected.length - 1] ?? null;
    if (!this.active) this.active = this.selected[this.selected.length - 1] ?? null;
  }

  private captureState(): EditorState {
    return {
      instances: cloneInstances(this.instanceList),
      selection: this.selected.slice(),
      activeId: this.active,
    };
  }

  private restoreState(state: EditorState): void {
    this.instanceList = cloneInstances(state.instances);
    this.selected = state.selection.slice();
    this.active = state.activeId;
    this.sanitizeSelection();
    this.syncGizmo();
  }

  private statesEqual(a: EditorState, b: EditorState): boolean {
    return (
      JSON.stringify(a.instances) === JSON.stringify(b.instances) &&
      a.selection.join('\u0000') === b.selection.join('\u0000') &&
      a.activeId === b.activeId
    );
  }

  private pushSnapshotCommand(label: string, before: EditorState, after: EditorState): void {
    const record: EditorCommand = {
      label,
      undo: () => {
        this.restoreState(before);
      },
      redo: () => {
        this.restoreState(after);
      },
    };
    this.history.push(record);
  }

  private mutateInstances(
    label: string,
    live: boolean,
    mutate: () => boolean,
    syncAfter = false,
  ): boolean {
    const ownsTransaction = this.txBefore === null;
    if (ownsTransaction) this.beginTransaction();
    const changed = mutate();
    if (!changed) {
      if (ownsTransaction) this.txBefore = null;
      return false;
    }
    if (live || !ownsTransaction) {
      if (syncAfter) this.syncGizmo();
      this.notify('preview');
      return true;
    }
    if (syncAfter) this.syncGizmo();
    return this.commitTransaction(label);
  }

  private syncGizmo(): void {
    const selected = this.selectedInstances();
    if (selected.length === 0) {
      this.proxy.position.set(0, 0, 0);
      this.proxy.rotation.set(0, 0, 0);
      this.proxy.scale.set(1, 1, 1);
      this.gizmo.attach(null);
      return;
    }
    if (selected.length === 1) {
      const instance = selected[0];
      this.proxy.position.set(instance.position[0], instance.position[1], instance.position[2]);
      this.proxy.rotation.set(0, instance.rotationY, 0);
      this.proxy.scale.set(instance.scale, instance.scale, instance.scale);
    } else {
      let x = 0;
      let y = 0;
      let z = 0;
      for (const instance of selected) {
        x += instance.position[0];
        y += instance.position[1];
        z += instance.position[2];
      }
      const inv = 1 / selected.length;
      this.proxy.position.set(x * inv, y * inv, z * inv);
      this.proxy.rotation.set(0, 0, 0);
      this.proxy.scale.set(1, 1, 1);
    }
    this.gizmo.attach(this.proxy);
  }

  private isSupportedGizmoHandle(handle: { kind: string; axis?: string }): boolean {
    // Component instances only support yaw (rotation around +Y).
    if (this.mode === 'rotate' && handle.kind === 'axis' && handle.axis !== 'y') return false;
    return true;
  }

  private applyGizmoDrag(): void {
    const beforeState = this.dragBeforeState;
    const beforeProxy = this.dragProxyBefore;
    if (!beforeState || !beforeProxy) return;
    const proxy = this.proxy;
    const dx = proxy.position.x - beforeProxy.position[0];
    const dy = proxy.position.y - beforeProxy.position[1];
    const dz = proxy.position.z - beforeProxy.position[2];
    const dYaw = proxy.rotation.y - beforeProxy.rotation[1];

    const currentScale = [proxy.scale.x, proxy.scale.y, proxy.scale.z];
    const candidates = [0, 1, 2].map((i) => {
      const base = beforeProxy.scale[i];
      return base > 1e-9 ? currentScale[i] / base : 1;
    });
    let factor = 1;
    let bestDelta = -1;
    for (const candidate of candidates) {
      if (!Number.isFinite(candidate) || candidate <= 0) continue;
      const delta = Math.abs(candidate - 1);
      if (delta > bestDelta) {
        bestDelta = delta;
        factor = candidate;
      }
    }
    factor = Math.max(0.01, factor);

    const pivot = beforeProxy.position;
    const cos = Math.cos(dYaw);
    const sin = Math.sin(dYaw);
    const selected = new Set(beforeState.selection);
    const next = beforeState.instances.map((instance) => {
      if (!selected.has(instance.id)) return instance;
      const copy = cloneInstance(instance);
      const relX = (instance.position[0] - pivot[0]) * factor;
      const relZ = (instance.position[2] - pivot[2]) * factor;
      const rotatedX = relX * cos - relZ * sin;
      const rotatedZ = relX * sin + relZ * cos;
      copy.position = [pivot[0] + rotatedX + dx, instance.position[1] + dy, pivot[2] + rotatedZ + dz];
      copy.rotationY = instance.rotationY + dYaw;
      copy.scale = Math.max(0.01, instance.scale * factor);
      return copy;
    });
    this.instanceList = next;
    this.notify('preview');
  }

  private finishGizmoDrag(changed: boolean): void {
    const beforeState = this.dragBeforeState;
    const mode = this.dragMode;
    const customLabel = this.dragLabel;
    this.dragBeforeState = null;
    this.dragProxyBefore = null;
    this.dragLabel = undefined;
    if (!changed || !beforeState) {
      this.syncGizmo();
      return;
    }
    const afterState = this.captureState();
    const count = beforeState.selection.length;
    const verb = mode === 'translate' ? 'Move' : mode === 'rotate' ? 'Rotate' : 'Scale';
    const label = customLabel ?? `${verb} ${count} instance${count === 1 ? '' : 's'}`;
    this.pushSnapshotCommand(label, beforeState, afterState);
    this.syncGizmo();
    this.notify('commit');
  }

  private pickInstanceRay(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
  ): ComponentInstance | null {
    let best: ComponentInstance | null = null;
    let bestT = Infinity;
    const a = dx * dx + dz * dz;
    for (const instance of this.instanceList) {
      let result;
      try {
        result = this.library.build(instance.templateId, instance.params, this.buildOptions());
      } catch {
        continue;
      }
      const bounds = result.bounds;
      const radius = Math.max(
        0.4 * instance.scale,
        Math.max(bounds.max[0] - bounds.min[0], bounds.max[2] - bounds.min[2]) * 0.5 * instance.scale,
      );
      const yBottom = instance.position[1] + bounds.min[1] * instance.scale;
      const yTop = Math.max(
        instance.position[1] + bounds.max[1] * instance.scale,
        instance.position[1] + result.height * instance.scale,
      );
      if (a <= 1e-12) continue; // Ray parallel to the cylinder axis.
      const cx = instance.position[0];
      const cz = instance.position[2];
      const fx = ox - cx;
      const fz = oz - cz;
      const b = 2 * (fx * dx + fz * dz);
      const c = fx * fx + fz * fz - radius * radius;
      const disc = b * b - 4 * a * c;
      if (disc < 0) continue;
      const sqrtDisc = Math.sqrt(disc);
      const roots = [(-b - sqrtDisc) / (2 * a), (-b + sqrtDisc) / (2 * a)];
      for (const t of roots) {
        if (t < 0 || t >= bestT) continue;
        const y = oy + dy * t;
        if (y < yBottom || y > yTop) continue;
        bestT = t;
        best = instance;
        break;
      }
    }
    return best;
  }

  private notify(reason: ComponentEditorChangeReason): void {
    this.onChange?.(reason);
  }
}
