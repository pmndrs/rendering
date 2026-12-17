/**
 * The building and the sun stand still, so most of the lighting only has to be worked out after a change: the shadow
 * map is drawn once, the bounced light gets a few seconds of hard work, and the reflection probes are photographed
 * again along the way. Between changes the bounced light is left almost alone, which also keeps it from shimmering.
 */
export const changes = {
  shadows: true,
  /** Seconds of settling left. */
  settling: 0,
  /** Set while a comparison borrows the scene: both pictures should have the same light. */
  hold: false,
  /** Frames drawn since anything last moved or changed. */
  still: 0,
}

export const SETTLE = 8
/** Seconds left at which the probes are photographed: early for a quick answer, and at the end for a good one. */
export const PHOTOGRAPHS = [6, 0]
/** GPU milliseconds a frame for the bounced light, while settling and after. */
export const WORK = { settling: 3, settled: 0.2 }

/** Frames it takes the picture to finish once everything stands still: the upscaler gathers 128 of them. */
export const FINISH = 160

/** Draw again. Call it after anything that shows, or the last picture stays up. */
export function wake() {
  changes.still = 0
}

export function sceneChanged() {
  wake()
  changes.shadows = true
  if (!changes.hold) changes.settling = SETTLE
}
