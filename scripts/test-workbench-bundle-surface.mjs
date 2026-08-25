import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const dist = join(root, 'dist-tauri')
const assets = join(dist, 'assets')
const index = await readFile(join(dist, 'index.html'), 'utf8')
const files = (await readdir(assets)).filter(file => file.endsWith('.js'))
assert.ok(files.length > 0, 'Workbench production assets have not been built')

const source = `${index}\n${(await Promise.all(files.map(file => readFile(join(assets, file), 'utf8')))).join('\n')}`
for (const forbidden of [
  'remote_start_server',
  'tunnel_get_connection',
  'codex_account_login',
  'codex_unified_migrate',
  'claude_set_codex',
  'claude_get_supported_codex',
  'claude_auth_status',
  'claude_channel_get_capabilities',
  'claude_cli_get_capabilities',
  'Codex Agent',
  'Codex CLI',
  'runtime_install',
  'update_check_native',
  'Better Agent Terminal',
  'CodexAgentPanel',
]) {
  assert.ok(!source.includes(forbidden), `removed legacy surface leaked into Workbench bundle: ${forbidden}`)
}
for (const required of [
  'claude_start_session',
  'claude_resume_session',
  'claude_send_message',
  'claude_get_session_state',
  'claude_abort_session',
]) {
  assert.ok(source.includes(required), `required structured Claude surface missing from Workbench bundle: ${required}`)
}
assert.doesNotMatch(index, /https?:\/\/127\.0\.0\.1:5173/, 'production desktop must not reference a Vite server')
assert.match(index, /<script[^>]+src="\.\/assets\//, 'production desktop must load bundled renderer assets')

console.log(`workbench-bundle-surface: ${files.length} JavaScript assets contain no removed BAT provider/network UI`)
