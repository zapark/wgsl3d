import { describe, expect, it } from 'vitest';
import {
  AutoQualityController,
  CPU_FALLBACK_ERROR_PER_PIXEL,
  CPU_FALLBACK_MIN_ERROR,
  SCENE_DOCUMENT_VERSION,
  SCENE_TEMPLATE_IDS,
  SCENE_TEMPLATE_INFO,
  STATIC_VIEWER_CANVAS_ID,
  STATIC_VIEWER_STATUS_ID,
  averageTextureColor,
  buildCpuCutGeometry,
  cpuErrorForThreshold,
  createDefaultComponentLibrary,
  createSceneTemplate,
  dagCut,
  deserializeScene,
  exportStaticViewerHtml,
  rockComponent,
  treeComponent,
  type ComponentTemplate,
  type SceneDocument,
  type SceneTemplateId,
} from '../src/index';

function feed(controller: AutoQualityController, frames: number, deltaMs: number) {
  const decisions = [];
  for (let i = 0; i < frames; i++) {
    const decision = controller.addSample(deltaMs);
    if (decision) decisions.push(decision);
  }
  return decisions;
}

describe('AutoQualityController', () => {
  it('stays steady inside the frame budget', () => {
    const controller = new AutoQualityController({
      targetFps: 60,
      initialTau: 1,
      initialRenderScale: 1,
      sampleFrames: 4,
    });
    expect(controller.qualityState).toBe('idle');
    expect(controller.budgetMs).toBeCloseTo(1000 / 60, 10);
    const decisions = feed(controller, 8, 10);
    expect(decisions).toEqual([]);
    expect(controller.qualityState).toBe('steady');
    expect(controller.adjustments).toBe(0);
    expect(controller.averageMs).toBeCloseTo(10, 10);
    expect(controller.fps).toBeCloseTo(100, 10);
    expect(controller.tau).toBe(1);
    expect(controller.renderScale).toBe(1);
  });

  it('degrades tau first, then render scale, and clamps at the limits', () => {
    const controller = new AutoQualityController({
      targetFps: 60,
      initialTau: 1,
      minTau: 1,
      maxTau: 2,
      tauStep: 1.35,
      initialRenderScale: 1,
      minRenderScale: 0.5,
      renderScaleStep: 0.85,
      sampleFrames: 1,
      cooldownWindows: 0,
    });
    const changes: string[] = [];
    const decisions = [];
    for (let i = 0; i < 12; i++) {
      const decision = controller.addSample(40);
      if (!decision) break;
      decisions.push(decision);
      changes.push(`${decision.action}:${decision.changed}`);
    }
    expect(changes.slice(0, 3)).toEqual(['degrade:tau', 'degrade:tau', 'degrade:tau']);
    expect(decisions[0].tau).toBeCloseTo(1.35, 10);
    expect(decisions[1].tau).toBeCloseTo(1.35 * 1.35, 10);
    expect(decisions[2].tau).toBe(2);
    expect(decisions[3].changed).toBe('renderScale');
    expect(decisions[3].tau).toBe(2);
    expect(decisions[3].renderScale).toBeCloseTo(0.85, 10);
    expect(controller.renderScale).toBe(0.5);
    expect(controller.tau).toBe(2);
    expect(changes.slice(3).every((entry) => entry === 'degrade:renderScale')).toBe(true);
    expect(controller.addSample(40)).toBeNull();
    expect(controller.qualityState).toBe('steady');
    expect(controller.addSample(40)).toBeNull();
    expect(controller.adjustments).toBe(decisions.length);
    for (const decision of decisions) {
      expect(decision.averageMs).toBeCloseTo(40, 10);
      expect(decision.fps).toBeCloseTo(25, 10);
    }
  });

  it('recovers render scale first, then tau, and clamps at the limits', () => {
    const controller = new AutoQualityController({
      targetFps: 60,
      initialTau: 8,
      minTau: 1,
      maxTau: 8,
      tauStep: 1.35,
      initialRenderScale: 0.5,
      minRenderScale: 0.5,
      renderScaleStep: 0.85,
      sampleFrames: 1,
      cooldownWindows: 0,
    });
    const decisions = [];
    for (let i = 0; i < 40; i++) {
      const decision = controller.addSample(1);
      if (!decision) break;
      decisions.push(decision);
    }
    const firstTau = decisions.findIndex((decision) => decision.changed === 'tau');
    expect(firstTau).toBeGreaterThan(2);
    expect(
      decisions.slice(0, firstTau).every((decision) => decision.action === 'recover' && decision.changed === 'renderScale'),
    ).toBe(true);
    expect(
      decisions.slice(firstTau).every((decision) => decision.action === 'recover' && decision.changed === 'tau'),
    ).toBe(true);
    expect(controller.renderScale).toBe(1);
    expect(controller.tau).toBe(1);
    expect(controller.addSample(1)).toBeNull();
    expect(controller.qualityState).toBe('steady');

    const tauController = new AutoQualityController({
      targetFps: 60,
      initialTau: 8,
      initialRenderScale: 1,
      sampleFrames: 1,
      cooldownWindows: 0,
    });
    const first = tauController.addSample(1);
    expect(first).not.toBeNull();
    expect(first?.action).toBe('recover');
    expect(first?.changed).toBe('tau');
    expect(first?.tau).toBeCloseTo(8 / 1.35, 10);
    expect(tauController.renderScale).toBe(1);
    const overload = tauController.addSample(1000);
    expect(overload?.action).toBe('degrade');
    expect(overload?.changed).toBe('tau');
    expect(overload?.tau).toBe(8);
  });

  it('honours cooldown windows and hysteresis bands', () => {
    const controller = new AutoQualityController({
      targetFps: 100,
      sampleFrames: 2,
      cooldownWindows: 2,
      degradeRatio: 1.15,
      recoverRatio: 0.75,
    });
    // 9.5 ms is inside the hysteresis band (7.5..11.5 ms): no adjustments.
    expect(feed(controller, 10, 9.5)).toEqual([]);
    expect(controller.qualityState).toBe('steady');
    expect(controller.adjustments).toBe(0);

    // 12 ms exceeds 11.5 ms: degrade, then two windows cool down.
    expect(feed(controller, 2, 12)).toHaveLength(1);
    expect(controller.qualityState).toBe('degrade');
    expect(feed(controller, 2, 12)).toEqual([]);
    expect(feed(controller, 2, 12)).toEqual([]);
    expect(feed(controller, 2, 12)).toHaveLength(1);
    expect(controller.adjustments).toBe(2);

    // 6 ms is below 7.5 ms: recover after the cooldown windows.
    expect(feed(controller, 2, 6)).toEqual([]);
    expect(feed(controller, 2, 6)).toEqual([]);
    const recovered = feed(controller, 2, 6);
    expect(recovered).toHaveLength(1);
    expect(recovered[0].action).toBe('recover');
    expect(controller.qualityState).toBe('recover');
  });

  it('supports enable/disable, manual overrides, target fps and reset', () => {
    const controller = new AutoQualityController({ sampleFrames: 2, targetFps: 60 });
    controller.setTau(4);
    expect(controller.tau).toBe(4);
    controller.setRenderScale(0.7);
    expect(controller.renderScale).toBe(0.7);
    controller.setTau(100);
    expect(controller.tau).toBe(8);
    controller.setTau(0.1);
    expect(controller.tau).toBe(1);
    controller.setRenderScale(10);
    expect(controller.renderScale).toBe(1);

    controller.setEnabled(false);
    expect(controller.enabled).toBe(false);
    expect(controller.qualityState).toBe('idle');
    expect(feed(controller, 10, 100)).toEqual([]);
    expect(controller.adjustments).toBe(0);
    expect(controller.setEnabled(true)).toBeUndefined();
    expect(controller.enabled).toBe(true);

    controller.setTargetFps(30);
    expect(controller.targetFps).toBe(30);
    expect(controller.budgetMs).toBeCloseTo(1000 / 30, 10);

    controller.setTau(3);
    controller.setRenderScale(0.8);
    const burst = feed(controller, 2, 200);
    expect(burst).toHaveLength(1);
    controller.reset();
    expect(controller.tau).toBe(2);
    expect(controller.renderScale).toBe(1);
    expect(controller.qualityState).toBe('idle');
    expect(controller.adjustments).toBe(0);
    expect(controller.averageMs).toBe(0);
    expect(controller.fps).toBe(0);
  });

  it('rejects invalid options and samples with English errors', () => {
    expect(() => new AutoQualityController({ targetFps: 0 })).toThrow(/\[wgsl-engine\] AutoQuality targetFps/);
    expect(() => new AutoQualityController({ minTau: 0 })).toThrow(/AutoQuality minTau/);
    expect(() => new AutoQualityController({ minTau: 4, maxTau: 2 })).toThrow(/AutoQuality maxTau/);
    expect(() => new AutoQualityController({ tauStep: 1 })).toThrow(/AutoQuality tauStep/);
    expect(() => new AutoQualityController({ renderScaleStep: 1 })).toThrow(/AutoQuality renderScaleStep/);
    expect(() => new AutoQualityController({ minRenderScale: 0.8, maxRenderScale: 0.5 })).toThrow(
      /AutoQuality minRenderScale/,
    );
    expect(() => new AutoQualityController({ maxRenderScale: 2 })).toThrow(/AutoQuality maxRenderScale/);
    expect(() => new AutoQualityController({ sampleFrames: 0 })).toThrow(/AutoQuality sampleFrames/);
    expect(() => new AutoQualityController({ cooldownWindows: -1 })).toThrow(/AutoQuality cooldownWindows/);
    expect(() => new AutoQualityController({ degradeRatio: 1 })).toThrow(/AutoQuality degradeRatio/);
    expect(() => new AutoQualityController({ recoverRatio: 1 })).toThrow(/AutoQuality recoverRatio/);
    expect(() => new AutoQualityController({ initialTau: Number.NaN })).toThrow(/AutoQuality initialTau/);
    const controller = new AutoQualityController();
    expect(() => controller.addSample(Number.NaN)).toThrow(/AutoQuality sample/);
    expect(() => controller.addSample(-1)).toThrow(/AutoQuality sample/);
    expect(() => controller.setTau(0)).toThrow(/AutoQuality tau/);
    expect(() => controller.setRenderScale(-0.5)).toThrow(/AutoQuality renderScale/);
    expect(() => controller.setTargetFps(0)).toThrow(/AutoQuality targetFps/);
  });
});

describe('CPU fallback geometry', () => {
  it('maps pixel thresholds to DAG errors and validates', () => {
    expect(CPU_FALLBACK_ERROR_PER_PIXEL).toBe(0.035);
    expect(CPU_FALLBACK_MIN_ERROR).toBe(0.002);
    expect(cpuErrorForThreshold(2)).toBeCloseTo(0.07, 10);
    expect(cpuErrorForThreshold(0)).toBe(0.002);
    expect(() => cpuErrorForThreshold(Number.NaN)).toThrow(/CPU fallback threshold/);
    expect(() => cpuErrorForThreshold(-1)).toThrow(/CPU fallback threshold/);
  });

  it('averages textures plainly and with alpha weighting', () => {
    const texture = new Uint8Array([
      255, 0, 0, 255,
      0, 0, 255, 0,
      0, 255, 0, 255,
      255, 255, 255, 128,
    ]);
    const plain = averageTextureColor(texture, 2, false);
    expect(plain[0]).toBeCloseTo((255 + 0 + 0 + 255) / 4 / 255, 5);
    expect(plain[1]).toBeCloseTo((0 + 0 + 255 + 255) / 4 / 255, 5);
    expect(plain[2]).toBeCloseTo((0 + 255 + 0 + 255) / 4 / 255, 5);
    const weighted = averageTextureColor(texture, 2, true);
    const weight = 1 + 1 + 128 / 255;
    expect(weighted[0]).toBeCloseTo((255 * 1 + 0 + 0 + 255 * (128 / 255)) / weight / 255, 5);
    expect(weighted[1]).toBeCloseTo((0 + 0 + 255 * 1 + 255 * (128 / 255)) / weight / 255, 5);
    expect(weighted[2]).toBeCloseTo((0 + 0 + 0 + 255 * (128 / 255)) / weight / 255, 5);
    expect(averageTextureColor(new Uint8Array(16), 2, true)).toEqual([0.7, 0.7, 0.7]);
    expect(() => averageTextureColor(texture, 0, false)).toThrow(/averageTextureColor size/);
    expect(() => averageTextureColor(texture, 4, false)).toThrow(/averageTextureColor texture/);
  });

  it('builds deterministic cut geometry matching dagCut statistics', () => {
    const library = createDefaultComponentLibrary();
    const result = library.build('rock', {
      seed: 3,
      color: '#a8a49c',
      detail: 1,
      width: 0.8,
      height: 0.6,
      roughness: 0.3,
      flatten: 0.4,
    });
    const bark: [number, number, number] = [0.42, 0.3, 0.22];
    const leaf: [number, number, number] = [0.25, 0.6, 0.2];
    const error = 0.5;
    const cut = buildCpuCutGeometry(null, result.dag, error, bark, leaf);
    const reference = dagCut(result.dag, error);
    let barkClusters = 0;
    let leafClusters = 0;
    let barkTris = 0;
    let leafTris = 0;
    for (let c = 0; c < result.dag.meta.length / 4; c++) {
      const own = result.dag.rec[c * 16 + 12];
      const parent = result.dag.rec[c * 16 + 13];
      if (!(own <= error && parent > error)) continue;
      const tris = result.dag.meta[c * 4 + 1];
      if (result.dag.meta[c * 4 + 3] === 0) {
        barkClusters++;
        barkTris += tris;
      } else {
        leafClusters++;
        leafTris += tris;
      }
    }
    expect(cut.barkClusters).toBe(barkClusters);
    expect(cut.leafClusters).toBe(leafClusters);
    expect(cut.barkTris).toBe(barkTris);
    expect(cut.leafTris).toBe(leafTris);
    expect(cut.clusters).toBe(barkClusters + leafClusters);
    expect(cut.triangles).toBe(barkTris + leafTris);
    expect(cut.geometry.vertices.length % 11).toBe(0);
    expect(cut.geometry.vertexCount).toBe(cut.geometry.vertices.length / 11);
    expect(cut.geometry.indices.length).toBe(cut.triangles * 3);
    expect(cut.geometry.indices.length).toBe((reference.bark.idx.length + reference.leaves.idx.length));
    expect(cut.triangles).toBeGreaterThan(0);

    const isColor = (offset: number, expected: readonly [number, number, number]): boolean =>
      Math.abs(cut.geometry.vertices[offset] - expected[0]) < 1e-6 &&
      Math.abs(cut.geometry.vertices[offset + 1] - expected[1]) < 1e-6 &&
      Math.abs(cut.geometry.vertices[offset + 2] - expected[2]) < 1e-6;
    let barkVertices = 0;
    let leafVertices = 0;
    for (let v = 0; v < cut.geometry.vertexCount; v++) {
      const base = v * 11;
      if (isColor(base + 6, bark)) barkVertices++;
      else if (isColor(base + 6, leaf)) leafVertices++;
      else throw new Error(`Unexpected vertex color at vertex ${v}.`);
    }
    expect(barkVertices).toBeGreaterThan(0);

    const again = buildCpuCutGeometry(null, result.dag, error, bark, leaf);
    expect(Array.from(again.geometry.vertices)).toEqual(Array.from(cut.geometry.vertices));
    expect(Array.from(again.geometry.indices)).toEqual(Array.from(cut.geometry.indices));
    expect(again.triangles).toBe(cut.triangles);

    const coarse = buildCpuCutGeometry(null, result.dag, 1000, bark, leaf);
    expect(coarse.triangles).toBeGreaterThan(0);
    expect(coarse.triangles).toBeLessThanOrEqual(cut.triangles);

    expect(() => buildCpuCutGeometry(null, result.dag, Number.NaN, bark, leaf)).toThrow(
      /buildCpuCutGeometry error/,
    );
    expect(() => buildCpuCutGeometry(null, result.dag, 0.1, [Number.NaN, 0, 0], leaf)).toThrow(
      /buildCpuCutGeometry bark color/,
    );
    expect(() => buildCpuCutGeometry(null, result.dag, 0.1, bark, [0, 0, Number.POSITIVE_INFINITY])).toThrow(
      /buildCpuCutGeometry leaf color/,
    );
  });
});

describe('scene templates', () => {
  const expectedCounts: Record<SceneTemplateId, { instances: number; variants: number; templates: number }> = {
    grove: { instances: 76, variants: 5, templates: 4 },
    forest: { instances: 1650, variants: 9, templates: 4 },
    meadow: { instances: 502, variants: 8, templates: 4 },
  };

  it('lists template ids and matching metadata', () => {
    expect(SCENE_TEMPLATE_IDS).toEqual(['grove', 'forest', 'meadow']);
    for (const id of SCENE_TEMPLATE_IDS) {
      const info = SCENE_TEMPLATE_INFO[id];
      expect(info.id).toBe(id);
      expect(info.name.length).toBeGreaterThan(0);
      expect(info.description.length).toBeGreaterThan(0);
      expect(info.instances).toBe(expectedCounts[id].instances);
      expect(info.variants).toBe(expectedCounts[id].variants);
      expect(info.templates).toHaveLength(expectedCounts[id].templates);
    }
  });

  it('generates valid deterministic v2 documents for every template', () => {
    const library = createDefaultComponentLibrary();
    for (const id of SCENE_TEMPLATE_IDS) {
      const template = createSceneTemplate(id);
      const document = template.document;
      expect(document.version).toBe(SCENE_DOCUMENT_VERSION);
      expect(template.id).toBe(id);
      expect(template.name).toBe(SCENE_TEMPLATE_INFO[id].name);
      expect(template.stats.instances).toBe(expectedCounts[id].instances);
      expect(template.stats.variants).toBe(expectedCounts[id].variants);
      expect(template.stats.templates).toBe(expectedCounts[id].templates);
      expect(template.stats.terrainColumns).toBe(SCENE_TEMPLATE_INFO[id].terrain.columns);
      expect(template.stats.terrainWidth).toBe(SCENE_TEMPLATE_INFO[id].terrain.width);
      expect(document.components ?? []).toHaveLength(expectedCounts[id].instances);

      expect(document.lights.map((light) => light.type).sort()).toEqual(['ambient', 'directional', 'directional']);
      const shadowed = document.lights.filter((light) => light.type === 'directional' && light.castShadow);
      expect(shadowed).toHaveLength(1);
      if (shadowed[0]?.type === 'directional') expect(shadowed[0].shadowMapSize).toBe(2048);
      expect(document.fog?.mode).toBe('linear');
      expect(document.camera).not.toBeNull();
      expect(document.camera?.position).toEqual(template.camera.position);
      expect(document.camera?.target).toEqual(template.camera.target);
      expect(document.camera?.fov).toBe(template.camera.fov);
      expect(document.nodes).toHaveLength(1);
      expect(document.nodes[0].type).toBe('terrain');
      if (document.nodes[0].type === 'terrain') {
        expect(document.nodes[0].terrain.columns).toBe(SCENE_TEMPLATE_INFO[id].terrain.columns);
        expect(document.nodes[0].terrain.width).toBe(SCENE_TEMPLATE_INFO[id].terrain.width);
        expect(document.nodes[0].terrain.rows).toBe(SCENE_TEMPLATE_INFO[id].terrain.columns);
      }

      const seenIds = new Set<string>();
      const variantKeys = new Set<string>();
      const templateIds = new Set<string>();
      for (const component of document.components ?? []) {
        expect(seenIds.has(component.id)).toBe(false);
        seenIds.add(component.id);
        templateIds.add(component.templateId);
        variantKeys.add(`${component.templateId}#${JSON.stringify(component.params ?? {})}`);
        const registered = library.get(component.templateId);
        expect(registered).toBeDefined();
        if (!registered) continue;
        expect(component.templateVersion).toBe(registered.version);
        expect(Number.isFinite(component.position[0])).toBe(true);
        expect(Number.isFinite(component.position[1])).toBe(true);
        expect(Number.isFinite(component.position[2])).toBe(true);
        expect(Number.isFinite(component.rotationY)).toBe(true);
        expect(component.scale).toBeGreaterThan(0);
        if (component.tint) {
          for (const channel of component.tint) expect(Number.isFinite(channel)).toBe(true);
        }
        const allowedKeys = new Set(registered.params.map((spec) => spec.key));
        for (const key of Object.keys(component.params ?? {})) {
          expect(allowedKeys.has(key)).toBe(true);
        }
      }
      expect(templateIds.size).toBe(expectedCounts[id].templates);
      expect(variantKeys.size).toBe(expectedCounts[id].variants);

      const repeat = createSceneTemplate(id);
      expect(JSON.stringify(repeat.document)).toBe(JSON.stringify(document));
    }
  });

  it('snaps component instances to the serialized terrain height', () => {
    const template = createSceneTemplate('grove');
    const deserialized = deserializeScene(template.document, { device: null });
    try {
      expect(deserialized.components).toHaveLength(expectedCounts.grove.instances);
      expect(deserialized.terrains).toHaveLength(1);
      expect(deserialized.lights).toHaveLength(3);
      expect(deserialized.fog).not.toBeNull();
      expect(deserialized.fog?.mode).toBe('linear');
      expect(deserialized.camera?.position).toEqual(template.camera.position);
      const terrain = deserialized.terrains[0];
      for (const component of deserialized.components) {
        const height = terrain.getWorldHeightAt(component.position[0], component.position[2]);
        expect(Math.abs(component.position[1] - height)).toBeLessThan(1e-4);
      }
    } finally {
      for (const terrain of deserialized.terrains) terrain.destroy();
    }
  });

  it('changes layout when seeded and rejects unknown templates or invalid seeds', () => {
    const base = createSceneTemplate('meadow');
    const seeded = createSceneTemplate('meadow', { seed: 7 });
    expect(seeded.stats.instances).toBe(base.stats.instances);
    expect(seeded.stats.variants).toBe(base.stats.variants);
    const basePositions = (base.document.components ?? []).map((component) => component.position.join(','));
    const seededPositions = (seeded.document.components ?? []).map((component) => component.position.join(','));
    expect(seededPositions).not.toEqual(basePositions);
    expect(JSON.stringify(createSceneTemplate('meadow', { seed: 7 }).document)).toBe(
      JSON.stringify(seeded.document),
    );
    expect(() => createSceneTemplate('desert' as SceneTemplateId)).toThrow(/Unknown scene template 'desert'/);
    expect(() => createSceneTemplate('grove', { seed: 1.5 })).toThrow(/Scene template seed/);
    expect(() => createSceneTemplate('grove', { seed: Number.NaN })).toThrow(/Scene template seed/);
  });
});

describe('static viewer export', () => {
  function extractEmbedded(html: string): { document: SceneDocument; options: Record<string, unknown> } {
    const documentMatch = /const sceneDocument = (.*);\nconst viewerOptions = (.*);\n/.exec(html);
    expect(documentMatch).not.toBeNull();
    return {
      document: JSON.parse(documentMatch![1]) as SceneDocument,
      options: JSON.parse(documentMatch![2]) as Record<string, unknown>,
    };
  }

  it('embeds the scene document and options with defaults', () => {
    const template = createSceneTemplate('grove');
    const html = exportStaticViewerHtml({ document: template.document });
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<title>wgsl-engine 场景查看器</title>');
    expect(html).toContain(`id="${STATIC_VIEWER_CANVAS_ID}"`);
    expect(html).toContain(`id="${STATIC_VIEWER_STATUS_ID}"`);
    expect(html).toContain('window.__wgslViewer = viewer;');
    expect(html).toContain('window.__wgslViewerReady = false');
    expect(html).toContain('window.__wgslViewerReady = true');
    expect(html).toContain('mountComponentViewer');
    const embedded = extractEmbedded(html);
    expect(embedded.document).toEqual(JSON.parse(JSON.stringify(template.document)));
    expect(embedded.options).toEqual({
      libraryUrl: './wgsl-engine.js',
      autoOrbit: false,
      autoQuality: true,
      errorThreshold: 2,
      textureSize: 64,
      shadow: true,
      backgroundColor: [0.76, 0.85, 0.88],
      targetFps: 60,
    });
  });

  it('writes custom title, script URL and switches', () => {
    const template = createSceneTemplate('grove');
    const html = exportStaticViewerHtml({
      document: template.document,
      title: '森林 <预览> & "测试"',
      libraryUrl: 'https://example.test/runtime/index.js',
      autoOrbit: true,
      autoQuality: false,
      errorThreshold: 3.5,
      textureSize: 32,
      shadow: false,
      backgroundColor: [0.1, 0.2, 0.3],
      targetFps: 45,
    });
    expect(html).toContain('<title>森林 &lt;预览&gt; &amp; &quot;测试&quot;</title>');
    const { document, options } = extractEmbedded(html);
    expect(document.version).toBe(SCENE_DOCUMENT_VERSION);
    expect(options).toEqual({
      libraryUrl: 'https://example.test/runtime/index.js',
      autoOrbit: true,
      autoQuality: false,
      errorThreshold: 3.5,
      textureSize: 32,
      shadow: false,
      backgroundColor: [0.1, 0.2, 0.3],
      targetFps: 45,
    });
  });

  it('escapes < and </script> inside the embedded JSON', () => {
    const template = createSceneTemplate('grove');
    const payload = '</script><script>globalThis.__pwned = true</script>';
    const document: SceneDocument = {
      ...template.document,
      components: (template.document.components ?? []).map((component, index) =>
        index === 0 ? { ...component, name: payload } : component,
      ),
    };
    const html = exportStaticViewerHtml({ document, title: payload });
    expect(html).not.toContain('</script><script>globalThis');
    expect(html.split('</script>')).toHaveLength(2);
    expect(html).toContain('\\u003c/script>\\u003cscript>globalThis');
    const embedded = extractEmbedded(html);
    expect((embedded.document.components ?? [])[0].name).toBe(payload);
  });

  it('rejects missing documents and invalid options', () => {
    expect(() => exportStaticViewerHtml({} as never)).toThrow(/scene document/);
    expect(() => exportStaticViewerHtml({ document: null } as never)).toThrow(/scene document/);
    expect(() => exportStaticViewerHtml({ document: [] as never })).toThrow(/scene document/);
    const template = createSceneTemplate('grove');
    const base = { document: template.document };
    expect(() => exportStaticViewerHtml({ ...base, title: '   ' })).toThrow(/Static viewer title/);
    expect(() => exportStaticViewerHtml({ ...base, libraryUrl: '' })).toThrow(/Static viewer libraryUrl/);
    expect(() => exportStaticViewerHtml({ ...base, errorThreshold: 0 })).toThrow(/Static viewer errorThreshold/);
    expect(() => exportStaticViewerHtml({ ...base, targetFps: -1 })).toThrow(/Static viewer targetFps/);
    expect(() => exportStaticViewerHtml({ ...base, textureSize: 4 })).toThrow(/textureSize/);
    expect(() => exportStaticViewerHtml({ ...base, backgroundColor: [2, 0, 0] })).toThrow(
      /Static viewer backgroundColor/,
    );
  });
});

describe('createDefaultComponentLibrary', () => {
  it('registers the four built-in templates once', () => {
    const library = createDefaultComponentLibrary();
    const ids = library
      .list()
      .map((template) => template.id)
      .sort();
    expect(ids).toEqual(['bush', 'grass', 'rock', 'tree']);
    expect(() => library.register(treeComponent)).toThrow(/already registered/);
  });

  it('accepts custom templates and overrides built-ins by id', () => {
    const override: ComponentTemplate<object> = {
      ...(rockComponent as unknown as ComponentTemplate<object>),
      name: '覆盖岩石',
    };
    const library = createDefaultComponentLibrary({ templates: [override] });
    const ids = library
      .list()
      .map((template) => template.id)
      .sort();
    expect(ids).toEqual(['bush', 'grass', 'rock', 'tree']);
    expect(library.get('rock')?.name).toBe('覆盖岩石');
    expect(library.get('tree')?.name).not.toBe('覆盖岩石');

    const custom: ComponentTemplate<object> = { ...override, id: 'boulder', name: '巨石' };
    const extended = createDefaultComponentLibrary({ templates: [custom] });
    expect(extended.get('boulder')?.name).toBe('巨石');
    expect(extended.list().length).toBe(5);
  });
});

