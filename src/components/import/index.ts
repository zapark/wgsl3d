// External model import: OBJ / glTF / GLB -> ImportedMesh -> component template / .wgnm model.
export { finalizeImportedMesh, normalizeNormals } from './mesh';
export type { ImportedMesh, ImportedMeshMeta, ImportedMeshStats } from './mesh';
export { parseObjMesh } from './obj';
export type { ObjParseOptions } from './obj';
export { convertGltfToMesh } from './gltf';
export type { GltfImportOptions } from './gltf';
export {
  IMPORTED_COMPONENT_PARAM_SPECS,
  IMPORTED_DEFAULT_COLOR,
  IMPORTED_DEFAULT_LEAF_COLOR,
  buildImportedComponent,
  buildImportedModel,
  createImportedComponentTemplate,
  importedParamSpecs,
} from './component';
export type {
  ImportedComponentOptions,
  ImportedComponentParams,
  ImportedModelOptions,
  ImportedModelResult,
} from './component';
