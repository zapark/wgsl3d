const objectIds = new WeakMap<object, number>();
let nextObjectId = 1;

/** Stable numeric id for an object identity (shader modules, pipeline layouts, ...). */
export function objectId(value: object): number {
  let id = objectIds.get(value);
  if (id === undefined) {
    id = nextObjectId++;
    objectIds.set(value, id);
  }
  return id;
}

// GPUColorWrite.ALL; hardcoded so this module stays usable without WebGPU globals (e.g. in unit tests).
const COLOR_WRITE_ALL = 0xf;

function sortedConstants(constants?: Record<string, number>): Record<string, number> | null {
  if (!constants) return null;
  const sorted: Record<string, number> = {};
  for (const key of Object.keys(constants).sort()) {
    sorted[key] = constants[key];
  }
  return sorted;
}

/**
 * Structural cache key for a render pipeline descriptor. Defaults are
 * normalized so equivalent descriptors produce the same key.
 */
export function createPipelineKey(descriptor: GPURenderPipelineDescriptor): string {
  const { layout, vertex, fragment, primitive, depthStencil, multisample } = descriptor;

  return JSON.stringify({
    layout: layout === undefined || layout === 'auto' ? 'auto' : objectId(layout),
    vertex: {
      module: objectId(vertex.module),
      entryPoint: vertex.entryPoint ?? 'main',
      constants: sortedConstants(vertex.constants),
      buffers: (vertex.buffers ?? []).map((buffer) =>
        buffer === null
          ? null
          : {
              arrayStride: buffer.arrayStride,
              stepMode: buffer.stepMode ?? 'vertex',
              attributes: buffer.attributes.map((a) => ({
                shaderLocation: a.shaderLocation,
                offset: a.offset,
                format: a.format,
              })),
            },
      ),
    },
    fragment: fragment
      ? {
          module: objectId(fragment.module),
          entryPoint: fragment.entryPoint ?? 'main',
          constants: sortedConstants(fragment.constants),
          targets: fragment.targets.map((target) =>
            target === null
              ? null
              : {
                  format: target.format,
                  blend: target.blend ?? null,
                  writeMask: target.writeMask ?? COLOR_WRITE_ALL,
                },
          ),
        }
      : null,
    primitive: {
      topology: primitive?.topology ?? 'triangle-list',
      stripIndexFormat: primitive?.stripIndexFormat ?? null,
      frontFace: primitive?.frontFace ?? 'ccw',
      cullMode: primitive?.cullMode ?? 'none',
      unclippedDepth: primitive?.unclippedDepth ?? false,
    },
    depthStencil: depthStencil
      ? {
          format: depthStencil.format,
          depthWriteEnabled: depthStencil.depthWriteEnabled ?? false,
          depthCompare: depthStencil.depthCompare ?? 'always',
          depthBias: depthStencil.depthBias ?? 0,
          depthBiasSlopeScale: depthStencil.depthBiasSlopeScale ?? 0,
          depthBiasClamp: depthStencil.depthBiasClamp ?? 0,
          stencilFront: depthStencil.stencilFront ?? null,
          stencilBack: depthStencil.stencilBack ?? null,
          stencilReadMask: depthStencil.stencilReadMask ?? 0xffffffff,
          stencilWriteMask: depthStencil.stencilWriteMask ?? 0xffffffff,
        }
      : null,
    multisample: {
      count: multisample?.count ?? 1,
      mask: multisample?.mask ?? 0xffffffff,
      alphaToCoverageEnabled: multisample?.alphaToCoverageEnabled ?? false,
    },
  });
}
