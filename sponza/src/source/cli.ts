// node src/source/cli.ts verify [id] [--sizes-only]
import { curlCommand, locateSource, sourceIds, verifySource } from './sources.ts'

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2)
  const sizesOnly = rest.includes('--sizes-only')
  const ids = rest.filter((a) => !a.startsWith('--'))

  if (command !== 'verify') {
    console.error('usage: node src/source/cli.ts verify [id] [--sizes-only]')
    console.error(`ids: ${sourceIds().join(', ')}`)
    return 2
  }

  let failures = 0
  for (const id of ids.length ? ids : sourceIds()) {
    const result = await verifySource(id, { sizesOnly })
    console.log(`${result.ok ? 'ok     ' : 'PROBLEM'} ${id}  (${result.dir})`)
    for (const problem of result.problems) console.log(`         ${problem}`)
    if (!result.ok) {
      failures++
      const command = result.manualDownload ?? curlCommand(id)
      if (command && !locateSource(id).exists) console.log(`         to fetch it by hand:\n           ${command}`)
    }
  }
  return failures ? 1 : 0
}

process.exitCode = await main()
