// node src/inspect/cli.ts <id|path.gltf> [--json]
import { formatReport } from './format.ts'
import { inspectGltf } from './inspect.ts'
import { openGltf, resolveGltfTarget } from './io.ts'

const args = process.argv.slice(2)
const json = args.includes('--json')
const targets = args.filter((a) => !a.startsWith('--'))

if (targets.length === 0) {
  console.error('usage: node src/inspect/cli.ts <id|path.gltf> [more...] [--json]')
  process.exit(2)
}

const reports: Record<string, unknown> = {}
for (const target of targets) {
  const { path, bufferFallbackDir } = resolveGltfTarget(target)
  const opened = openGltf(path, { bufferFallbackDir })
  try {
    const report = inspectGltf(opened.json, opened.io)
    reports[target] = report
    if (!json) console.log(formatReport(`${target}  (${path})`, report) + '\n')
  } finally {
    opened.close()
  }
}
if (json) console.log(JSON.stringify(targets.length === 1 ? reports[targets[0]] : reports, null, 2))
