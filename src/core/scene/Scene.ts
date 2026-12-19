import type { Geometry } from '../buffer/Geometry';
import type { Texture } from '../gpu/Texture';
import { InstancedMesh } from './InstancedMesh';
import { Mesh } from './Mesh';
import { AmbientLight, DirectionalLight, PointLight, SpotLight } from './Light';
import type { Fog } from './Fog';
import { Object3D } from './Object3D';

export type SceneObject = Object3D | AmbientLight | DirectionalLight | PointLight | SpotLight;
export type SceneLight = AmbientLight | DirectionalLight | PointLight | SpotLight;

function isLight(object: SceneObject): object is SceneLight {
  return (
    object instanceof AmbientLight ||
    object instanceof DirectionalLight ||
    object instanceof PointLight ||
    object instanceof SpotLight
  );
}

export class Scene extends Object3D {
  readonly lights: SceneLight[] = [];
  /** Scene fog applied to fog-enabled materials; `null` disables fog. */
  fog: Fog | null = null;

  override add<T extends SceneObject>(object: T): T {
    if (isLight(object)) {
      this.lights.push(object);
    } else {
      super.add(object as unknown as Object3D);
    }
    return object;
  }

  override remove(object: SceneObject): boolean {
    if (isLight(object)) {
      const index = this.lights.indexOf(object);
      if (index === -1) return false;
      this.lights.splice(index, 1);
      return true;
    }
    const node = object as Object3D;
    if (node.parent !== (this as Object3D)) return false;
    return super.remove(node);
  }

  /**
   * Releases GPU resources owned by the scene tree and empties the scene:
   * every unique mesh geometry (vertex/index buffers), instanced mesh
   * instance buffers, and every texture referenced by a material's `map` /
   * `normalMap`. Shared resources are destroyed once. Materials hold no GPU
   * resources themselves; renderer-side uniform buffers are freed by
   * `Renderer.destroy()` / `WebGLRenderer.destroy()`.
   */
  destroy(): void {
    const geometries = new Set<Geometry>();
    const textures = new Set<Texture>();
    this.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      geometries.add(object.geometry);
      if (object instanceof InstancedMesh) object.destroy();
      const { material } = object;
      if (material.map) textures.add(material.map);
      if (material.normalMap) textures.add(material.normalMap);
    });
    for (const geometry of geometries) geometry.destroy();
    for (const texture of textures) texture.destroy();
    for (const child of [...this.children]) this.remove(child);
    this.lights.length = 0;
  }
}
