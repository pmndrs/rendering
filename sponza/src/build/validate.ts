// Step 8: Khronos glTF-Validator on a written .gltf, external files read from disk.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { validateBytes } from 'gltf-validator'

export interface ValidatorIssue {
  code: string
  message: string
  severity: number
  pointer?: string
}

export interface ValidationSummary {
  file: string
  validatorVersion: string
  errors: number
  warnings: number
  infos: number
  hints: number
  /** Issue codes with how often each occurs, by severity (0 error, 1 warning, 2 info, 3 hint). */
  codes: Record<string, { severity: number; count: number; example: string; pointer?: string }>
  truncated: boolean
}

export async function validateGltf(path: string, options: { loadImages?: boolean } = {}): Promise<ValidationSummary> {
  const loadImages = options.loadImages ?? true
  const report = await validateBytes(new Uint8Array(readFileSync(path)), {
    uri: path,
    // A .glb is read as binary (the hand-off exporter writes those); every other file as JSON glTF, as before.
    format: /\.glb$/i.test(path) ? 'glb' : 'gltf',
    maxIssues: 0,
    writeTimestamp: false,
    externalResourceFunction: (uri: string) => {
      const file = resolve(dirname(path), decodeURIComponent(uri))
      if (!loadImages && !/\.bin$/i.test(file)) return Promise.reject(new Error(`images not loaded for this run: ${uri}`))
      return Promise.resolve(new Uint8Array(readFileSync(file)))
    },
  })
  const codes: ValidationSummary['codes'] = {}
  for (const issue of report.issues.messages as ValidatorIssue[]) {
    const entry = (codes[issue.code] ??= { severity: issue.severity, count: 0, example: issue.message, pointer: issue.pointer })
    entry.count++
  }
  return {
    file: path,
    validatorVersion: report.validatorVersion,
    errors: report.issues.numErrors,
    warnings: report.issues.numWarnings,
    infos: report.issues.numInfos,
    hints: report.issues.numHints,
    codes,
    truncated: report.issues.truncated,
  }
}
