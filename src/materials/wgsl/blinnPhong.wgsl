// Blinn-Phong: ambient base + diffuse + specular highlight from one directional light.
// params.x holds the specular exponent (shininess).
fn blinnPhongAmbient(
  baseColor: vec3<f32>,
  ambientColor: vec3<f32>,
  params: vec4<f32>,
) -> vec3<f32> {
  return baseColor * ambientColor;
}

fn blinnPhongLight(
  normal: vec3<f32>,
  viewDir: vec3<f32>,
  baseColor: vec3<f32>,
  lightDir: vec3<f32>,
  lightColor: vec3<f32>,
  params: vec4<f32>,
) -> vec3<f32> {
  let shininess = max(params.x, 1.0);
  let diffuse = lambertDiffuse(normal, lightDir);
  var lit = baseColor * diffuse;
  if (diffuse > 0.0) {
    lit += vec3<f32>(blinnPhongSpecular(normal, lightDir, viewDir, shininess));
  }
  return lightColor * lit;
}
