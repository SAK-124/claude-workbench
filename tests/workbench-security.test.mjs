import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = relative => readFile(new URL(`../${relative}`, import.meta.url), 'utf8')

const [capabilityRaw, configRaw, mainSource, hostSource, claudeSource, cliPanelSource, workbenchSource, previewSource] = await Promise.all([
  read('src-tauri/capabilities/default.json'),
  read('src-tauri/tauri.conf.json'),
  read('renderer/src/main.tsx'),
  read('src-tauri/src/lib.rs'),
  read('src-tauri/src/commands/claude.rs'),
  read('renderer/src/components/ClaudeCliPanel.tsx'),
  read('renderer/src/workbench/WorkbenchApp.tsx'),
  read('src-tauri/src/commands/preview.rs'),
])

const capability = JSON.parse(capabilityRaw)
const config = JSON.parse(configRaw)
const csp = config.app?.security?.csp || ''

assert.equal(config.productName, 'Claude Workbench')
assert.equal(config.bundle?.createUpdaterArtifacts, false, 'pilot builds must not create updater artifacts')
assert.match(csp, /object-src 'none'/)
assert.match(csp, /base-uri 'none'/)
assert.match(csp, /form-action 'none'/)
assert.doesNotMatch(csp, /connect-src[^;]*https:\/\/(?!127\.0\.0\.1|localhost)/, 'renderer CSP must not allow remote HTTPS connections')
assert.doesNotMatch(csp, /frame-src[^;]*https:\/\/(?!127\.0\.0\.1|localhost)/, 'preview frames must be loopback-only')

const windows = capability.windows || []
assert.ok(windows.includes('main'))
assert.ok(!windows.some(label => label.includes('workbench-preview')), 'untrusted preview labels must receive no Tauri capability')

assert.match(mainSource, /windowId === 'main' \|\| !windowId \? 'workbench' : 'legacy'/)
assert.match(mainSource, /if \(route === 'legacy'\)/, 'legacy BAT must require the explicit route or a non-main window')
assert.doesNotMatch(hostSource, /remote_cmd::spawn_auto_start_remote_server\s*\(/, 'remote access must never auto-start')

const workbenchOverride = claudeSource.indexOf('CLAUDE_WORKBENCH_CLAUDE_BIN')
const persistedSelection = claudeSource.indexOf('workbench_claude_runtime_path(app)')
const systemDiscovery = claudeSource.indexOf('resolve_system_claude_cli_path(target_os)')
const compatibilityGate = claudeSource.indexOf('CLAUDE_WORKBENCH_ALLOW_BUNDLED')
const legacyOverride = claudeSource.indexOf('BAT_SIDECAR_CLAUDE_BIN')
assert.ok(workbenchOverride >= 0)
assert.ok(workbenchOverride < persistedSelection)
assert.ok(persistedSelection < systemDiscovery)
assert.ok(systemDiscovery < compatibilityGate)
assert.ok(compatibilityGate < legacyOverride, 'legacy BAT binary override must stay behind explicit compatibility opt-in')

assert.match(cliPanelSource, /forceOfficialPermissions \? false : settings\.allowBypassPermissions/)
assert.match(workbenchSource, /forceOfficialPermissions/, 'Workbench must force the official Claude permission flow')
assert.match(previewSource, /TcpListener::bind\(\("127\.0\.0\.1", 0\)\)/, 'visual bridge must bind an ephemeral loopback port')
assert.match(previewSource, /x-workbench-token/)
assert.match(previewSource, /origin != allowed_origin/)
assert.match(previewSource, /MAX_VISUAL_PACKET_BYTES/)
assert.match(previewSource, /stop_all/)
assert.match(workbenchSource, /workbench:visual-packet|onVisualPacket/)

console.log('workbench-security: passed')
