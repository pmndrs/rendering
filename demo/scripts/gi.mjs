// Builds @pmndrs/gi into vendor/gi, until it is on npm. Give a path to build your own checkout instead: pnpm gi ../../gi
import { execSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

const COMMIT = 'f0191d50a20d985496af658196a7e9a6ea84be6b'
const here = resolve(import.meta.dirname, '..')
const own = process.argv[2]
const source = own ? resolve(own) : resolve(here, 'vendor/gi-source')
const run = (command, cwd = source) => execSync(command, { cwd, stdio: 'inherit' })

if (!own) {
  if (!existsSync(resolve(source, '.git'))) {
    mkdirSync(source, { recursive: true })
    // The repository is large; only the code is wanted.
    run('git init -q')
    run('git remote add origin https://github.com/pmndrs/gi.git')
    run('git sparse-checkout set packages tools apps examples experiments scenes/package.json')
  }
  run(`git fetch -q --depth 1 --filter=blob:none origin ${COMMIT}`)
  run(`git checkout -q ${COMMIT}`)
}
run('npx -y pnpm@10.23.0 install --filter @pmndrs/gi... --frozen-lockfile')
run('npx -y pnpm@10.23.0 build')

const target = resolve(here, 'vendor/gi')
rmSync(target, { recursive: true, force: true })
for (const part of ['dist', 'package.json', 'LICENSE']) cpSync(resolve(source, 'packages/gi', part), resolve(target, part), { recursive: true })
console.log('Built @pmndrs/gi into demo/vendor/gi')
