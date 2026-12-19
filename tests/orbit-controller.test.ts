import { describe, expect, it } from 'vitest';
import { OrbitController } from '../src/core/camera/OrbitController';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';

class FakeElement {
  style: Record<string, string> = {};
  clientWidth = 800;
  clientHeight = 600;
  private readonly listeners = new Map<string, Set<(event: any) => void>>();

  addEventListener(type: string, listener: (event: any) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: any) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  setPointerCapture(): void {}

  releasePointerCapture(): void {}

  hasPointerCapture(): boolean {
    return false;
  }

  listenerCount(): number {
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }

  dispatch(type: string, event: Record<string, unknown> = {}): void {
    const full = { preventDefault() {}, pointerId: 1, button: 0, shiftKey: false, ...event };
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(full);
  }
}

function setup(options = {}) {
  const camera = new PerspectiveCamera({ position: [0, 0, 5] });
  const element = new FakeElement();
  const controller = new OrbitController(camera, element as unknown as HTMLElement, options);
  return { camera, element, controller };
}

describe('OrbitController', () => {
  it('keeps the camera position when it already matches the orbit state', () => {
    const { camera, controller } = setup();
    expect(camera.position.distanceTo(camera.target)).toBeCloseTo(5);
    controller.update();
    expect(camera.position.x).toBeCloseTo(0);
    expect(camera.position.y).toBeCloseTo(0);
    expect(camera.position.z).toBeCloseTo(5);
  });

  it('orbits around the target on left-drag while preserving distance', () => {
    const { camera, element } = setup();

    element.dispatch('pointerdown', { clientX: 0, clientY: 0 });
    element.dispatch('pointermove', { clientX: 100, clientY: 0 });
    element.dispatch('pointerup', { clientX: 100, clientY: 0 });

    // Dragging right moves the camera to the left (-X) side, same radius, same height.
    expect(camera.position.x).toBeLessThan(0);
    expect(camera.position.y).toBeCloseTo(0);
    expect(camera.position.distanceTo(camera.target)).toBeCloseTo(5);
  });

  it('ignores pointer moves that are not part of an active drag', () => {
    const { camera, element } = setup();
    element.dispatch('pointermove', { clientX: 200, clientY: 80 });
    expect(camera.position.x).toBeCloseTo(0);
    expect(camera.position.z).toBeCloseTo(5);
  });

  it('zooms in and out on wheel and respects distance limits', () => {
    const { camera, element } = setup({ minDistance: 1, maxDistance: 8 });

    element.dispatch('wheel', { deltaY: 100 });
    expect(camera.position.distanceTo(camera.target)).toBeCloseTo(5 * Math.exp(0.1));

    element.dispatch('wheel', { deltaY: -200 });
    expect(camera.position.distanceTo(camera.target)).toBeCloseTo(5 * Math.exp(-0.1));

    for (let i = 0; i < 50; i++) element.dispatch('wheel', { deltaY: 100 });
    expect(camera.position.distanceTo(camera.target)).toBeCloseTo(8);
    for (let i = 0; i < 50; i++) element.dispatch('wheel', { deltaY: -100 });
    expect(camera.position.distanceTo(camera.target)).toBeCloseTo(1);
  });

  it('pans target and camera together on right-drag', () => {
    const { camera, element } = setup();
    const offsetBefore = camera.position.clone().sub(camera.target);

    element.dispatch('pointerdown', { button: 2, clientX: 0, clientY: 0 });
    element.dispatch('pointermove', { button: 2, clientX: 50, clientY: 0 });
    element.dispatch('pointerup', { button: 2, clientX: 50, clientY: 0 });

    // Dragging right shifts the view left, camera and target move together, offset is unchanged.
    expect(camera.target.x).toBeLessThan(0);
    const offsetAfter = camera.position.clone().sub(camera.target);
    expect(offsetAfter.x).toBeCloseTo(offsetBefore.x);
    expect(offsetAfter.y).toBeCloseTo(offsetBefore.y);
    expect(offsetAfter.z).toBeCloseTo(offsetBefore.z);
  });

  it('pans on Shift + left-drag', () => {
    const { camera, element } = setup();
    element.dispatch('pointerdown', { shiftKey: true, button: 0, clientX: 0, clientY: 0 });
    element.dispatch('pointermove', { shiftKey: true, button: 0, clientX: 0, clientY: 40 });
    expect(camera.target.y).toBeGreaterThan(0);
  });

  it('clamps the polar angle so the camera never flips over the poles', () => {
    const { camera, element } = setup();
    element.dispatch('pointerdown', { clientX: 0, clientY: 0 });
    element.dispatch('pointermove', { clientX: 0, clientY: -100000 });
    element.dispatch('pointerup', { clientX: 0, clientY: -100000 });
    // Dragged far past the pole: the camera stops just short of straight below the target.
    expect(camera.position.y).toBeLessThan(0);
    expect(camera.position.y).toBeCloseTo(-5 * Math.cos(0.01), 4);
    expect(camera.position.length()).toBeCloseTo(5);
  });

  it('ignores pointer drags while disabled but keeps wheel zoom active', () => {
    const { camera, element, controller } = setup();
    controller.enabled = false;
    element.dispatch('pointerdown', { clientX: 0, clientY: 0 });
    element.dispatch('pointermove', { clientX: 100, clientY: 60 });
    expect(camera.position.x).toBeCloseTo(0);
    expect(camera.position.y).toBeCloseTo(0);
    expect(camera.position.z).toBeCloseTo(5);

    element.dispatch('wheel', { deltaY: 100 });
    expect(camera.position.distanceTo(camera.target)).toBeGreaterThan(5);

    controller.enabled = true;
    const before = camera.position.clone();
    element.dispatch('pointerdown', { clientX: 0, clientY: 0 });
    element.dispatch('pointermove', { clientX: 100, clientY: 0 });
    expect(camera.position.x).not.toBeCloseTo(before.x, 2);
  });

  it('honors the enabled option', () => {
    const { camera, element } = setup({ enabled: false });
    element.dispatch('pointerdown', { clientX: 0, clientY: 0 });
    element.dispatch('pointermove', { clientX: 100, clientY: 0 });
    expect(camera.position.x).toBeCloseTo(0);
    expect(camera.position.z).toBeCloseTo(5);
  });

  it('removes all listeners on dispose', () => {
    const { element, controller } = setup();
    expect(element.listenerCount()).toBe(7);
    controller.dispose();
    expect(element.listenerCount()).toBe(0);
  });
});
