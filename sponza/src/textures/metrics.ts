// Image error measures for the texture study. All images are RGBA8, row 0 = top, values 0-255 as stored in the file
// (sRGB-encoded for colour). Channel numbers are 0 = R, 1 = G, 2 = B, 3 = A.

export interface RawImage {
  width: number
  height: number
  /** width * height * 4 bytes. */
  data: Uint8Array
}

function assertSameSize(a: RawImage, b: RawImage): void {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`image sizes differ: ${a.width}x${a.height} vs ${b.width}x${b.height}`)
  if (a.data.length !== a.width * a.height * 4 || b.data.length !== b.width * b.height * 4) throw new Error('image data length does not match its size')
}

/** Peak signal to noise ratio in dB over the listed channels (peak 255). Infinity when they are identical. */
export function psnr(a: RawImage, b: RawImage, channels: readonly number[]): number {
  assertSameSize(a, b)
  let sum = 0
  const pixels = a.width * a.height
  for (let i = 0; i < pixels; i++) {
    for (const c of channels) {
      const d = a.data[i * 4 + c] - b.data[i * 4 + c]
      sum += d * d
    }
  }
  const mse = sum / (pixels * channels.length)
  return mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse)
}

export function maxAbsDiff(a: RawImage, b: RawImage, channels: readonly number[]): number {
  assertSameSize(a, b)
  let max = 0
  const pixels = a.width * a.height
  for (let i = 0; i < pixels; i++) {
    for (const c of channels) max = Math.max(max, Math.abs(a.data[i * 4 + c] - b.data[i * 4 + c]))
  }
  return max
}

/** SSIM of two single-channel planes: 8x8 uniform windows, stride 4, K1 = 0.01, K2 = 0.03 (same as the bench). */
function ssimPlane(la: Float64Array, lb: Float64Array, width: number, height: number): number {
  const c1 = (0.01 * 255) ** 2
  const c2 = (0.03 * 255) ** 2
  const window = 8
  const stride = 4
  const n = window * window
  let total = 0
  let count = 0
  for (let y = 0; y + window <= height; y += stride) {
    for (let x = 0; x + window <= width; x += stride) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0
      for (let j = 0; j < window; j++) {
        const row = (y + j) * width + x
        for (let i = 0; i < window; i++) {
          const va = la[row + i]
          const vb = lb[row + i]
          sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb
        }
      }
      const ma = sa / n, mb = sb / n
      const varA = saa / n - ma * ma
      const varB = sbb / n - mb * mb
      const cov = sab / n - ma * mb
      total += ((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma * ma + mb * mb + c1) * (varA + varB + c2))
      count++
    }
  }
  return count === 0 ? 1 : total / count
}

function plane(image: RawImage, channel: number | 'luma'): Float64Array {
  const out = new Float64Array(image.width * image.height)
  for (let i = 0; i < out.length; i++) {
    const p = i * 4
    out[i] = channel === 'luma'
      ? 0.2126 * image.data[p] + 0.7152 * image.data[p + 1] + 0.0722 * image.data[p + 2]
      : image.data[p + channel]
  }
  return out
}

/** SSIM of the luma (Rec. 709 weights) of two images: the colour measure. */
export function ssimLuma(a: RawImage, b: RawImage): number {
  assertSameSize(a, b)
  return ssimPlane(plane(a, 'luma'), plane(b, 'luma'), a.width, a.height)
}

/** Mean SSIM of the listed channels, each as its own plane: the measure for data textures. */
export function ssimChannels(a: RawImage, b: RawImage, channels: readonly number[]): number {
  assertSameSize(a, b)
  let total = 0
  for (const c of channels) total += ssimPlane(plane(a, c), plane(b, c), a.width, a.height)
  return total / channels.length
}

export interface AngleStats {
  meanDeg: number
  p99Deg: number
  maxDeg: number
}

function decodeNormal(data: Uint8Array, p: number, out: Float64Array): void {
  let x = (data[p] / 255) * 2 - 1
  let y = (data[p + 1] / 255) * 2 - 1
  let z = (data[p + 2] / 255) * 2 - 1
  const length = Math.hypot(x, y, z)
  // A zero vector has no direction; read it as "straight up" on both sides so it never counts as an error by itself.
  if (length < 1e-6) { x = 0; y = 0; z = 1 } else { x /= length; y /= length; z /= length }
  out[0] = x; out[1] = y; out[2] = z
}

/** Angle between the normals two tangent-space normal maps encode, per pixel, in degrees. */
export function normalAngleStats(reference: RawImage, test: RawImage): AngleStats {
  assertSameSize(reference, test)
  const pixels = reference.width * reference.height
  const angles = new Float32Array(pixels)
  const n0 = new Float64Array(3)
  const n1 = new Float64Array(3)
  let sum = 0
  for (let i = 0; i < pixels; i++) {
    decodeNormal(reference.data, i * 4, n0)
    decodeNormal(test.data, i * 4, n1)
    const dot = Math.min(1, Math.max(-1, n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2]))
    const degrees = (Math.acos(dot) * 180) / Math.PI
    angles[i] = degrees
    sum += degrees
  }
  angles.sort()
  return {
    meanDeg: sum / pixels,
    p99Deg: angles[Math.min(pixels - 1, Math.floor(pixels * 0.99))],
    maxDeg: angles[pixels - 1],
  }
}

/** The image with each colour channel multiplied by its alpha: what a blended surface adds to what is behind it. */
export function premultiplied(image: RawImage): RawImage {
  const data = new Uint8Array(image.data.length)
  for (let i = 0; i < image.data.length; i += 4) {
    const a = image.data[i + 3] / 255
    data[i] = Math.round(image.data[i] * a)
    data[i + 1] = Math.round(image.data[i + 1] * a)
    data[i + 2] = Math.round(image.data[i + 2] * a)
    data[i + 3] = image.data[i + 3]
  }
  return { width: image.width, height: image.height, data }
}

/** True when every pixel's alpha is 255: such an alpha channel carries nothing and can be dropped from the file. */
export function alphaIsOpaque(image: RawImage): boolean {
  for (let i = 3; i < image.data.length; i += 4) if (image.data[i] !== 255) return false
  return true
}
