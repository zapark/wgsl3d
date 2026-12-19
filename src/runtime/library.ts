// Default component library shared by the runtime viewer and scene templates.
import { bushComponent } from '../components/bush';
import { grassComponent } from '../components/grass';
import { ComponentLibrary, type ComponentLibraryOptions } from '../components/library';
import { rockComponent } from '../components/rock';
import { treeComponent } from '../components/tree/template';
import type { ComponentTemplate } from '../components/types';

/** Built-in procedural component templates registered in every default runtime library. */
export const BUILTIN_COMPONENT_TEMPLATES: readonly ComponentTemplate<object>[] = [
  treeComponent,
  rockComponent,
  bushComponent,
  grassComponent,
];

export interface CreateDefaultComponentLibraryOptions extends ComponentLibraryOptions {
  /** Templates to register instead of (or in addition to) the built-ins. */
  templates?: readonly ComponentTemplate<object>[];
}

/**
 * Creates a `ComponentLibrary` pre-registered with the built-in tree, rock,
 * bush and grass templates. Custom `templates` are registered alongside them
 * unless they reuse an id, in which case the custom template wins.
 */
export function createDefaultComponentLibrary(
  options: CreateDefaultComponentLibraryOptions = {},
): ComponentLibrary {
  const { templates, ...libraryOptions } = options;
  const library = new ComponentLibrary(libraryOptions);
  const custom = templates ?? [];
  const customIds = new Set(custom.map((template) => template.id));
  for (const template of custom) library.register(template);
  for (const template of BUILTIN_COMPONENT_TEMPLATES) {
    if (!customIds.has(template.id)) library.register(template);
  }
  return library;
}
