import assert from 'node:assert/strict'
import { readdir, readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = resolve(import.meta.dirname, '..')
const pnpm = 'pnpm'
const forbidden = [
  '__claudeWorkbenchPicker',
  'x-workbench-token',
  'CLAUDE_WORKBENCH_PICKER',
  'stagewise-element-context',
  '/workbench/visual-context',
]

function run(args, cwd = root) {
  // Node 24 can reject direct .cmd shim execution with EINVAL on Windows.
  // Invoke the same shim through cmd.exe while keeping every argument separate.
  const command = process.platform === 'win32'
    ? { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', 'pnpm.cmd', ...args] }
    : { file: pnpm, args }
  const result = spawnSync(command.file, command.args, { cwd, encoding: 'utf8', stdio: 'pipe' })
  if (result.status !== 0) {
    throw new Error(`Command failed: pnpm ${args.join(' ')}\n${result.error?.message || ''}\n${result.stdout || ''}\n${result.stderr || ''}`)
  }
}

async function textFiles(directory) {
  const files = []
  for (const entry of await readdir(directory)) {
    const path = resolve(directory, entry)
    const metadata = await stat(path)
    if (metadata.isDirectory()) {
      if (!['cache', 'node_modules'].includes(entry)) files.push(...await textFiles(path))
    } else if (metadata.size <= 8 * 1024 * 1024) {
      files.push(path)
    }
  }
  return files
}

async function assertNoLeak(label, outputDirectory) {
  const violations = []
  for (const file of await textFiles(outputDirectory)) {
    const content = await readFile(file, 'utf8').catch(() => '')
    for (const marker of forbidden) if (content.includes(marker)) violations.push(`${marker} in ${file}`)
  }
  assert.deepEqual(violations, [], `${label} production output contains Workbench bridge material`)
}

const viteFixture = resolve(root, 'fixtures/react-vite')
run(['exec', 'vite', 'build'], viteFixture)
await assertNoLeak('React/Vite', resolve(viteFixture, 'dist'))

const nextFixture = resolve(root, 'fixtures/next-app')
// The fixture deliberately owns a separate lockfile. Without --ignore-workspace,
// pnpm walks up to the Workbench workspace and can report success without
// materializing this fixture's node_modules on a clean checkout.
run(['install', '--frozen-lockfile', '--prefer-offline', '--ignore-workspace'], nextFixture)
run(['run', 'build'], nextFixture)
await assertNoLeak('Next.js', resolve(nextFixture, '.next'))

console.log('workbench-production-leak: React/Vite and Next.js production builds contain no picker code, bridge token names, or Workbench endpoints')
