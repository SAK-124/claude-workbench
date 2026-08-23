import assert from 'node:assert/strict'
import {
  WORKBENCH_PROTOCOL_VERSION,
  redactSensitiveText,
  redactUnknown,
  sanitizeVisualPacket,
  validateProtocolVersion,
  type VisualContextPacketV1,
} from '../packages/shared-protocol/src/index.ts'
import { detectProject, type ProjectFileReader } from '../packages/preview/src/project-intelligence.ts'
import { languageForPath, isEditableTextPath } from '../packages/editor/src/index.ts'
import { chooseAgentMode, prepareNativePrompt } from '../packages/claude-bridge/src/index.ts'
import { parseClaudeTranscript } from '../packages/claude-observer/src/index.ts'
import { buildVisualPickerBootstrap, buildVisualPickerStopScript } from '../packages/visual-picker/src/bootstrap.ts'

async function main() {
const reader: ProjectFileReader = {
  async readdir() {
    return [
      { name: 'package.json', path: '/repo/package.json', isDirectory: false },
      { name: 'pnpm-lock.yaml', path: '/repo/pnpm-lock.yaml', isDirectory: false },
      { name: 'tsconfig.json', path: '/repo/tsconfig.json', isDirectory: false },
      { name: 'pnpm-workspace.yaml', path: '/repo/pnpm-workspace.yaml', isDirectory: false },
    ]
  },
  async readFile(path) {
    if (!path.endsWith('package.json')) return { error: 'missing' }
    return {
      content: JSON.stringify({
        scripts: { dev: 'vite', build: 'vite build' },
        dependencies: { react: '18.3.0' },
        devDependencies: { vite: '6.0.0', typescript: '5.0.0', vitest: '3.0.0', tailwindcss: '4.0.0' },
      }),
    }
  },
}

const project = await detectProject(reader, '/repo')
assert.equal(project.framework, 'React + Vite')
assert.equal(project.language, 'TypeScript')
assert.equal(project.packageManager, 'pnpm')
assert.equal(project.devCommand?.display, 'pnpm dev')
assert.equal(project.defaultUrl, 'http://127.0.0.1:5173')
assert.equal(project.isMonorepo, true)
assert.deepEqual(project.tests, ['Vitest'])
assert.deepEqual(project.styling, ['Tailwind CSS'])

assert.equal(languageForPath('src/App.tsx'), 'typescript')
assert.equal(languageForPath('styles/main.css'), 'css')
assert.equal(isEditableTextPath('README.md'), true)
assert.equal(isEditableTextPath('asset.png'), false)

assert.deepEqual(validateProtocolVersion('1.9.2'), { compatible: true })
assert.equal(validateProtocolVersion('2.0.0').compatible, false)
assert.match(redactSensitiveText('Authorization: Bearer top.secret.value'), /redacted authorization/)
assert.equal(
  (redactUnknown({ password: 'visible', nested: { apiKey: 'visible', safe: 'ok' } }) as any).nested.safe,
  'ok',
)
assert.equal((redactUnknown({ password: 'visible' }) as any).password, '[redacted]')

const packet: VisualContextPacketV1 = {
  version: WORKBENCH_PROTOCOL_VERSION,
  packetId: 'packet-1',
  workspace: { id: 'workspace-1', rootPath: '/repo', backend: 'local' },
  page: {
    url: 'http://127.0.0.1:5173',
    viewport: { width: 1024, height: 768, deviceScaleFactor: 1 },
  },
  elements: [{
    id: 'element-1',
    selector: '#login',
    domExcerpt: `<input value="private-value" data-token="secret">${'x'.repeat(2_000)}`,
    rect: { x: 10, y: 10, width: 100, height: 30 },
    tagName: 'input',
    classes: ['field'],
    computedStyles: { color: 'rgb(0, 0, 0)' },
    cssVariables: {},
    stylesheetReferences: [],
    accessibility: { issues: [] },
    propsSummary: { token: 'secret' },
  }],
  runtime: {
    console: [{ level: 'error', message: 'Authorization: Bearer token-value', timestamp: 1 }],
    network: [],
  },
  capturedAt: 1,
  truncated: false,
}
const sanitized = sanitizeVisualPacket(packet, 300)
assert.equal(sanitized.truncated, true)
assert.equal(sanitized.elements[0].propsSummary?.token, '[redacted]')
assert.match(sanitized.runtime.console[0].message, /redacted authorization/)

const native = {
  mode: 'native' as const,
  available: true,
  structuredEvents: false,
  permissions: false,
  resume: true,
  interrupt: true,
  models: [],
  effortLevels: [],
  fastMode: 'unknown' as const,
}
const structured = { ...native, mode: 'structured' as const, structuredEvents: true, permissions: true }
assert.equal(chooseAgentMode(native, structured, false), 'native')
assert.equal(chooseAgentMode(native, structured, true), 'structured')
assert.equal(
  prepareNativePrompt({ text: 'Fix the selected card.', contextPacketPaths: ['/tmp/context.json'], imagePaths: ['/tmp/before.png'] }),
  'Context packet: @/tmp/context.json\nVisual evidence: @/tmp/before.png\n\nFix the selected card.',
)

const events = parseClaudeTranscript([
  JSON.stringify({ type: 'user', sessionId: 's1', message: { content: 'hello' }, timestamp: 1 }),
  JSON.stringify({ type: 'assistant', sessionId: 's1', message: { content: [{ type: 'text', text: 'hi' }] }, timestamp: 2 }),
  JSON.stringify({ type: 'tool_use', id: 'tool-1', name: 'Read', content: 'src/App.tsx', timestamp: 3 }),
  'not-json',
].join('\n'), 'fallback')
assert.equal(events.length, 3)
assert.equal(events[0].type, 'message')
assert.equal(events[2].type, 'tool.started')

const pickerScript = buildVisualPickerBootstrap({
  endpoint: 'http://127.0.0.1:43123/v1/selection/session',
  token: 'ephemeral-test-token',
  workspace: { id: 'workspace-1', rootPath: '/repo', backend: 'local' },
})
assert.ok(pickerScript.length < 300_000)
assert.match(pickerScript, /X-Workbench-Token/)
assert.match(pickerScript, /Shift-click to add/)
assert.doesNotThrow(() => new Function(pickerScript))
assert.doesNotThrow(() => new Function(buildVisualPickerStopScript()))

console.log('workbench-core: passed')
}

void main()
