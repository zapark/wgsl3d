/** CSS-style 0xRRGGBB integer or [r, g, b] floats in 0..1. */
export type ColorValue = number | readonly [number, number, number];

export function colorToRgb(value: ColorValue): [number, number, number] {
  if (typeof value === 'number') {
    return [((value >> 16) & 0xff) / 255, ((value >> 8) & 0xff) / 255, (value & 0xff) / 255];
  }
  return [value[0], value[1], value[2]];
}
