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
import { normalizePreviewLaunchCommand, normalizePreviewLaunchCwd, splitPreviewCommandLine } from '../packages/preview/src/command-line.ts'
import { languageForPath, isEditableTextPath } from '../packages/editor/src/index.ts'
import { chooseAgentMode, prepareNativePrompt } from '../packages/claude-bridge/src/index.ts'
import { calculateClaudeTranscriptUsage, parseClaudeTranscript } from '../packages/claude-observer/src/index.ts'
import { buildVisualPickerBootstrap, buildVisualPickerRemoveScript, buildVisualPickerStopScript } from '../packages/visual-picker/src/bootstrap.ts'
import { resolveFiberSource } from '../packages/visual-picker/src/react-fiber-source.ts'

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

assert.deepEqual(splitPreviewCommandLine('pnpm dev -- --port 4173'), ['pnpm', 'dev', '--', '--port', '4173'])
assert.deepEqual(
  splitPreviewCommandLine('"C:\\Program Files\\nodejs\\node.exe" "scripts\\dev server.js"'),
  ['C:\\Program Files\\nodejs\\node.exe', 'scripts\\dev server.js'],
)
assert.throws(() => splitPreviewCommandLine('pnpm "dev'), /unmatched quote/)
assert.deepEqual(
  normalizePreviewLaunchCommand('pnpm', ['dev'], true),
  { command: 'cmd.exe', args: ['/D', '/C', 'pnpm', 'dev'] },
)
assert.deepEqual(
  normalizePreviewLaunchCommand('corepack.cmd', ['pnpm', 'dev'], true),
  { command: 'cmd.exe', args: ['/D', '/C', 'corepack.cmd', 'pnpm', 'dev'] },
)
assert.deepEqual(
  normalizePreviewLaunchCommand('node.exe', ['server.js'], true),
  { command: 'node.exe', args: ['server.js'] },
)
assert.deepEqual(
  normalizePreviewLaunchCommand('pnpm', ['dev'], false),
  { command: 'pnpm', args: ['dev'] },
)
assert.equal(
  normalizePreviewLaunchCwd('\\\\?\\C:\\repo', { command: 'cmd.exe', args: ['/D', '/C', 'pnpm', 'dev'] }, true),
  'C:\\repo',
)
assert.equal(
  normalizePreviewLaunchCwd('\\\\?\\C:\\repo', { command: 'node.exe', args: ['server.js'] }, true),
  '\\\\?\\C:\\repo',
)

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

const visibleConversation = parseClaudeTranscript([
  JSON.stringify({ type: 'user', message: { content: '<task-notification><status>stopped</status><summary>background shell ended</summary></task-notification>' } }),
  JSON.stringify({ type: 'user', message: { content: '<task-notification><status>done</status></task-notification>\nPlease explain the result.' } }),
].join('\n'), 'session-visible')
assert.deepEqual(visibleConversation.filter(event => event.type === 'message').map(event => event.text), ['Please explain the result.'])

const hiddenLocalCommands = parseClaudeTranscript([
  JSON.stringify({ type: 'user', message: { content: '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>sonnet</command-args>' } }),
  JSON.stringify({ type: 'user', message: { content: '<local-command-stdout>Set model to Sonnet 5</local-command-stdout>' } }),
  JSON.stringify({ type: 'user', message: { content: '<local-command-stderr>unknown local command</local-command-stderr>' } }),
  JSON.stringify({ type: 'user', message: { content: 'Show this real prompt.' } }),
].join('\n'), 'session-local-commands')
assert.deepEqual(hiddenLocalCommands.filter(event => event.type === 'message').map(event => event.text), ['Show this real prompt.'])

const hiddenWorkbenchContext = parseClaudeTranscript([
  JSON.stringify({ type: 'user', message: { content: [
    'Context packet: @C:\\Temp\\context.json',
    'Visual evidence: @C:\\Temp\\selected.png',
    'File attachment: @C:\\Temp\\notes.txt',
    '',
    'Active file: C:\\repo\\src\\App.tsx',
    'Selected range: C:\\repo\\src\\App.tsx:10-20',
    'Current workspace changes: M src/App.tsx',
    '1 rendered element attached in a redacted Workbench context packet.',
    '',
    'Make the selected card clearer.',
  ].join('\n') } }),
].join('\n'), 'session-workbench-context')
assert.deepEqual(hiddenWorkbenchContext.filter(event => event.type === 'message').map(event => event.text), ['Make the selected card clearer.'])
const workbenchUserEvent = hiddenWorkbenchContext.find(event => event.type === 'message' && event.role === 'user')
assert.deepEqual(workbenchUserEvent?.type === 'message' ? workbenchUserEvent.attachments : undefined, {
  contextPackets: ['C:\\Temp\\context.json'],
  images: ['C:\\Temp\\selected.png'],
  files: ['C:\\Temp\\notes.txt'],
})

const streamedTranscript = [
  JSON.stringify({ type: 'assistant', requestId: 'request-1', timestamp: '2026-08-24T00:00:00Z', message: { usage: { input_tokens: 10, output_tokens: 2 }, content: [{ type: 'text', text: 'partial' }] } }),
  JSON.stringify({ type: 'assistant', requestId: 'request-1', timestamp: '2026-08-24T00:00:01Z', message: { usage: { input_tokens: 10, output_tokens: 8, cache_read_input_tokens: 20 }, content: [{ type: 'text', text: 'complete' }, { type: 'tool_use', id: 'task-1', name: 'Task', input: { description: 'Inspect tests' } }] } }),
  JSON.stringify({ type: 'user', timestamp: '2026-08-24T00:00:02Z', message: { content: [{ type: 'tool_result', tool_use_id: 'task-1', content: 'done' }] } }),
].join('\n')
const observed = parseClaudeTranscript(streamedTranscript, 'session-observed')
assert.equal(observed.filter(event => event.type === 'message').length, 1)
assert.ok(observed.some(event => event.type === 'subagent.updated' && event.status === 'running'))
assert.ok(observed.some(event => event.type === 'subagent.updated' && event.status === 'completed'))
assert.deepEqual(calculateClaudeTranscriptUsage(streamedTranscript), {
  inputTokens: 10,
  outputTokens: 8,
  cacheReadTokens: 20,
  cacheCreationTokens: 0,
  totalTokens: 38,
  messageCount: 2,
  durationMs: 1_000,
  estimated: false,
})

assert.deepEqual(resolveFiberSource({
  _debugStack: { stack: 'Error\n    at jsxDEV (http://127.0.0.1:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js:10:2)\n    at Card (http://127.0.0.1:5173/src/Card.tsx?t=1:42:7)' },
}), { fileName: 'src/Card.tsx', lineNumber: 42, columnNumber: 7 })

const pickerScript = buildVisualPickerBootstrap({
  endpoint: 'http://127.0.0.1:43123/v1/selection/session',
  token: 'ephemeral-test-token',
  workspace: { id: 'workspace-1', rootPath: '/repo', backend: 'local' },
})
assert.ok(pickerScript.length < 300_000)
assert.match(pickerScript, /X-Workbench-Token/)
assert.match(pickerScript, /Shift-click to add/)
assert.match(pickerScript, /Describe the change/)
assert.match(pickerScript, /deliverWithRetry/)
assert.match(pickerScript, /attempt < 3/)
assert.match(pickerScript, /2px dashed #60a5fa/)
assert.match(pickerScript, /pointermove/)
assert.match(pickerScript, /hover for blue outline|click to select/)
assert.match(pickerScript, /_debugStack/)
assert.doesNotThrow(() => new Function(pickerScript))
assert.doesNotThrow(() => new Function(buildVisualPickerRemoveScript('main > button')))
assert.doesNotThrow(() => new Function(buildVisualPickerStopScript()))

console.log('workbench-core: passed')
}

void main()
