export { Engine } from './core/gpu/Engine';
export type { EngineOptions } from './core/gpu/Engine';
export { RenderTarget } from './core/gpu/RenderTarget';
export type { RenderTargetOptions } from './core/gpu/RenderTarget';
export { Texture, loadTexture } from './core/gpu/Texture';
export type { TextureOptions } from './core/gpu/Texture';

export { Renderer } from './core/Renderer';
export type { ColorSpace, DrawCallback, FrameCallback, FrameInfo, RenderStats, RendererOptions } from './core/Renderer';
export { GpuFrameTimer, TIMESTAMP_FRAME_START, TIMESTAMP_SHADOW_END, TIMESTAMP_SCENE_END, TIMESTAMP_PASSES_END } from './core/gpu/GpuFrameTimer';
export type { GpuFrameTimings } from './core/gpu/GpuFrameTimer';
export { FrameMetrics } from './core/benchmark/FrameMetrics';
export type { FrameMetricsSnapshot } from './core/benchmark/FrameMetrics';
export { renderSequence } from './core/offline/renderSequence';
export type { CapturedFrame, FrameTiming, RenderSequenceOptions, RenderSequenceResult } from './core/offline/renderSequence';
export { encodePng } from './core/offline/png';
export type { PngImage } from './core/offline/png';
export { encodeZip, downloadBlob } from './core/offline/zip';
export type { ZipEntry } from './core/offline/zip';
export { gzipBytes, gunzipBytes } from './core/offline/gzip';
export { WebGLRenderer } from './core/webgl/WebGLRenderer';
export type { WebGLColor, WebGLRendererOptions } from './core/webgl/WebGLRenderer';
export { WebGLPostProcessing } from './core/webgl/WebGLPostProcessing';
export { createFallbackRenderer } from './core/webgl/createFallbackRenderer';
export type { FallbackRenderer, FallbackRendererOptions } from './core/webgl/createFallbackRenderer';
export { PostProcessing } from './core/post/PostProcessing';
export type { CustomPostPass, PostProcessingOptions, TonemapMode } from './core/post/PostProcessing';
export { RenderPass } from './core/pass/RenderPass';
export type { RenderPassContext } from './core/pass/RenderPass';

export { PipelineCache } from './core/pipeline/PipelineCache';
export type { PipelineDevice } from './core/pipeline/PipelineCache';
export { createPipelineKey } from './core/pipeline/pipelineKey';

export { compileShaderModule, WgslCompilationError } from './core/shader/compileShaderModule';
export type { CompileShaderOptions } from './core/shader/compileShaderModule';
export { formatShaderDiagnostics } from './core/shader/diagnostics';
export type { WgslDiagnostic } from './core/shader/diagnostics';
export {
  buildUniformLayout,
  uniformFieldFloats,
  FRAME_UNIFORM_FIELDS,
  MATERIAL_UNIFORM_FIELDS,
  OBJECT_UNIFORM_FIELDS,
  FRAME_UNIFORM_LAYOUT,
  MATERIAL_UNIFORM_LAYOUT,
  OBJECT_UNIFORM_LAYOUT,
} from './core/shader/uniformLayout';
export type {
  UniformFieldGlsl,
  UniformFieldSpec,
  UniformFieldType,
  UniformLayout,
  UniformOffsets,
} from './core/shader/uniformLayout';

export { createBuffer } from './core/buffer/createBuffer';
export { Geometry } from './core/buffer/Geometry';
export type { GeometryData, GeometryOptions, PrimitiveGeometrySource } from './core/buffer/Geometry';
export { createBoxGeometry, createBoxGeometryData } from './core/buffer/primitives/box';
export type { BoxGeometryOptions } from './core/buffer/primitives/box';
export { createSphereGeometry, createSphereGeometryData } from './core/buffer/primitives/sphere';
export { createPlaneGeometry, createPlaneGeometryData } from './core/buffer/primitives/plane';
export { createTerrainGeometry, createTerrainGeometryData } from './core/terrain/TerrainGeometry';
export type { HeightfieldSource, TerrainColorFn, TerrainGeometryOptions } from './core/terrain/TerrainGeometry';
export { Terrain } from './core/terrain/Terrain';
export type {
  TerrainBrush,
  TerrainBrushMode,
  TerrainCloneOptions,
  TerrainOptions,
  TerrainRayHit,
  TerrainTransform,
  TerrainTransformValue,
} from './core/terrain/Terrain';

export {
  CLUSTER_VERTEX_FLOATS,
  DEFAULT_CLUSTER_MAX_TRIANGLES,
  DEFAULT_CLUSTER_TARGET_RATIO,
  DEFAULT_CLUSTER_BRANCHING_FACTOR,
  buildClusterDag,
} from './core/cluster/clusterDag';
export type { ClusterDag, ClusterDagOptions, ClusterNode } from './core/cluster/clusterDag';
export {
  WGLMESH_MAGIC,
  WGLMESH_VERSION,
  WGLMESH_HEADER_BYTES,
  WGLMESH_CLUSTER_BYTES,
  encodeWglMesh,
  decodeWglMesh,
  isWglMesh,
} from './core/cluster/wglmesh';
export {
  buildClusterCut,
  selectClusterCut,
  assembleClusterCut,
} from './core/cluster/clusterCut';
export type {
  AssembleClusterCutOptions,
  ClusterCut,
  ClusterCutOptions,
  ClusterMat4Like,
  ClusterVec3Like,
} from './core/cluster/clusterCut';
export {
  CLUSTER_CULL_WORKGROUP_SIZE,
  CLUSTER_RECORD_WORDS,
  CLUSTER_RECORD_BYTES,
  CLUSTER_DRAW_ARGS_WORDS,
  CLUSTER_DRAW_ARGS_BYTES,
  CLUSTER_CUT_MAX_LEVELS,
  CLUSTER_CUT_STATS_WORDS,
  packClusterRecords,
  decodeClusterCullingStats,
} from './core/cluster/clusterCulling';
export type { ClusterCullingStats } from './core/cluster/clusterCulling';
export {
  CLUSTER_CUT_UNIFORM_FLOATS,
  CLUSTER_CUT_UNIFORM_BYTES,
  CLUSTER_CUT_WGSL,
} from './core/shader/clusterCutShader';

export {
  NANITE_VERTEX_FLOATS,
  NANITE_RECORD_FLOATS,
  NANITE_META_WORDS,
  NANITE_MAX_TRIS,
  NANITE_MAX_VERTS,
  NANITE_GROUP_SIZE,
  NANITE_LEAF_GROUP_SIZE,
} from './core/nanite/types';
export type {
  NaniteBarkSource,
  NaniteLeafSource,
  NaniteLeafMask,
  NaniteDagRequest,
  NaniteDagStats,
  NaniteDag,
  NaniteMeshPart,
  NaniteDagCut,
  NaniteBounds,
} from './core/nanite/types';
export {
  buildNaniteDag,
  buildCoarseNaniteDag,
  buildCoarseDagFromNanite,
  buildBarkDag,
  NANITE_BARK_WEIGHTS,
} from './core/nanite/build';
export { NANITE_LEAF_ERR, buildLeaves } from './core/nanite/leaves';
export { Coverage } from './core/nanite/coverage';
export type { Card } from './core/nanite/coverage';
export { coverageScales, maskOf, select } from './core/nanite/alpha';
export { dagCut, selectNaniteCut } from './core/nanite/cut';
export { simplifyWithAttributes } from './core/nanite/simplify';
export type { SimplifyResult } from './core/nanite/simplify';
export {
  NANITE_MODEL_MAGIC,
  NANITE_MODEL_VERSION,
  NANITE_MODEL_PREFIX_BYTES,
  NANITE_POSITION_BITS,
  encodeNaniteModel,
  decodeNaniteModel,
  decodeNaniteModelHeader,
  decodeNaniteModelPart,
  isNaniteModel,
  floatToHalf,
  halfToFloat,
} from './core/nanite/model';
export type {
  NaniteModelDagSection,
  NaniteModelHeader,
  NaniteModelOptions,
  DecodedNaniteModel,
} from './core/nanite/model';
export { NaniteModelStreamDecoder, readNaniteModelStream } from './core/nanite/stream';
export type { NaniteModelStreamCallbacks } from './core/nanite/stream';
export {
  NANITE_GPU_MAX_TRIS,
  NANITE_GPU_WORKGROUP,
  NANITE_CHUNK,
  NANITE_CHUNK_SHIFT,
  NANITE_MAX_CHUNKS,
  NANITE_LIST_CAP,
  NANITE_MAX_ITEMS,
  NANITE_MAX_DISPATCH_DIM,
  NANITE_MAX_TYPES,
  NANITE_COUNTER_WORDS,
  NANITE_ARGS_BARK,
  NANITE_ARGS_LEAF,
  NANITE_STATS_BASE,
  NANITE_ITEM_COUNT,
  NANITE_DRAW_ARGS_BYTES,
  NANITE_SHADOW_TAU_MUL,
  NANITE_DEFAULT_TAU,
} from './core/nanite/gpu/constants';
export {
  NANITE_INSTANCE_FLOATS,
  packNaniteData,
  packNaniteInstances,
  packTypeUniforms,
  NANITE_CLUSTER_DATA_FLOATS,
} from './core/nanite/gpu/pack';
export type {
  NaniteTypeSource,
  NaniteInstanceSource,
  NanitePackedType,
  NanitePackedData,
  NanitePackedInstances,
} from './core/nanite/gpu/pack';
export { NaniteInstanceChunks } from './core/nanite/gpu/chunks';
export type { ChunkType } from './core/nanite/gpu/chunks';
export {
  NaniteRenderer,
  NANITE_VIEW_UNIFORM_FLOATS,
  NANITE_VIEW_UNIFORM_BYTES,
} from './core/nanite/gpu/NaniteRenderer';
export type {
  NaniteRendererOptions,
  NaniteTextures,
  NaniteStats,
  NaniteHostBinding,
  NaniteFrameParams,
} from './core/nanite/gpu/NaniteRenderer';

export { Vec3 } from './core/math/Vec3';
export { Mat4 } from './core/math/Mat4';
export {
  multiplyQuaternions,
  quaternionFromAxisAngle,
  quaternionFromEulerXYZ,
  quaternionToEulerXYZ,
  slerpQuaternion,
} from './core/math/quaternion';
export { BoundingBox } from './core/math/BoundingBox';
export { BoundingSphere } from './core/math/BoundingSphere';
export { OBB } from './core/math/OBB';
export { BVH } from './core/math/BVH';
export type { BVHOptions, BVHRayHit } from './core/math/BVH';
export { Frustum } from './core/math/Frustum';
export { colorToRgb } from './core/math/Color';
export type { ColorValue } from './core/math/Color';

export { defineMaterial } from './core/material/defineMaterial';
export type { MaterialDefinition } from './core/material/defineMaterial';
export { assembleMaterialShader } from './core/material/assembleMaterial';
export type { AssembleMaterialOptions } from './core/material/assembleMaterial';
export { Material, MATERIAL_UNIFORM_FLOATS, normalScaleToPair } from './core/material/Material';
export type {
  BlendEquation,
  BlendFactor,
  BlendMode,
  BlendState,
  CullMode,
  DepthCompare,
  FrontFace,
  MaterialParams,
  NormalScale,
  StencilOp,
  StencilState,
} from './core/material/Material';
export {
  BasicMaterial,
  LambertMaterial,
  BlinnPhongMaterial,
  PbrMaterial,
  basicDefinition,
  lambertDefinition,
  blinnPhongDefinition,
  pbrDefinition,
} from './core/material/materials';

export { ComputeKernel, createComputeKernel } from './core/compute/ComputeKernel';
export type { ComputeKernelOptions } from './core/compute/ComputeKernel';
export { ComputePass, runCompute } from './core/compute/ComputePass';
export type { ComputeDispatchOptions } from './core/compute/ComputePass';
export { StorageBuffer } from './core/compute/StorageBuffer';
export type { StorageBufferOptions, StorageBufferReadOptions } from './core/compute/StorageBuffer';

export { Camera } from './core/camera/Camera';
export type { CameraOptions } from './core/camera/Camera';
export { PerspectiveCamera } from './core/camera/PerspectiveCamera';
export type { PerspectiveCameraOptions } from './core/camera/PerspectiveCamera';
export { OrthographicCamera } from './core/camera/OrthographicCamera';
export type { OrthographicCameraOptions } from './core/camera/OrthographicCamera';
export { OrbitController } from './core/camera/OrbitController';
export type { OrbitControllerOptions } from './core/camera/OrbitController';

export { Timeline, easings, evaluateEasing } from './core/animation/Timeline';
export type {
  Easing,
  EasingFunction,
  EasingName,
  Keyframe,
  LoopMode,
  ScalarKeyframe,
  ScalarTrackOptions,
  Vec3Keyframe,
  Vec3TrackOptions,
} from './core/animation/Timeline';
export { CameraPath } from './core/animation/CameraPath';
export type { CameraPathKey, CameraPathVector } from './core/animation/CameraPath';
export { AnimationClip, AnimationMixer } from './core/animation/AnimationClip';
export type {
  AnimationInterpolation,
  AnimationLoopMode,
  AnimationMixerOptions,
  AnimationPath,
  AnimationTrack,
} from './core/animation/AnimationClip';

export { Object3D } from './core/scene/Object3D';
export type { TransformStats } from './core/scene/Object3D';
export { Group } from './core/scene/Group';
export { Mesh } from './core/scene/Mesh';
export { ClusterMesh } from './core/scene/ClusterMesh';
export type { ClusterMeshCutOptions, ClusterMeshOptions } from './core/scene/ClusterMesh';
export { InstancedMesh } from './core/scene/InstancedMesh';
export type { InstancedMeshOptions, Vec3Like } from './core/scene/InstancedMesh';
export {
  INSTANCE_FLOATS,
  FRUSTUM_PLANE_FLOATS,
  CULL_WORKGROUP_SIZE,
  cullInstances,
} from './core/scene/instanceCulling';
export type { InstanceCullingStats } from './core/scene/instanceCulling';
export {
  INSTANCE_CULL_UNIFORM_FLOATS,
  INSTANCE_CULL_UNIFORM_BYTES,
  INDIRECT_DRAW_ARGS_BYTES,
  INSTANCE_CULL_WGSL,
} from './core/shader/instanceCullShader';
export { Skeleton, MAX_SKIN_JOINTS, JOINT_MATRICES_FLOATS } from './core/scene/Skeleton';
export { SkinnedMesh } from './core/scene/SkinnedMesh';
export { Scene } from './core/scene/Scene';
export type { SceneLight, SceneObject } from './core/scene/Scene';
export { Fog } from './core/scene/Fog';
export type { FogMode, FogOptions } from './core/scene/Fog';
export { Raycaster } from './core/scene/Raycaster';
export type { RaycastHit } from './core/scene/Raycaster';
export {
  AmbientLight,
  DirectionalLight,
  PointLight,
  SpotLight,
  MAX_DIRECTIONAL_LIGHTS,
  MAX_POINT_LIGHTS,
  MAX_SPOT_LIGHTS,
} from './core/scene/Light';
export type {
  AmbientLightOptions,
  DirectionalLightOptions,
  PointLightOptions,
  SpotLightOptions,
} from './core/scene/Light';

export { loadGLTF } from './core/loader/gltf';
export type { GLTFAsset, GLTFImageDecoder, GLTFImageInput, GLTFLoaderOptions } from './core/loader/gltf';
export { parseGLB, isGLB } from './core/loader/glb';
export type { ParsedGLB } from './core/loader/glb';
export { buildGeometryData, readAccessorFloats, readAccessorIndices, computeVertexNormals } from './core/loader/gltfGeometry';
export { createGLTFMaterial, linearToSrgb } from './core/loader/gltfMaterial';
export type {
  GLTFAnimation,
  GLTFAnimationChannel,
  GLTFAnimationSampler,
  GLTFDocument,
  GLTFMaterial,
  GLTFMesh,
  GLTFNode,
  GLTFPrimitive,
  GLTFScene,
  GLTFSkin,
} from './core/loader/gltfTypes';

export { CommandHistory } from './editor/CommandHistory';
export type { CommandHistoryOptions, EditorCommand } from './editor/CommandHistory';
export {
  SCENE_DOCUMENT_VERSION,
  applyCameraDocument,
  cloneMaterial,
  colorTupleToHex,
  componentInstanceFromDocument,
  componentInstanceToDocument,
  deserializeScene,
  geometryFromDocument,
  hexToColorTuple,
  materialFromDocument,
  materialToDocument,
  serializeScene,
} from './editor/sceneDocument';
export type {
  AmbientLightDocument,
  CameraDocument,
  ComponentNodeDocument,
  DeserializedScene,
  DeserializeSceneOptions,
  DirectionalLightDocument,
  FogDocument,
  GroupNodeDocument,
  MaterialDocument,
  MaterialType,
  MeshNodeDocument,
  PointLightDocument,
  SceneColor,
  SceneDocument,
  SceneLightDocument,
  SceneNodeDocument,
  SceneTransformDocument,
  SceneVec3,
  SerializeSceneOptions,
  SpotLightDocument,
  TerrainDocument,
  TerrainNodeDocument,
  TransformNodeDocument,
} from './editor/sceneDocument';
export {
  TransformGizmo,
  isTransformableTarget,
  restoreTargetSnapshot,
  snapshotTarget,
  snapshotsEqual,
  supportsGizmoMode,
} from './editor/TransformGizmo';
export type {
  GizmoTarget,
  TransformGizmoAxis,
  TransformGizmoHandle,
  TransformGizmoMode,
  TransformGizmoOptions,
  TransformSnapshot,
} from './editor/TransformGizmo';
export {
  SceneEditor,
  destroySceneObject,
  isSceneLight,
} from './editor/SceneEditor';
export type {
  CopyableTarget,
  SceneEditorOptions,
  SceneEditorSerializeOptions,
  SceneSelection,
} from './editor/SceneEditor';
export { ComponentEditor } from './editor/ComponentEditor';
export type {
  ComponentEditorChangeReason,
  ComponentEditorOptions,
  ComponentScatterEditOptions,
  ComponentScatterOptions,
  ComponentTintInput,
  EditOptions,
  EditParamsOptions,
  PlaceInstanceOptions,
  ScatterEraseOptions,
  TransformPatch,
} from './editor/ComponentEditor';

export * from './components/index';
export * from './runtime/index';
