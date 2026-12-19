import type { Material } from '../material/Material';
import type { Mat4 } from '../math/Mat4';
import { CLUSTER_DRAW_ARGS_BYTES } from '../cluster/clusterCulling';
import { ClusterMesh } from '../scene/ClusterMesh';
import { InstancedMesh } from '../scene/InstancedMesh';
import type { Mesh } from '../scene/Mesh';
import type { Skeleton } from '../scene/Skeleton';
import { SkinnedMesh } from '../scene/SkinnedMesh';
import { OBJECT_UNIFORM_LAYOUT } from '../shader/uniformLayout';

/** WebGPU buffers required to draw a mesh. */
export interface WebGPUMeshBuffers {
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  instanceBuffer: GPUBuffer | null;
  /**
   * When set, the mesh is drawn with `drawIndexedIndirect` using this buffer
   * (20-byte indexed indirect args, e.g. from GPU instance culling).
   */
  indirectBuffer?: GPUBuffer | null;
  /**
   * For `ClusterMesh` with GPU-driven cut: per-cluster indexed indirect draw
   * args written by the cluster-cut compute pass. One indirect call is issued
   * per record; rejected clusters have a zero index count.
   */
  clusterIndirectBuffer?: GPUBuffer | null;
  /** Number of cluster records in `clusterIndirectBuffer`. */
  clusterIndirectCount?: number;
}

/** Uniform buffer + bind group pair. */
export interface UniformBinding {
  uniformBuffer: GPUBuffer;
  bindGroup: GPUBindGroup;
}

/**
 * Renderer-owned callbacks and scratch buffers used by the main scene pass.
 * The Renderer supplies pipeline caches, bind group caches and the shared
 * object uniform staging buffer; `encodeScenePass` owns only pass encoding.
 */
export interface ScenePassResources {
  getMaterialPipeline(
    material: Material,
    colorFormat: GPUTextureFormat,
    instanced: boolean,
    sampleCount: 1 | 4,
    skinned: boolean,
  ): GPURenderPipeline;
  getMaterialResources(material: Material): UniformBinding;
  getObjectResources(mesh: Mesh): UniformBinding;
  getSkinResources(skeleton: Skeleton): UniformBinding;
  getWebGPUBuffers(mesh: Mesh): WebGPUMeshBuffers;
  getSkinBuffer(mesh: SkinnedMesh): GPUBuffer;
  /** Scratch matrix receiving each draw's normal matrix. */
  normalMatrix: Mat4;
  /** Scratch array receiving model + normal matrices for group 2. */
  objectUniformData: Float32Array;
}

export interface ScenePassParams {
  device: GPUDevice;
  encoder: GPUCommandEncoder;
  /** Color attachment (MSAA target when `sampleCount > 1`, otherwise the output). */
  colorView: GPUTextureView;
  /** Resolve target for MSAA rendering, or null. */
  resolveTarget: GPUTextureView | null;
  depthView: GPUTextureView;
  colorFormat: GPUTextureFormat;
  clearValue: GPUColor;
  sampleCount: 1 | 4;
  frameBindGroup: GPUBindGroup;
  /** Meshes to draw in order (opaque first, then back-to-front transparent). */
  drawOrder: readonly Mesh[];
  resources: ScenePassResources;
  /**
   * Optional hook invoked after all `drawOrder` meshes while the pass is still
   * open (e.g. GPU-driven Nanite indirect draws sharing the depth buffer).
   */
  afterDraw?: (pass: GPURenderPassEncoder) => void;
  label?: string;
}

/**
 * Encodes the main forward pass: one render pass with color clear (+ optional
 * MSAA resolve) and depth/stencil clear, binding group 0 once, then per mesh
 * pipeline, stencil reference, material (group 1), object (group 2), vertex /
 * index buffers and `drawIndexed`.
 */
export function encodeScenePass(params: ScenePassParams): void {
  const {
    device,
    encoder,
    colorView,
    resolveTarget,
    depthView,
    colorFormat,
    clearValue,
    sampleCount,
    frameBindGroup,
    drawOrder,
    resources,
  } = params;
  const colorAttachment: GPURenderPassColorAttachment = {
    view: colorView,
    clearValue,
    loadOp: 'clear',
    storeOp: resolveTarget ? 'discard' : 'store',
  };
  if (resolveTarget) colorAttachment.resolveTarget = resolveTarget;
  const pass = encoder.beginRenderPass({
    label: params.label ?? 'wgsl-engine:frame-pass',
    colorAttachments: [colorAttachment],
    depthStencilAttachment: {
      view: depthView,
      depthClearValue: 1.0,
      depthLoadOp: 'clear',
      depthStoreOp: 'store',
      stencilClearValue: 0,
      stencilLoadOp: 'clear',
      stencilStoreOp: 'store',
    },
  });

  const { normalMatrix, objectUniformData } = resources;
  const modelOffset = OBJECT_UNIFORM_LAYOUT.offsets.model;
  const normalMatrixOffset = OBJECT_UNIFORM_LAYOUT.offsets.normalMatrix;

  pass.setBindGroup(0, frameBindGroup);
  let currentPipeline: GPURenderPipeline | null = null;
  let currentStencilReference = 0;
  for (const mesh of drawOrder) {
    const skinned = mesh instanceof SkinnedMesh;
    const instanced = mesh instanceof InstancedMesh;
    const clustered = mesh instanceof ClusterMesh;
    if (instanced && mesh.count === 0) continue;
    if (instanced) mesh.uploadIfDirty(device.queue);
    const buffers = resources.getWebGPUBuffers(mesh);
    const clusterIndirect =
      clustered && buffers.clusterIndirectBuffer && (buffers.clusterIndirectCount ?? 0) > 0
        ? buffers
        : null;
    if (clustered && mesh.selectedClusters.length === 0 && !clusterIndirect) continue;
    const model = mesh.worldMatrix;
    normalMatrix.normalMatrixFrom(model);
    objectUniformData.set(model.elements, modelOffset);
    objectUniformData.set(normalMatrix.elements, normalMatrixOffset);

    const pipeline = resources.getMaterialPipeline(mesh.material, colorFormat, instanced, sampleCount, skinned);
    if (pipeline !== currentPipeline) {
      pass.setPipeline(pipeline);
      currentPipeline = pipeline;
    }
    if (mesh.material.hasCustomStencil) {
      const reference = mesh.material.stencil.reference;
      if (reference !== currentStencilReference) {
        pass.setStencilReference(reference);
        currentStencilReference = reference;
      }
    }

    const materialResources = resources.getMaterialResources(mesh.material);
    device.queue.writeBuffer(materialResources.uniformBuffer, 0, mesh.material.uniformData);
    pass.setBindGroup(1, materialResources.bindGroup);

    const objectResources = resources.getObjectResources(mesh);
    device.queue.writeBuffer(objectResources.uniformBuffer, 0, objectUniformData);
    pass.setBindGroup(2, objectResources.bindGroup);

    pass.setVertexBuffer(0, buffers.vertexBuffer);
    if (instanced) pass.setVertexBuffer(1, buffers.instanceBuffer!);
    if (skinned) {
      pass.setBindGroup(3, resources.getSkinResources(mesh.skeleton).bindGroup);
      pass.setVertexBuffer(1, resources.getSkinBuffer(mesh));
    }
    pass.setIndexBuffer(buffers.indexBuffer, mesh.geometry.indexFormat);
    if (buffers.indirectBuffer) {
      pass.drawIndexedIndirect(buffers.indirectBuffer, 0);
    } else if (clusterIndirect) {
      const count = clusterIndirect.clusterIndirectCount ?? 0;
      for (let i = 0; i < count; i++) {
        pass.drawIndexedIndirect(clusterIndirect.clusterIndirectBuffer!, i * CLUSTER_DRAW_ARGS_BYTES);
      }
    } else if (clustered) {
      for (const cluster of mesh.selectedClusters) {
        if (cluster.indexCount > 0) {
          pass.drawIndexed(cluster.indexCount, 1, cluster.indexOffset, 0);
        }
      }
    } else {
      pass.drawIndexed(mesh.geometry.indexCount, instanced ? mesh.count : 1);
    }
  }
  params.afterDraw?.(pass);
  pass.end();
}
