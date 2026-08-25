import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = relative => readFile(new URL(`../${relative}`, import.meta.url), 'utf8')

const [capabilityRaw, configRaw, mainSource, hostSource, tauriMainSource, cargoSource, claudeSource, cliPanelSource, workbenchSource, previewSource, rendererHostSource] = await Promise.all([
  read('src-tauri/capabilities/default.json'),
  read('src-tauri/tauri.conf.json'),
  read('renderer/src/main.tsx'),
  read('src-tauri/src/lib.rs'),
  read('src-tauri/src/main.rs'),
  read('src-tauri/Cargo.toml'),
  read('src-tauri/src/commands/claude.rs'),
  read('renderer/src/components/ClaudeCliPanel.tsx'),
  read('renderer/src/workbench/WorkbenchApp.tsx'),
  read('src-tauri/src/commands/preview.rs'),
  read('renderer/src/host-api.ts'),
])

const capability = JSON.parse(capabilityRaw)
const config = JSON.parse(configRaw)
const csp = config.app?.security?.csp || ''

assert.equal(config.productName, 'Claude Workbench')
assert.equal(config.bundle?.createUpdaterArtifacts, false, 'pilot builds must not create updater artifacts')
assert.equal(config.plugins?.updater, undefined, 'pilot builds must not configure a network updater')
assert.doesNotMatch(await readFile(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'), /updater:/, 'renderer capabilities must not expose updater access')
assert.match(csp, /object-src 'none'/)
assert.match(csp, /base-uri 'none'/)
assert.match(csp, /form-action 'none'/)
assert.doesNotMatch(csp, /connect-src[^;]*https:\/\/(?!127\.0\.0\.1|localhost)/, 'renderer CSP must not allow remote HTTPS connections')
assert.doesNotMatch(csp, /frame-src[^;]*https:\/\/(?!127\.0\.0\.1|localhost)/, 'preview frames must be loopback-only')

const windows = capability.windows || []
assert.ok(windows.includes('main'))
assert.ok(!windows.some(label => label.includes('workbench-preview')), 'untrusted preview labels must receive no Tauri capability')

assert.match(mainSource, /return <WorkbenchApp \/>/)
assert.doesNotMatch(mainSource, /from '\.\/App'/, 'the legacy BAT/provider UI must be compile-disabled from the Workbench entry point')
assert.doesNotMatch(mainSource, /legacyRequested|route === 'legacy'/, 'the production entry point must not expose a legacy renderer route')
assert.doesNotMatch(hostSource, /remote_cmd::spawn_auto_start_remote_server\s*\(/, 'remote access must never auto-start')
assert.doesNotMatch(hostSource, /remote_cmd::remote_(?:start_server|connect|test_connection)/, 'BAT remote IPC must not be registered')
assert.doesNotMatch(hostSource, /tunnel_cmd::tunnel_get_connection/, 'BAT mobile tunnel IPC must not be registered')
assert.doesNotMatch(tauriMainSource, /run_headless_server_cli/, 'the desktop binary must not expose BAT headless-server mode')
assert.doesNotMatch(cargoSource, /name\s*=\s*"bat-server"/, 'the BAT remote-server binary must not be a build target')
assert.doesNotMatch(hostSource, /codex_state\.init_unified_on_startup/, 'Workbench must not initialize or migrate Codex accounts')
assert.doesNotMatch(hostSource, /snapshot_active_identity_on_exit/, 'Workbench must not read or rewrite Codex account state at shutdown')
assert.doesNotMatch(hostSource, /runtime_cmd::runtime_(?:get_status|install|clear_managed)/, 'managed provider runtimes must not be exposed')
assert.doesNotMatch(hostSource, /claude_usage::agent_usage_(?:snapshot|peek)/, 'credential-backed BAT usage polling IPC must not be exposed')
assert.doesNotMatch(hostSource, /(?:fugu_cmd|claude_cmd)::codex_/, 'Codex provider/account IPC must not be registered')
assert.doesNotMatch(hostSource, /claude_cmd::claude_(?:get_supported_codex|set_codex)/, 'Codex controls must not be registered through Claude IPC')
assert.doesNotMatch(hostSource, /claude_cmd::claude_(?:auth|account|client_resume)/, 'Native Workbench must not register Claude account-management or remote-client IPC')
for (const command of ['start_session', 'resume_session', 'send_message', 'abort_session', 'get_session_state', 'resolve_permission', 'resolve_ask_user']) {
  assert.match(hostSource, new RegExp(`claude_cmd::claude_${command}`), `structured Claude chat must register ${command}`)
}
assert.doesNotMatch(hostSource, /claude_(?:channel|cli)_cmd::/, 'policy-disabled structured bridges must not be registered in the Native pilot')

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
assert.match(workbenchSource, /onPermissionRequest/, 'Workbench must surface Claude permission requests')
assert.match(workbenchSource, /onAskUser/, 'Workbench must surface Claude clarification questions')
assert.match(workbenchSource, /resolvePermission/, 'Workbench must answer permissions through the structured Claude session')
assert.match(workbenchSource, /resolveAskUser/, 'Workbench must answer questions through the structured Claude session')
const productionStart = rendererHostSource.indexOf("if (key === 'startSession')", rendererHostSource.indexOf('Production Workbench structured session surface'))
const productionResume = rendererHostSource.indexOf("if (key === 'resumeSession')", productionStart)
const productionSend = rendererHostSource.indexOf("if (key === 'sendMessage')", productionResume)
const legacyCutoff = rendererHostSource.indexOf('if (!WORKBENCH_LEGACY_CLAUDE_TEST_SURFACES)', productionSend)
assert.ok(productionStart >= 0 && productionResume > productionStart && productionSend > productionResume, 'production Workbench must explicitly expose its structured Claude routes')
assert.ok(legacyCutoff > productionSend, 'production structured Claude transport must be routed before the legacy cutoff')
assert.doesNotMatch(workbenchSource, /host\.pty\.write\(terminalId, prompt\)/, 'Workbench chat must not bypass structured permissions through PTY keystrokes')
assert.match(previewSource, /TcpListener::bind\(\("127\.0\.0\.1", 0\)\)/, 'visual bridge must bind an ephemeral loopback port')
assert.match(previewSource, /x-workbench-token/)
assert.match(previewSource, /origin != allowed_origin/)
assert.match(previewSource, /MAX_VISUAL_PACKET_BYTES/)
assert.match(previewSource, /stop_all/)
assert.match(workbenchSource, /workbench:visual-packet|onVisualPacket/)

console.log('workbench-security: passed')
