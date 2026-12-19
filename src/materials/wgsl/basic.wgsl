// Unlit material: the ambient term returns baseColor unchanged; lights add nothing.
fn basicAmbient(
  baseColor: vec3<f32>,
  ambientColor: vec3<f32>,
  params: vec4<f32>,
) -> vec3<f32> {
  return baseColor;
}

fn basicLight(
  normal: vec3<f32>,
  viewDir: vec3<f32>,
  baseColor: vec3<f32>,
  lightDir: vec3<f32>,
  lightColor: vec3<f32>,
  params: vec4<f32>,
) -> vec3<f32> {
  return vec3<f32>(0.0);
}
