// Lambert diffuse: ambient base + diffuse contribution from one directional light.
fn lambertAmbient(
  baseColor: vec3<f32>,
  ambientColor: vec3<f32>,
  params: vec4<f32>,
) -> vec3<f32> {
  return baseColor * ambientColor;
}

fn lambertLight(
  normal: vec3<f32>,
  viewDir: vec3<f32>,
  baseColor: vec3<f32>,
  lightDir: vec3<f32>,
  lightColor: vec3<f32>,
  params: vec4<f32>,
) -> vec3<f32> {
  return baseColor * lightColor * lambertDiffuse(normal, lightDir);
}
