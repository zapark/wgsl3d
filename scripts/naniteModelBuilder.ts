// Thin offline wrapper: the tree generator lives in src/components/tree so the
// baked tree.wgnm and the runtime component template share one implementation.
export { leafTexturePixels, treeLeafMask } from '../src/components/tree/textures';
export { buildTreeModel } from '../src/components/tree/template';
export type { TreeModelResult } from '../src/components/tree/template';
