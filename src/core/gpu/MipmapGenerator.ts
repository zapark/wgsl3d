const MIPMAP_SHADER_WGSL = `struct MipmapOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> MipmapOutput {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let p = positions[index];
  var out: MipmapOutput;
  out.position = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5);
  return out;
}

@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var sourceSampler: sampler;

@fragment
fn fs_main(input: MipmapOutput) -> @location(0) vec4<f32> {
  return textureSampleLevel(sourceTexture, sourceSampler, input.uv, 0.0);
}
`;

/**
 * GPU mipmap chain generator: for each level above 0, draws a fullscreen
 * triangle into that level's view while sampling the previous level with a
 * clamp-to-edge linear sampler. Bilinear sampling at texel centres gives a 2×2
 * box filter for power-of-two sizes, matching `gl.generateMipmap` closely.
 */
export class MipmapGenerator {
  private readonly device: GPUDevice;
  private readonly bindGroupLayout: GPUBindGroupLayout;
  private readonly pipeline: GPURenderPipeline;
  private readonly sampler: GPUSampler;

  constructor(device: GPUDevice, format: GPUTextureFormat) {
    this.device = device;
    const module = device.createShaderModule({ label: 'wgsl-engine:mipmap-shader', code: MIPMAP_SHADER_WGSL });
    this.bindGroupLayout = device.createBindGroupLayout({
      label: 'wgsl-engine:mipmap-layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({
      label: 'wgsl-engine:mipmap-pipeline-layout',
      bindGroupLayouts: [this.bindGroupLayout],
    });
    this.pipeline = device.createRenderPipeline({
      label: 'wgsl-engine:mipmap-pipeline',
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs_main' },
      fragment: { module, entryPoint: 'fs_main', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    this.sampler = device.createSampler({
      label: 'wgsl-engine:mipmap-sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
  }

  /** Encodes one render pass per mip level `1 .. mipLevelCount - 1` into `encoder`. */
  encode(texture: GPUTexture, mipLevelCount: number, encoder: GPUCommandEncoder): void {
    for (let level = 1; level < mipLevelCount; level++) {
      const sourceView = texture.createView({
        label: 'wgsl-engine:mipmap-source',
        baseMipLevel: level - 1,
        mipLevelCount: 1,
      });
      const targetView = texture.createView({
        label: 'wgsl-engine:mipmap-target',
        baseMipLevel: level,
        mipLevelCount: 1,
      });
      const bindGroup = this.device.createBindGroup({
        label: 'wgsl-engine:mipmap-bind-group',
        layout: this.bindGroupLayout,
        entries: [
          { binding: 0, resource: sourceView },
          { binding: 1, resource: this.sampler },
        ],
      });
      const pass = encoder.beginRenderPass({
        label: `wgsl-engine:mipmap-level-${level}`,
        colorAttachments: [
          {
            view: targetView,
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(3);
      pass.end();
    }
  }
}
