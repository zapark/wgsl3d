import { Geometry } from '../buffer/Geometry';
import type { Camera } from '../camera/Camera';
import {
  buildClusterCut,
  selectClusterCut,
  type ClusterCut,
  type ClusterMat4Like,
  type ClusterVec3Like,
} from '../cluster/clusterCut';
import type { ClusterDag, ClusterNode } from '../cluster/clusterDag';
import type { Material } from '../material/Material';
import type { Frustum } from '../math/Frustum';
import { Mat4 } from '../math/Mat4';
import { Mesh } from './Mesh';
import type { Object3D } from './Object3D';

export interface ClusterMeshOptions {
  /** Projected-error threshold in pixels used by `updateForCamera` / `updateCut`. Defaults to 2. */
  errorThreshold?: number;
  /**
   * Enables the GPU-driven cut on the WebGPU renderer: a compute pass selects
   * clusters from the DAG each frame using `errorThreshold` (plus the camera
   * frustum when frustum culling is on) and the main/shadow passes issue one
   * `drawIndexedIndirect` per cluster record. WebGL 2 ignores this flag and
   * keeps using the CPU cut. Defaults to false.
   */
  gpuDriven?: boolean;
}

export interface ClusterMeshCutOptions {
  /** Overrides `errorThreshold` for this update. */
  errorThreshold?: number;
  /** Optional world-space frustum used to reject clusters outside the view. */
  frustum?: Frustum | null;
  /** World matrix matching the DAG's local space for the frustum test. */
  worldMatrix?: ClusterMat4Like | null;
}

/**
 * A mesh rendered from a pre-built cluster DAG. The full DAG vertex/index data
 * lives in one `Geometry` (indices are absolute); the currently selected LOD cut
 * is stored on the mesh and renderers issue one indexed draw per selected
 * cluster using each cluster's `indexOffset` / `indexCount`.
 *
 * Call `updateForCamera()` before rendering to select clusters by projected
 * error (perspective cameras). Until then the root cluster(s) are selected.
 *
 * With `gpuDriven = true` the WebGPU renderer computes the same cut on the GPU
 * each frame instead; `currentCut` / `selectedClusters` keep reflecting the
 * last CPU cut, and the GPU selection is available through
 * `renderer.readClusterCullingStats(mesh)` (WebGL 2 always uses the CPU cut).
 */
export class ClusterMesh extends Mesh {
  readonly dag: ClusterDag;
  /** Projected-error threshold in pixels used by `updateForCamera` / `updateCut`. */
  errorThreshold: number;
  /** When true, the WebGPU renderer computes the cut on the GPU (WebGL 2 ignores it). */
  gpuDriven: boolean;

  private cut: ClusterCut;
  private selected: ClusterNode[];
  private readonly inverseWorld = new Mat4();

  constructor(
    device: GPUDevice | null,
    dag: ClusterDag,
    material: Material,
    options: ClusterMeshOptions = {},
  ) {
    if (!dag || !Array.isArray(dag.clusters) || dag.clusters.length === 0 || dag.roots.length === 0) {
      throw new Error('[wgsl-engine] ClusterMesh requires a cluster DAG with at least one root cluster.');
    }
    const errorThreshold = options.errorThreshold ?? 2;
    if (!Number.isFinite(errorThreshold) || errorThreshold < 0) {
      throw new RangeError(
        `[wgsl-engine] ClusterMesh errorThreshold must be a finite number >= 0, got ${errorThreshold}.`,
      );
    }
    super(
      new Geometry(device, { vertices: dag.vertices, indices: dag.indices, label: 'cluster-mesh' }),
      material,
    );
    this.dag = dag;
    this.errorThreshold = errorThreshold;
    this.gpuDriven = options.gpuDriven ?? false;
    this.cut = buildClusterCut(dag, dag.roots);
    this.selected = this.cut.clusterIds.map((id) => dag.clusters[id]);
  }

  /** Clusters selected for the current cut, in traversal order (draw one call each). */
  get selectedClusters(): readonly ClusterNode[] {
    return this.selected;
  }

  /** Statistics for the current cut. */
  get currentCut(): ClusterCut {
    return this.cut;
  }

  /** Selects an explicit list of cluster ids (e.g. forced LOD by a demo/tool). Returns true when changed. */
  setClusterIds(clusterIds: readonly number[]): boolean {
    const next = buildClusterCut(this.dag, clusterIds);
    if (sameIds(this.cut.clusterIds, next.clusterIds)) {
      this.cut = next;
      return false;
    }
    this.applyCut(next);
    return true;
  }

  /**
   * Recomputes the cut for an explicit local-space view position and projection
   * scale. Returns true when the selected cluster list changed.
   */
  updateCut(
    viewPosition: ClusterVec3Like,
    projectionScale: number,
    options: ClusterMeshCutOptions = {},
  ): boolean {
    const next = selectClusterCut(this.dag, {
      viewPosition,
      projectionScale,
      errorThreshold: options.errorThreshold ?? this.errorThreshold,
      frustum: options.frustum ?? null,
      worldMatrix: options.worldMatrix ?? null,
    });
    if (sameIds(this.cut.clusterIds, next.clusterIds)) {
      this.cut = next;
      return false;
    }
    this.applyCut(next);
    return true;
  }

  /**
   * Recomputes the LOD cut for a perspective camera. `viewportHeight` is the
   * render target height in pixels (e.g. the canvas backing-store height).
   * When `frustum` is provided (built from the camera's world-space
   * view-projection), clusters outside the view are rejected as well.
   * Returns true when the selected cluster list changed.
   */
  updateForCamera(camera: Camera, viewportHeight: number, frustum?: Frustum | null): boolean {
    if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
      throw new RangeError(
        `[wgsl-engine] ClusterMesh.updateForCamera viewportHeight must be a finite number > 0, got ${viewportHeight}.`,
      );
    }
    let root: Object3D = this;
    while (root.parent) root = root.parent;
    root.updateWorldMatrix(null);
    this.inverseWorld.copy(this.worldMatrix).invert();
    const e = this.inverseWorld.elements;
    const p = camera.position;
    const localX = e[0] * p.x + e[4] * p.y + e[8] * p.z + e[12];
    const localY = e[1] * p.x + e[5] * p.y + e[9] * p.z + e[13];
    const localZ = e[2] * p.x + e[6] * p.y + e[10] * p.z + e[14];
    const projection = camera.getProjectionMatrix().elements;
    const projectionScale = 0.5 * viewportHeight * projection[5];
    if (!Number.isFinite(projectionScale) || projectionScale <= 0) {
      throw new Error(
        '[wgsl-engine] ClusterMesh.updateForCamera requires a perspective camera with a positive vertical projection scale.',
      );
    }
    return this.updateCut([localX, localY, localZ], projectionScale, {
      frustum: frustum ?? null,
      worldMatrix: this.worldMatrix,
    });
  }

  private applyCut(cut: ClusterCut): void {
    this.cut = cut;
    this.selected = cut.clusterIds.map((id) => this.dag.clusters[id]);
  }
}

function sameIds(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
