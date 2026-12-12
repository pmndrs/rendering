import { describe, expect, it } from 'vitest'
import { masterFor, namedPairs, parseDecisions, parsePiece } from './decisions.ts'

const base = {
  format: 1,
  package: 'base',
  masters: [{ group: 'capitals B', master: 'col_13#1', copies: ['col_10#1', 'col_11#1'], reason: 'own normals' }],
  entries: [
    { copy: 'col_15', decision: 'keep', reason: 'drawn per part' },
    { copy: 'col_10#1', decision: 'snap', reason: 'onto 13' },
    { copy: 'col_12#0', prototype: 'col_10#0', decision: 'snap', reason: 'shaft' },
  ],
}

describe('snap decisions file', () => {
  it('reads pieces as mesh or mesh#primitive', () => {
    expect(parsePiece('column_2ndfloor_09', 'x')).toEqual({ mesh: 'column_2ndfloor_09' })
    expect(parsePiece('column_2ndfloor_09#1', 'x')).toEqual({ mesh: 'column_2ndfloor_09', primitive: 1 })
    // A mesh name with a # inside keeps everything before the last #<digits>.
    expect(parsePiece('a#b#2', 'x')).toEqual({ mesh: 'a#b', primitive: 2 })
  })

  it('resolves masters from the group or an explicit prototype', () => {
    const d = parseDecisions(base)
    expect(masterFor(d, { mesh: 'col_11', primitive: 1 })).toEqual({ mesh: 'col_13', primitive: 1 })
    expect(masterFor(d, { mesh: 'col_12', primitive: 0 })).toEqual({ mesh: 'col_10', primitive: 0 })
    expect(masterFor(d, { mesh: 'col_15' })).toBeUndefined()
    expect(namedPairs(d).map((p) => `${p.copy.mesh}#${p.copy.primitive}<-${p.prototype.mesh}`).sort()).toEqual(['col_10#1<-col_13', 'col_11#1<-col_13', 'col_12#0<-col_10'])
  })

  it('rejects what a person could mean two ways', () => {
    const withEntries = (entries: unknown[]) => ({ ...base, entries })
    expect(() => parseDecisions(withEntries([...base.entries, { copy: 'col_15', decision: 'snap', reason: 'again' }]))).toThrow(/twice/)
    expect(() => parseDecisions(withEntries([{ copy: 'col_15', decision: 'maybe', reason: 'r' }]))).toThrow(/snap.*keep/)
    expect(() => parseDecisions(withEntries([{ copy: 'col_15', decision: 'keep' }]))).toThrow(/reason/)
    expect(() => parseDecisions(withEntries([{ copy: 'col_10#1', prototype: 'col_09#1', decision: 'snap', reason: 'r' }]))).toThrow(/disagrees/)
    expect(() => parseDecisions(withEntries([{ copy: 'col_10', prototype: 'col_09#1', decision: 'snap', reason: 'r' }]))).toThrow(/both whole meshes/)
    expect(() => parseDecisions({ ...base, masters: [...base.masters, { group: 'g', master: 'col_09#1', copies: ['col_10#1'], reason: 'r' }] })).toThrow(/already in the group/)
    expect(() => parseDecisions({ ...base, masters: [{ group: 'g', master: 'col_09#1', copies: ['col_09#1'], reason: 'r' }] })).toThrow(/master and one of its copies/)
    expect(() => parseDecisions({ ...base, format: 2 })).toThrow(/format/)
  })
})
