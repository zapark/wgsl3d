// Tangent-space normal mapping without vertex tangents: builds the cotangent
// frame from screen-space derivatives of world position and UV. Shared by the
// engine shader wrapper and the three.js host (wrapped as wgslFn).
// tangentNormal: normal map sample decoded to [-1, 1] (+x along +U, +y along +V, +z out of surface).
fn perturbNormalFromMap(
  normal: vec3<f32>,
  worldPosition: vec3<f32>,
  uv: vec2<f32>,
  tangentNormal: vec3<f32>,
) -> vec3<f32> {
  let n = normalize(normal);
  let q0 = dpdx(worldPosition);
  let q1 = dpdy(worldPosition);
  let st0 = dpdx(uv);
  let st1 = dpdy(uv);
  let q1perp = cross(q1, n);
  let q0perp = cross(n, q0);
  let t = q1perp * st0.x + q0perp * st1.x;
  let b = q1perp * st0.y + q0perp * st1.y;
  let det = max(dot(t, t), dot(b, b));
  if (det < 1e-12) {
    return n;
  }
  let scale = inverseSqrt(det);
  return normalize(
    t * (tangentNormal.x * scale) + b * (tangentNormal.y * scale) + n * tangentNormal.z
  );
}
