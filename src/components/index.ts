// Component asset library public surface.
export {
  DEFAULT_COMPONENT_TEXTURE_SIZE,
  type ComponentBuildOptions,
  type ComponentBuildResult,
  type ComponentBuildStats,
  type ComponentInstance,
  type ComponentParams,
  type ComponentPlacement,
  type ComponentTemplate,
  type ParamSpec,
  type ParamValue,
} from './types';
export {
  colorHexToRgb,
  hashParamValues,
  normalizeColorHex,
  normalizeParamValue,
  paramsHash,
  resolveComponentParams,
  resolveParamValues,
  sanitizeParamOverrides,
  validateComponentTextureSize,
} from './params';
export {
  ComponentLibrary,
  createComponentTextureArrays,
  type BuildComponentSceneOptions,
  type ComponentLibraryOptions,
  type ComponentLibraryStats,
  type ComponentScene,
  type ComponentVariantRef,
} from './library';
export {
  TREE_APPEARANCE_KEYS,
  TREE_DEFAULT_PARAMS,
  TREE_GEOMETRY_PARAM_SPECS,
  TREE_PARAM_SPECS,
  type TreeParams,
} from './tree/params';
export {
  buildTreeSource,
  treeRng,
  type TreeBarkSource,
  type TreeGeometrySource,
} from './tree/geometry';
export {
  TREE_REFERENCE_BARK_COLOR,
  TREE_REFERENCE_LEAF_COLOR,
  barkTexturePixels,
  defaultBarkTexture,
  defaultLeafTexture,
  leafHalfWidth,
  leafTexturePixels,
  tintTexturePixels,
  treeLeafMask,
} from './tree/textures';
export {
  buildTreeComponent,
  buildTreeModel,
  clearTreeGeometryCache,
  resolveTreeParams,
  treeComponent,
  type TreeModelOptions,
  type TreeModelResult,
  type TreeModelStats,
} from './tree/template';
export {
  sampleTerrainHeight,
  scatterComponentInstances,
  scatterPlacements,
  snapInstanceToTerrain,
  snapPositionToTerrain,
  type ScatterComponentInstancesOptions,
  type ScatterPlacement,
  type ScatterPlacementsOptions,
  type TerrainHeightSource,
  type TerrainSurface,
} from './scatter';
export {
  buildRuntimeScene,
  type BuildRuntimeSceneOptions,
  type RuntimeScene,
} from './runtime';
export {
  renderComponentThumbnail,
  type ComponentThumbnail,
  type ComponentThumbnailOptions,
} from './thumbnail';
export {
  addTube,
  clamp,
  clamp01,
  componentRng,
  cross3,
  fbm3,
  grainTextureBase,
  leafCardTextureBase,
  norm3,
  tintBasePixels,
  valueNoise3,
  type TubeBuilder,
  type TubePoint,
} from './procedural';
export {
  ROCK_DEFAULT_PARAMS,
  ROCK_PARAM_SPECS,
  buildRockComponent,
  clearRockGeometryCache,
  resolveRockParams,
  rockComponent,
  type RockParams,
} from './rock';
export {
  BUSH_DEFAULT_PARAMS,
  BUSH_PARAM_SPECS,
  buildBushComponent,
  bushComponent,
  clearBushGeometryCache,
  resolveBushParams,
  type BushParams,
} from './bush';
export {
  GRASS_DEFAULT_PARAMS,
  GRASS_PARAM_SPECS,
  buildGrassComponent,
  clearGrassGeometryCache,
  grassComponent,
  resolveGrassParams,
  type GrassParams,
} from './grass';
export {
  COMPONENT_ASSET_MANIFEST_FORMAT,
  COMPONENT_ASSET_MANIFEST_VERSION,
  bakeComponentAssets,
  fnv1aHex,
  loadPrebakedTemplates,
  serializeComponentAssetManifest,
  type BakeComponentAssetsOptions,
  type BakedComponentAsset,
  type ComponentAssetFileReader,
  type ComponentAssetManifest,
  type ComponentAssetVariantEntry,
  type ComponentBakeRequest,
  type ComponentTemplateEntry,
} from './assets';
export * from './import/index';
