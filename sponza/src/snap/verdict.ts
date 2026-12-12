// The decision per near-copy, from its measurements. Conservative on purpose: "snap" only when
// every measured change is below what a viewer could see; anything bigger is a note, a request for
// a person to look, or a keep.

import { LARGE_NORMAL_DEGREES, type SnapMeasurements } from './analyse.ts'

/**
 * Bounds of the verdict. Distances in metres.
 *
 * Why 0.5 mm is "invisible": at 1080p with a 60 degree vertical field of view a pixel spans
 * 2 * tan(30 deg) / 1080 = 1.07 mm at 1 m, so a 0.5 mm change is under half a pixel from 1 m away,
 * and Sponza's cameras stand metres from the walls. Changing a threshold is a decision (PLAN.md).
 */
export const SNAP_BOUNDS = {
  /** Largest surface change (both-way Hausdorff), vertex slide, gap or normal-free change that counts as invisible. */
  invisibleDistance: 0.5e-3,
  /** Up to this a change is "small": snap with a note saying what and where. */
  noteDistance: 5e-3,
  /** Above this the copy is a different shape: keep it. Between note and keep: a person looks. */
  keepDistance: 2e-2,
  /** Largest new gap against neighbouring geometry that still counts as invisible. */
  invisibleGap: 0.5e-3,
  /** Largest new gap for a note; above it a person looks (light leaks or a floating edge). */
  noteGap: 2e-3,
  /** Largest new depth inside neighbouring geometry for a note (that part is hidden, the contact line moves). */
  notePenetration: 5e-3,
  /** Largest normal change that counts as invisible, degrees. */
  invisibleNormalDegrees: 2,
  /** Fraction of compared vertices allowed above LARGE_NORMAL_DEGREES (10) for a note. */
  noteNormalFraction: 0.002,
  /** TEXCOORD_0 may differ by at most this many texels of a 4096 texture (after whole-number shifts). */
  uvTexels: 1,
} as const

export type Verdict = 'snap' | 'snap-with-note' | 'keep' | 'needs-eyes'

/** Which measurement drove a needs-eyes verdict, so the camera can frame it. */
export type Focus = 'surface' | 'gap' | 'penetration' | 'normals' | 'slide' | 'moved'

export interface VerdictResult {
  verdict: Verdict
  reason: string
  notes: string[]
  focus?: Focus
}

const mm = (m: number) => `${(m * 1000).toFixed(m < 1e-3 ? 2 : 1)} mm`
const deg = (d: number) => `${d.toFixed(1)} deg`

/** Plain description of where a box sits in the copy's own box (whole mesh, or the one primitive) ("height 80-81%, x 23-78%, z 22-77%"). */
export function describeWhere(fractionMin: number[], fractionMax: number[]): string {
  const pct = (a: number, b: number) => `${Math.round(a * 100)}-${Math.round(b * 100)}%`
  return `height ${pct(fractionMin[1], fractionMax[1])} from the bottom, x ${pct(fractionMin[0], fractionMax[0])}, z ${pct(fractionMin[2], fractionMax[2])} of its own box`
}

export function decide(m: SnapMeasurements): VerdictResult {
  const b = SNAP_BOUNDS
  const notes: string[] = []
  const where = m.location ? ` (${describeWhere(m.location.fractionMin, m.location.fractionMax)})` : ''
  const n = m.normals
  const bigNormals = n.large
  const bigNormalFraction = n.compared ? bigNormals / n.compared : 0
  const pct = (x: number) => `${(x * 100).toFixed(0)}%`
  const contact = m.neighbours
  const h = m.surface.hausdorff

  // 1. Reasons to keep: the texture would move, or the shape is different.
  const keep: string[] = []
  if (m.uv0.compared === 0 && m.vertices.copy > 0) keep.push('no vertex pairs to compare TEXCOORD_0 on: the shapes do not line up')
  else if (m.uv0.maxTexels4096 > b.uvTexels) keep.push(`TEXCOORD_0 differs by up to ${m.uv0.maxTexels4096.toFixed(0)} texels at 4096 (not a whole-number shift): the prototype would move the texture`)
  else if (m.uv0.shiftMismatchTriangles > 0) keep.push(`TEXCOORD_0 differs by whole numbers that change within ${m.uv0.shiftMismatchTriangles} triangles: the texture would wrap differently there`)
  if (h > b.keepDistance) keep.push(`surface moves by up to ${mm(h)}: a different shape${where}`)
  if (keep.length) return { verdict: 'keep', reason: keep.join('; '), notes }
  if (m.uv0.max > b.uvTexels / 4096) notes.push(`TEXCOORD_0 is shifted by whole tiles (up to ${m.uv0.max.toFixed(0)}); invisible with REPEAT wrapping, which every Sponza texture uses`)

  // 2. Reasons for a person to look. All of them are listed; the first one decides the camera.
  const concerns: { focus: Focus; text: string }[] = []
  if (h > b.noteDistance) concerns.push({ focus: 'surface', text: `surface moves by up to ${mm(h)}${where}` })
  if (m.moved.maxIndexPaired > b.noteDistance) concerns.push({ focus: 'slide', text: `vertices slide by up to ${mm(m.moved.maxIndexPaired)}${where}, dragging the texture with them` })
  if (m.moved.noCounterpart > 0 && m.moved.max > b.noteDistance) {
    concerns.push({
      focus: 'slide',
      text: `${m.moved.noCounterpart} copy vertices have no prototype vertex within 1 mm (nearest up to ${mm(m.moved.max)}) while the surface stays within ${mm(h)}: the same surface is cut into different pieces (for example tiles shifted along it), so the texture on it moves${where}`,
    })
  }
  if (contact && contact.largestNewGap > b.noteGap) concerns.push({ focus: 'gap', text: `opens a gap of ${mm(contact.largestNewGap)} against ${contact.gapAgainst}` })
  if (contact && contact.largestNewPenetration > b.notePenetration) concerns.push({ focus: 'penetration', text: `sinks ${mm(contact.largestNewPenetration)} further into ${contact.penetrationAgainst}` })
  if (bigNormalFraction > b.noteNormalFraction) {
    const follows = `normals within 1 deg of their own faces: prototype ${pct(n.prototypeFollowsFaces)}, copy ${pct(n.copyFollowsFaces)}`
    const better = n.prototypeFollowsFaces > n.copyFollowsFaces + 0.1
      ? `the prototype's set follows the geometry better (${follows}): probably a repair`
      : n.copyFollowsFaces > n.prototypeFollowsFaces + 0.1
        ? `the copy's set follows the geometry better (${follows}): snapping would lose it`
        : `neither set follows the geometry clearly better (${follows})`
    const patch = n.largePatches?.[0]
    const at = patch ? `, largest patch ${patch.vertices} vertices at ${describeWhere(patch.fractionMin, patch.fractionMax)}` : ''
    const causes = Object.entries(n.causes).filter(([, c]) => c > 0).map(([k, c]) => `${k} ${c}`).join(', ')
    concerns.push({
      focus: 'normals',
      text: `shading changes: ${bigNormals} vertices turn their normals by more than ${LARGE_NORMAL_DEGREES} deg (up to ${deg(n.maxDegrees)})${at}; ${n.differing} differ by more than 0.5 deg (causes: ${causes}); ${better}`,
    })
  }
  if (concerns.length) return { verdict: 'needs-eyes', reason: concerns.map((c) => c.text).join('; '), notes, focus: concerns[0].focus }

  // 3. What is left is small. Collect what makes it visible in principle.
  let visible = false
  if (h > b.invisibleDistance) { visible = true; notes.push(`surface moves by up to ${mm(h)}${where}`) }
  if (m.moved.maxIndexPaired > b.invisibleDistance) { visible = true; notes.push(`vertices slide by up to ${mm(m.moved.maxIndexPaired)} (texture moves with them)${where}`) }
  if (contact && contact.largestNewGap > b.invisibleGap) { visible = true; notes.push(`new gap of ${mm(contact.largestNewGap)} against ${contact.gapAgainst}`) }
  if (contact && contact.largestNewPenetration > b.invisibleGap) notes.push(`goes ${mm(contact.largestNewPenetration)} deeper into ${contact.penetrationAgainst} (hidden part)`)
  if (n.maxDegrees > b.invisibleNormalDegrees) {
    visible = true
    const patch = n.largePatches?.[0]
    const at = patch ? `; largest patch over ${LARGE_NORMAL_DEGREES} deg: ${patch.vertices} vertices at ${describeWhere(patch.fractionMin, patch.fractionMax)}` : ''
    notes.push(`normals change on ${n.differing} vertices, up to ${deg(n.maxDegrees)} (${bigNormals} over ${LARGE_NORMAL_DEGREES} deg)${at}`)
  }
  if (m.moved.noCounterpart > 0 || m.moved.prototypeOnly > 0) {
    visible = true
    notes.push(`tessellation differs: ${m.moved.noCounterpart} copy vertices and ${m.moved.prototypeOnly} prototype vertices have no counterpart within 1 mm`)
  }
  if (!visible) {
    return {
      verdict: 'snap',
      reason: `invisible: surface within ${mm(Math.max(h, m.moved.maxIndexPaired))} (bound ${mm(b.invisibleDistance)}), normals within ${deg(n.maxDegrees)} (bound ${b.invisibleNormalDegrees} deg), no new gap over ${mm(b.invisibleGap)}, UV0 within ${b.uvTexels} texel at 4096`,
      notes,
    }
  }
  return { verdict: 'snap-with-note', reason: notes.join('; '), notes }
}
