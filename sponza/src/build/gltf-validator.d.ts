// The parts of the gltf-validator npm package (no bundled types) that src/build/validate.ts uses.
declare module 'gltf-validator' {
  export interface ValidationOptions {
    uri?: string
    format?: 'gltf' | 'glb'
    maxIssues?: number
    writeTimestamp?: boolean
    ignoredIssues?: string[]
    externalResourceFunction?: (uri: string) => Promise<Uint8Array>
  }
  export interface ValidationReport {
    validatorVersion: string
    issues: {
      numErrors: number
      numWarnings: number
      numInfos: number
      numHints: number
      messages: { code: string; message: string; severity: number; pointer?: string }[]
      truncated: boolean
    }
    info?: Record<string, unknown>
  }
  export function validateBytes(data: Uint8Array, options?: ValidationOptions): Promise<ValidationReport>
  export function version(): string
}
