/**
 * Converting the half-float linear render target into the 8-bit sRGB pixels that get compared.
 * A 65536-entry table maps every possible half-float bit pattern straight to its sRGB byte, so the conversion
 * is exact, quick and identical on every run.
 */

function halfToFloat(h: number): number {
  const sign = h & 0x8000 ? -1 : 1;
  const exponent = (h >> 10) & 0x1f;
  const fraction = h & 0x3ff;
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

function linearToSrgbByte(x: number): number {
  if (!(x > 0)) return 0; // also catches NaN
  if (x >= 1) return 255;
  const encoded = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
  return Math.round(encoded * 255);
}

let table: Uint8Array | null = null;

/** RGBA half-float (as Uint16 words, linear) to RGBA8 sRGB. Alpha is forced to 255. */
export function halfLinearToSrgb8(half: Uint16Array): Uint8Array {
  if (!table) {
    table = new Uint8Array(65536);
    for (let i = 0; i < 65536; i++) table[i] = linearToSrgbByte(halfToFloat(i));
  }
  const out = new Uint8Array(half.length);
  for (let i = 0; i < half.length; i += 4) {
    out[i] = table[half[i]];
    out[i + 1] = table[half[i + 1]];
    out[i + 2] = table[half[i + 2]];
    out[i + 3] = 255;
  }
  return out;
}
