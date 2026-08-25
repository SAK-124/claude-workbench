import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const [script, packageRaw, sidecarPackageRaw, configRaw, cargoRaw, rootWorkspacePolicy, sidecarWorkspacePolicy, appCommands, capabilityRaw, workbenchSource, nativePreviewSource, mainSource, visualPickerSource, claudePanelSource, claudeRustSource, mainRustSource, ptyRustSource, fsRustSource, imageRustSource, gitRustSource, libRustSource, previewRustSource, hostContextSource] = await Promise.all([
  readFile(new URL('../scripts/windows-workbench.ps1', import.meta.url), 'utf8'),
  readFile(new URL('../package.json', import.meta.url), 'utf8'),
  readFile(new URL('../node-sidecar/package.json', import.meta.url), 'utf8'),
  readFile(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
  readFile(new URL('../src-tauri/Cargo.toml', import.meta.url), 'utf8'),
  readFile(new URL('../pnpm-workspace.yaml', import.meta.url), 'utf8'),
  readFile(new URL('../node-sidecar/pnpm-workspace.yaml', import.meta.url), 'utf8'),
  readFile(new URL('../src-tauri/src/commands/app.rs', import.meta.url), 'utf8'),
  readFile(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'),
  readFile(new URL('../renderer/src/workbench/WorkbenchApp.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../renderer/src/workbench/NativePreviewSurface.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../renderer/src/main.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../packages/visual-picker/src/bootstrap.ts', import.meta.url), 'utf8'),
  readFile(new URL('../renderer/src/components/ClaudeCliPanel.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../src-tauri/src/commands/claude.rs', import.meta.url), 'utf8'),
  readFile(new URL('../src-tauri/src/main.rs', import.meta.url), 'utf8'),
  readFile(new URL('../src-tauri/src/commands/pty.rs', import.meta.url), 'utf8'),
  readFile(new URL('../src-tauri/src/commands/fs.rs', import.meta.url), 'utf8'),
  readFile(new URL('../src-tauri/src/commands/image.rs', import.meta.url), 'utf8'),
  readFile(new URL('../src-tauri/src/commands/git.rs', import.meta.url), 'utf8'),
  readFile(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8'),
  readFile(new URL('../src-tauri/src/commands/preview.rs', import.meta.url), 'utf8'),
  readFile(new URL('../src-tauri/src/host_context.rs', import.meta.url), 'utf8'),
])
const pkg = JSON.parse(packageRaw)
const sidecarPackage = JSON.parse(sidecarPackageRaw)
const config = JSON.parse(configRaw)

for (const action of ['Doctor', 'Build', 'Run', 'Package']) {
  assert.match(script, new RegExp(`'${action}'`))
}
assert.match(script, /vcvars64\.bat/)
assert.match(script, /vswhere\.exe/)
assert.match(script, /x86_64-pc-windows-msvc/)
assert.match(script, /Microsoft Edge WebView2 Runtime/)
assert.match(script, /Claude Code was not found on PATH/)
assert.doesNotMatch(script, /Add-Failure 'official Claude Code CLI/)
assert.match(script, /\$env:OS -eq 'Windows_NT'/)
assert.doesNotMatch(script, /\$IsWindows/)
assert.match(script, /prepare:tauri-bundle:ci:lightweight/)
assert.match(script, /test:workbench-bundle-surface/)
for (const gate of [
  'test:host-api',
  'test:host-direct-calls',
  'test:host-claude-coverage',
  'test:sidecar',
  'test:tauri-rust',
  'test:tauri-capabilities',
  'test:tauri-version-sync',
  'test:tauri-windows-installer',
  'test:windows-workbench',
]) {
  assert.ok(script.includes(gate), `missing Windows gate ${gate}`)
}
assert.match(script, /--no-bundle/)
assert.match(script, /--bundles', 'nsis/)
assert.doesNotMatch(script, /beforeDevCommand/)
assert.doesNotMatch(script, /127\.0\.0\.1:5173/)
assert.doesNotMatch(script, /BetterAgentTerminal\.exe|better-agent-terminal\.exe/)

for (const name of ['windows:doctor', 'windows:build', 'windows:run', 'windows:package']) {
  assert.match(pkg.scripts[name], /windows-workbench\.ps1/)
}
assert.deepEqual(pkg.pnpm?.supportedArchitectures?.cpu, ['current'])
assert.equal(pkg.packageManager, 'pnpm@10.33.2')
assert.equal(sidecarPackage.packageManager, 'pnpm@10.33.2')
assert.equal(pkg.scripts['start:server'], undefined)
assert.equal(pkg.bin?.['bat-server'], undefined)
assert.equal(pkg.dependencies?.['@openai/codex'], undefined)
assert.equal(pkg.dependencies?.['@anthropic-ai/claude-code'], undefined)
assert.match(pkg.scripts['prepare:tauri-bundle'], /lightweight/)
assert.match(pkg.scripts['prepare:tauri-bundle:ci'], /lightweight/)
assert.match(pkg.scripts['tauri:build'], /lightweight/)
assert.match(pkg.scripts['tauri:build:ci'], /lightweight/)
assert.doesNotMatch(pkg.scripts['prepare:tauri-bundle:ci:lightweight'], /sync:runtime-catalog/)
for (const policy of [rootWorkspacePolicy, sidecarWorkspacePolicy]) {
  assert.match(policy, /cpu:\s*\n\s*- current/)
  assert.match(policy, /allowBuilds:/)
  for (const dependency of ['@vscode/ripgrep', '@lydell/node-pty', 'better-sqlite3', 'esbuild', 'sharp']) {
    assert.ok(policy.includes(dependency), `missing native build policy for ${dependency}`)
  }
}
assert.equal(config.productName, 'Claude Workbench')
assert.equal(config.mainBinaryName, 'ClaudeWorkbench')
assert.equal(config.identifier, 'com.claudeworkbench.desktop')
assert.equal(config.app.windows[0].title, 'Claude Workbench')
assert.equal(config.bundle.windows.nsis.installMode, 'currentUser')
assert.equal(config.bundle.createUpdaterArtifacts, false)
assert.match(cargoRaw, /tauri\s*=\s*\{[^\n]*features\s*=\s*\[[^\]]*"devtools"/)
assert.match(appCommands, /app_open_detached_preview/)
assert.match(appCommands, /detached-preview-/)
assert.match(appCommands, /renderer_url\("index\.html"\)/)
assert.ok(JSON.parse(capabilityRaw).windows.includes('detached-*'))
assert.ok(JSON.parse(capabilityRaw).permissions.includes('core:window:allow-close'))
assert.match(workbenchSource, /Projects & chats/)
assert.match(workbenchSource, /workbench:detached-visual-packet/)
assert.doesNotMatch(workbenchSource, /openExternal\(previewUrl\)/)
assert.match(mainSource, /getCurrentWebviewWindow\(\)\.label/)
assert.match(mainSource, /label\.startsWith\('detached-preview-'\)/)
assert.match(mainSource, /split\('--window-', 1\)/)
assert.match(appCommands, /--window-/)
assert.match(workbenchSource, /Delete .* from Claude Workbench/)
assert.match(workbenchSource, /const closeAgentChat[\s\S]{0,500}host\.dialog\.confirm/)
assert.doesNotMatch(workbenchSource, /const closeAgentChat[\s\S]{0,500}window\.confirm/)
assert.match(workbenchSource, /sendToClaude\(prompt, \{ immediate: true \}\)/)
assert.match(workbenchSource, /buildVisualPickerClearScript/)
assert.match(workbenchSource, /MAX_BROWSER_TABS = 10/)
assert.match(workbenchSource, /LARGE_PASTE_THRESHOLD = 10_000/)
assert.match(workbenchSource, /saveTempDataUrl/)
assert.match(workbenchSource, /saveTempText/)
assert.match(workbenchSource, /Browser tabs/)
assert.match(workbenchSource, /inspectableBrowserUrl/)
assert.doesNotMatch(workbenchSource, />Terminal</)
assert.match(workbenchSource, /activeSurfaceAvailable && activeBrowserTab/)
assert.doesNotMatch(workbenchSource, /activeSurfaceAvailable && activeBrowserTab && !previewObscured/)
assert.doesNotMatch(workbenchSource, /visible=\{!previewObscured\}/)
assert.doesNotMatch(workbenchSource, /browserTabs\.filter\(tab => tab\.kind === 'browser'\)\.map/)
assert.match(workbenchSource, /wb-chat-typing/)
assert.doesNotMatch(workbenchSource, /Sent to Claude\. Waiting for its response/)
assert.match(workbenchSource, /monacoLoader\.config\(\{ monaco \}\)/, 'Monaco must load from the packaged application instead of a blocked CDN')
assert.match(workbenchSource, /MonacoEnvironment/, 'packaged Monaco must provide local language workers')
assert.match(workbenchSource, /Show the live read-only Claude Code session/, 'Claude Chat must expose its live structured-session trace')
assert.match(nativePreviewSource, /lifecycleRef/)
assert.match(nativePreviewSource, /await child\.hide\(\)/)
assert.match(nativePreviewSource, /await child\.close\(\)/)
assert.match(nativePreviewSource, /MutationObserver\(schedulePosition\)/)
assert.match(visualPickerSource, /outline: '2px dashed #60a5fa'/)
assert.match(visualPickerSource, /position: 'fixed', top: '0', left: '0'/)
assert.match(visualPickerSource, /const padding = 0/)
assert.match(visualPickerSource, /140ms cubic-bezier/)
assert.match(visualPickerSource, /deliverWithRetry/)
assert.doesNotMatch(visualPickerSource, /void send\(\)/)
for (const multiWebviewCommandSource of [ptyRustSource, gitRustSource]) {
  assert.doesNotMatch(multiWebviewCommandSource, /window: WebviewWindow/)
  assert.match(multiWebviewCommandSource, /window: Webview/)
  assert.match(multiWebviewCommandSource, /webview\.window\(\)\.label\(\)/)
}
assert.match(fsRustSource, /pub async fn fs_read_file\(app: AppHandle, window: Webview/)
assert.match(imageRustSource, /pub async fn image_read_as_data_url\([\s\S]*window: Webview/)
assert.match(claudeRustSource, /pub async fn workbench_claude_session_read\([\s\S]*window: Webview/)
assert.doesNotMatch(claudeRustSource, /window: WebviewWindow/, 'Claude commands must remain callable when embedded preview webviews exist')
for (const command of ['claude_start_session', 'claude_send_message', 'claude_stop_session', 'claude_abort_session', 'claude_get_session_state', 'claude_set_permission_mode', 'claude_set_model', 'claude_set_effort', 'claude_resume_session', 'claude_resolve_permission', 'claude_resolve_ask_user']) {
  assert.match(claudeRustSource, new RegExp(`pub async fn ${command}\\([\\s\\S]{0,260}?window: Webview,`), `${command} must accept the invoking webview`)
}
assert.match(claudeRustSource, /webview\.window\(\)\.label\(\)/)
assert.match(workbenchSource, /\[WorkbenchClaude\]/)
assert.match(workbenchSource, /transport\.acknowledged/)
assert.match(workbenchSource, /transport\.failed/)
assert.match(claudePanelSource, /--mcp-config/)
assert.match(claudePanelSource, /MCP_TIMEOUT/)
assert.match(claudePanelSource, /args\.push\('--model', model\.trim\(\)\)/)
assert.match(claudePanelSource, /args\.push\('--effort', effort\.trim\(\)\)/)
assert.match(claudePanelSource, /args\.push\('--permission-mode', permissionMode\.trim\(\)\)/)
assert.match(claudePanelSource, /waitForClaudeSessionStart/)
assert.doesNotMatch(workbenchSource, /pty\.write\([^\n]*\/model/)
assert.doesNotMatch(workbenchSource, /host\.pty\.write\(terminalId, prompt\)/)
assert.match(workbenchSource, /host\.claude\.sendMessage/)
assert.match(workbenchSource, /mcpConfigPath/)
assert.match(workbenchSource, /Workbench browser connected to Claude Chat/)
assert.match(workbenchSource, /host\.claude\.abortSession/)
assert.match(workbenchSource, /onPermissionRequest/)
assert.match(workbenchSource, /onAskUser/)
assert.match(workbenchSource, /resolvePermission/)
assert.match(workbenchSource, /resolveAskUser/)
assert.match(workbenchSource, /Accept plan & implement/)
assert.match(workbenchSource, /Open full plan in editor/)
assert.match(workbenchSource, /setMarkdownPreview\(true\)/)
assert.match(workbenchSource, /agentTerminal\?\.agentParams\?\.claudeCliEffort/)
assert.match(workbenchSource, /updateTerminalModel\(agentTerminal\.id, model\)/)
assert.match(workbenchSource, /updateTerminalAgentParams\(agentTerminal\.id, \{ claudeCliEffort: effort \}\)/)
assert.match(workbenchSource, /updateTerminalPermissionMode\(agentTerminal\.id, permissionMode\)/)
assert.match(workbenchSource, /bypassPermissions: 'Full access'/)
assert.match(workbenchSource, /options=\{\['acceptEdits', 'bypassPermissions', 'plan', 'auto'\]\}/)
assert.doesNotMatch(workbenchSource, /options=\{\[[^\]]*'dontAsk'/)
assert.match(workbenchSource, /composerFiles\.length === 0/)
assert.match(workbenchSource, /Opening Windows file picker/)
assert.match(claudeRustSource, /chrome-devtools-mcp@1\.7\.0/)
assert.match(claudeRustSource, /--autoConnect/)
assert.match(claudeRustSource, /--blockedUrlPattern=http:\/\/tauri\.localhost\/\*/)
assert.match(claudeRustSource, /app\.webview_user_data_dir\(\)/)
assert.match(hostContextSource, /app_local_data_dir\(\)/)
assert.match(hostContextSource, /join\("EBWebView"\)/)
assert.match(sidecarPackageRaw + await readFile(new URL('../node-sidecar/src/handlers/claude-send.mjs', import.meta.url), 'utf8'), /application shell is technically excluded from that MCP server/)
assert.match(libRustSource, /shell_navigation_guard::init\(\)/)
assert.match(workbenchSource, /const activeSurfaceAvailable = !!activeBrowserTab/)
assert.match(workbenchSource, /visible=\{activeSurfaceVisible\}/)
assert.match(mainRustSource, /--remote-debugging-port=0/)
assert.match(libRustSource, /apply_workbench_window_icon/)
assert.match(libRustSource, /window\.set_icon\(icon\.clone\(\)\)/)
assert.match(previewRustSource, /Page\.captureScreenshot/)
assert.match(previewRustSource, /workbench_preview_capture/)
assert.match(workbenchSource, /const padding = 8/)
assert.match(workbenchSource, /captureRenderedPreview/)
assert.match(workbenchSource, /buildVisualPickerPrepareNativeCaptureScript/)

console.log('windows-workbench: passed')
