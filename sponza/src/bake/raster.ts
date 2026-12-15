// Rasterising triangles in UV space: which texel centres of a width x height map a triangle covers,
// with the barycentric weights there. Used by the UV check (coverage counts) and by the baker (one
// sample per low-poly texel).
//
// Texel (x, y) has its centre at uv ((x + 0.5) / width, (y + 0.5) / height): glTF's UV origin is the
// top-left of the image and v grows downward, so texel row y is image row y (no flip).

/** Calls `visit` for every texel centre inside the UV triangle (inclusive of edges, so shared edges are covered twice). */
export function rasterizeUvTriangle(
  u0: number, v0: number, u1: number, v1: number, u2: number, v2: number,
  width: number, height: number,
  visit: (x: number, y: number, b0: number, b1: number, b2: number) => void,
): void {
  // In texel units, so a texel centre is at integer + 0.5.
  const x0 = u0 * width, y0 = v0 * height, x1 = u1 * width, y1 = v1 * height, x2 = u2 * width, y2 = v2 * height
  const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
  if (area === 0 || !Number.isFinite(area)) return
  const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2) - 0.5))
  const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2) - 0.5))
  const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2) - 0.5))
  const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2) - 0.5))
  // A small tolerance (in barycentric units) so texels exactly on an edge are not lost to rounding.
  const eps = -1e-7
  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5
      const b1 = ((px - x0) * (y2 - y0) - (x2 - x0) * (py - y0)) / area
      const b2 = ((x1 - x0) * (py - y0) - (px - x0) * (y1 - y0)) / area
      const b0 = 1 - b1 - b2
      if (b0 >= eps && b1 >= eps && b2 >= eps) visit(x, y, b0, b1, b2)
    }
  }
}
