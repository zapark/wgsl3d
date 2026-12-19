// Cook-Torrance PBR (metallic-roughness, GGX NDF + Smith geometry + Schlick Fresnel).
// pbr.x = metallic, pbr.y = roughness, pbr.z = occlusion strength (applied by the assembler).
const PBR_PI = 3.141592653589793;
const PBR_MIN_ROUGHNESS = 0.04;

fn pbrDistributionGGX(nDotH: f32, roughness: f32) -> f32 {
  let a = roughness * roughness;
  let a2 = a * a;
  let denominator = nDotH * nDotH * (a2 - 1.0) + 1.0;
  return a2 / max(PBR_PI * denominator * denominator, 1e-6);
}

fn pbrGeometrySchlickGGX(nDotX: f32, roughness: f32) -> f32 {
  let r = roughness + 1.0;
  let k = (r * r) / 8.0;
  return nDotX / max(nDotX * (1.0 - k) + k, 1e-5);
}

fn pbrGeometrySmith(nDotV: f32, nDotL: f32, roughness: f32) -> f32 {
  return pbrGeometrySchlickGGX(nDotV, roughness) * pbrGeometrySchlickGGX(nDotL, roughness);
}

fn pbrFresnelSchlick(cosTheta: f32, f0: vec3<f32>) -> vec3<f32> {
  return f0 + (vec3<f32>(1.0) - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

fn pbrAmbient(
  baseColor: vec3<f32>,
  ambientColor: vec3<f32>,
  params: vec4<f32>,
  pbr: vec4<f32>,
) -> vec3<f32> {
  return baseColor * ambientColor;
}

fn pbrLight(
  normal: vec3<f32>,
  viewDir: vec3<f32>,
  baseColor: vec3<f32>,
  lightDir: vec3<f32>,
  lightColor: vec3<f32>,
  params: vec4<f32>,
  pbr: vec4<f32>,
) -> vec3<f32> {
  let metallic = clamp(pbr.x, 0.0, 1.0);
  let roughness = clamp(pbr.y, PBR_MIN_ROUGHNESS, 1.0);
  let n = normalize(normal);
  let v = normalize(viewDir);
  let l = normalize(lightDir);
  let h = normalize(v + l);
  let nDotL = max(dot(n, l), 0.0);
  if (nDotL <= 0.0) {
    return vec3<f32>(0.0);
  }
  let nDotV = max(dot(n, v), 1e-4);
  let nDotH = max(dot(n, h), 0.0);
  let hDotV = max(dot(h, v), 0.0);
  let f0 = mix(vec3<f32>(0.04), baseColor, vec3<f32>(metallic));
  let distribution = pbrDistributionGGX(nDotH, roughness);
  let geometry = pbrGeometrySmith(nDotV, nDotL, roughness);
  let fresnel = pbrFresnelSchlick(hDotV, f0);
  let specular = (distribution * geometry * fresnel) / max(4.0 * nDotV * nDotL, 1e-4);
  let kd = (vec3<f32>(1.0) - fresnel) * (1.0 - metallic);
  let diffuse = kd * baseColor / PBR_PI;
  return (diffuse + specular) * lightColor * nDotL;
}
