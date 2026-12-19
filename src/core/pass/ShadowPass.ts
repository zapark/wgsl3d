import type { CullMode, FrontFace } from '../material/Material';
import type { Mat4 } from '../math/Mat4';
import { CLUSTER_DRAW_ARGS_BYTES } from '../cluster/clusterCulling';
import { ClusterMesh } from '../scene/ClusterMesh';
import { InstancedMesh } from '../scene/InstancedMesh';
import type { Mesh } from '../scene/Mesh';
import type { Skeleton } from '../scene/Skeleton';
import { SkinnedMesh } from '../scene/SkinnedMesh';
import { OBJECT_UNIFORM_LAYOUT } from '../shader/uniformLayout';
import type { UniformBinding, WebGPUMeshBuffers } from './ScenePass';

/** Renderer-owned callbacks and scratch buffers used by one shadow depth pass. */
export interface ShadowPassResources {
  getShadowPipeline(instanced: boolean, skinned: boolean, cullMode: CullMode, frontFace: FrontFace): GPURenderPipeline;
  getObjectResources(mesh: Mesh): UniformBinding;
  getSkinResources(skeleton: Skeleton): UniformBinding;
  getWebGPUBuffers(mesh: Mesh): WebGPUMeshBuffers;
  getSkinBuffer(mesh: SkinnedMesh): GPUBuffer;
  normalMatrix: Mat4;
  objectUniformData: Float32Array;
}

export interface ShadowPassParams {
  device: GPUDevice;
  encoder: GPUCommandEncoder;
  /** Shadow map face/slice being rendered into (depth cleared to 1.0). */
  depthView: GPUTextureView;
  /** Group-0 bind group holding the light/face view-projection matrix slice. */
  frameBindGroup: GPUBindGroup;
  /** Candidate meshes; skipped unless `castShadow` and opaque. */
  drawOrder: readonly Mesh[];
  resources: ShadowPassResources;
  label?: string;
}

/**
 * Encodes one depth-only shadow pass (directional, spot, or one point-light
 * cube face): no color attachments, depth cleared to 1.0, static / instanced /
 * skinned pipelines selected per mesh.
 */
export function encodeShadowPass(params: ShadowPassParams): void {
  const { device, encoder, depthView, frameBindGroup, drawOrder, resources } = params;
  const pass = encoder.beginRenderPass({
    label: params.label ?? 'wgsl-engine:shadow-pass',
    colorAttachments: [],
    depthStencilAttachment: {
      view: depthView,
      depthClearValue: 1.0,
      depthLoadOp: 'clear',
      depthStoreOp: 'store',
    },
  });
  const { normalMatrix, objectUniformData } = resources;
  const modelOffset = OBJECT_UNIFORM_LAYOUT.offsets.model;
  const normalMatrixOffset = OBJECT_UNIFORM_LAYOUT.offsets.normalMatrix;

  pass.setBindGroup(0, frameBindGroup);
  let currentPipeline: GPURenderPipeline | null = null;
  for (const mesh of drawOrder) {
    if (!mesh.castShadow || mesh.material.transparent) continue;
    const skinned = mesh instanceof SkinnedMesh;
    const instanced = !skinned && mesh instanceof InstancedMesh;
    const clustered = !skinned && mesh instanceof ClusterMesh;
    if (instanced && mesh.count === 0) continue;
    const buffers = resources.getWebGPUBuffers(mesh);
    const clusterIndirect =
      clustered && buffers.clusterIndirectBuffer && (buffers.clusterIndirectCount ?? 0) > 0
        ? buffers
        : null;
    if (clustered && mesh.selectedClusters.length === 0 && !clusterIndirect) continue;

    const pipeline = resources.getShadowPipeline(instanced, skinned, mesh.material.cullMode, mesh.material.frontFace);
    if (pipeline !== currentPipeline) {
      pass.setPipeline(pipeline);
      currentPipeline = pipeline;
    }
    if (instanced) {
      mesh.uploadIfDirty(device.queue);
      pass.setVertexBuffer(0, buffers.vertexBuffer);
      // Shadow maps always draw the full raw instance buffer, never the culled compaction.
      pass.setVertexBuffer(1, mesh.instanceBuffer!);
      pass.setIndexBuffer(buffers.indexBuffer, mesh.geometry.indexFormat);
      pass.drawIndexed(mesh.geometry.indexCount, mesh.count);
      continue;
    }
    if (skinned) {
      pass.setBindGroup(1, resources.getSkinResources(mesh.skeleton).bindGroup);
      pass.setVertexBuffer(0, buffers.vertexBuffer);
      pass.setVertexBuffer(1, resources.getSkinBuffer(mesh));
      pass.setIndexBuffer(buffers.indexBuffer, mesh.geometry.indexFormat);
      pass.drawIndexed(mesh.geometry.indexCount);
      continue;
    }
    normalMatrix.normalMatrixFrom(mesh.worldMatrix);
    objectUniformData.set(mesh.worldMatrix.elements, modelOffset);
    objectUniformData.set(normalMatrix.elements, normalMatrixOffset);
    const objectResources = resources.getObjectResources(mesh);
    device.queue.writeBuffer(objectResources.uniformBuffer, 0, objectUniformData);
    pass.setBindGroup(1, objectResources.bindGroup);
    pass.setVertexBuffer(0, buffers.vertexBuffer);
    pass.setIndexBuffer(buffers.indexBuffer, mesh.geometry.indexFormat);
    if (clusterIndirect) {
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
      pass.drawIndexed(mesh.geometry.indexCount);
    }
  }
  pass.end();
}
