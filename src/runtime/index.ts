// Application runtime public surface.
export {
  AutoQualityController,
  type AutoQualityDecision,
  type AutoQualityOptions,
  type AutoQualityState,
} from './quality';
export {
  CPU_FALLBACK_ERROR_PER_PIXEL,
  CPU_FALLBACK_MIN_ERROR,
  averageTextureColor,
  buildCpuCutGeometry,
  cpuErrorForThreshold,
  type CpuCutGeometry,
} from './cpuFallback';
export {
  BUILTIN_COMPONENT_TEMPLATES,
  createDefaultComponentLibrary,
  type CreateDefaultComponentLibraryOptions,
} from './library';
export {
  SCENE_TEMPLATE_IDS,
  SCENE_TEMPLATE_INFO,
  createSceneTemplate,
  type SceneTemplateId,
  type SceneTemplateInfo,
  type SceneTemplateOptions,
  type SceneTemplateResult,
  type SceneTemplateStats,
} from './sceneTemplates';
export {
  mountComponentViewer,
  type ComponentViewer,
  type ComponentViewerOptions,
  type ComponentViewerStats,
} from './viewer';
export {
  STATIC_VIEWER_CANVAS_ID,
  STATIC_VIEWER_STATUS_ID,
  exportStaticViewerHtml,
  type StaticViewerExportOptions,
} from './staticExport';
