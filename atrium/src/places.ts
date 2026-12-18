import type { StopId } from '@content/stops'

/**
 * Where the visitor stands for each stop, and which way they look. Yaw is the walker's: half a turn (pi) faces the
 * left arcade as you come in, none faces the right. The tapestries are not modelled yet; these are the spots they
 * will be seen from.
 */
export const PLACES: Record<StopId, { x: number; z: number; yaw: number; pitch: number }> = {
  // Near arch on the left.
  palace: { x: 6.3, z: 1.0, yaw: Math.PI, pitch: 0.06 },
  // Middle arch on the right.
  ours: { x: 2.15, z: -1.2, yaw: 0, pitch: 0.06 },
  // Far arch on the left.
  which: { x: -6.1, z: 1.0, yaw: Math.PI, pitch: 0.06 },
  // The lion fountain and the wall above it.
  'far-wall': { x: -9.6, z: 0, yaw: Math.PI / 2, pitch: 0.12 },
  // The dollhouse on its table, in the middle of the court, standing open towards the entrance.
  get: { x: 2.9, z: 0, yaw: Math.PI / 2, pitch: -0.3 },
}
