// Pure lighting helpers shared by the engine and (in M4) the three.js host.
// No bindings or globals: everything is passed explicitly so the same WGSL can
// be wrapped by TSL's wgslFn.

fn lambertDiffuse(normal: vec3<f32>, lightDir: vec3<f32>) -> f32 {
  return max(dot(normal, lightDir), 0.0);
}

fn blinnPhongSpecular(normal: vec3<f32>, lightDir: vec3<f32>, viewDir: vec3<f32>, shininess: f32) -> f32 {
  let halfVec = normalize(lightDir + viewDir);
  return pow(max(dot(normal, halfVec), 0.0), shininess);
}
