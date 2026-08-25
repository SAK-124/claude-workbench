import { useCallback, useEffect, useRef, useState } from 'react'
import { host } from '../host-api'
import { settingsStore } from '../stores/settings-store'
import { workspaceStore } from '../stores/workspace-store'
import type { EnvVariable, TerminalInstance } from '../types'
import type { AgentPresetId } from '../types/agent-presets'
import { formatErrorMessage } from '../utils/error-message'
import { TerminalPanel } from './TerminalPanel'

interface ClaudeCliPanelProps {
  terminal: TerminalInstance
  isActive: boolean
  onClose: (id: string) => void
  workspaceId?: string
  forceOfficialPermissions?: boolean
  model?: string
  effort?: string
  permissionMode?: string
  onReadyChange?(ready: boolean): void
}

interface ClaudeCliPrepareResult {
  sessionId: string
  launchMode: 'resume' | 'session'
  settingsPath: string
  cliPath?: string
  nodePath?: string
  contextDir?: string
  mcpConfigPath?: string
  eventsPath?: string
}

interface ClaudeCliSessionEvent {
  terminalId?: string
  sessionId?: string
  hookEventName?: string
  timestamp?: number
}

interface WorktreeCreateResult {
  success?: boolean
  worktreePath?: string
  branchName?: string
  error?: string
}

const startedClaudeCliTokens = new Set<string>()

const DEFAULT_PTY_COLS = 100
const DEFAULT_PTY_ROWS = 30
const CLAUDE_MINIMUM_PTY_SIZE = { cols: DEFAULT_PTY_COLS, rows: DEFAULT_PTY_ROWS }

function mergeEnvVars(global: EnvVariable[] = [], workspace: EnvVariable[] = []): Record<string, string> {
  const result: Record<string, string> = {}
  for (const env of global) {
    if (env.enabled && env.key) result[env.key] = env.value
  }
  for (const env of workspace) {
    if (env.enabled && env.key) result[env.key] = env.value
  }
  return result
}

function buildClaudeLaunch(
  cliPath: string,
  settingsPath: string,
  sessionId: string,
  launchMode: 'resume' | 'session',
  nodePath: string | undefined,
  contextDir: string | undefined,
  mcpConfigPath: string | undefined,
  allowBypassPermissions: boolean,
  model: string | undefined,
  effort: string | undefined,
  permissionMode: string | undefined,
): { command: string, args: string[] } {
  const args = [
    '--settings',
    settingsPath,
    launchMode === 'resume' ? '--resume' : '--session-id',
    sessionId,
  ]
  if (allowBypassPermissions) {
    args.push('--dangerously-skip-permissions')
  }
  if (model?.trim()) args.push('--model', model.trim())
  if (effort?.trim() && effort !== 'auto') args.push('--effort', effort.trim())
  if (permissionMode?.trim()) args.push('--permission-mode', permissionMode.trim())
  if (contextDir) args.push('--add-dir', contextDir)
  if (mcpConfigPath) {
    args.push('--mcp-config', mcpConfigPath)
    args.push('--append-system-prompt', 'Claude Workbench provides a visible, workspace-isolated browser through the workbench-browser MCP server. Use those browser tools when the user asks you to open, inspect, test, navigate, click, type in, screenshot, or debug a web page. Never launch an operating-system browser with Start-Process, start, open, explorer, or an equivalent command; navigate the visible Workbench browser instead. Prefer an already-open localhost tab for this project, avoid duplicate development servers, inspect project scripts before starting one, and verify the URL responds before claiming it is running. Prefer installed Node tooling for static sites and do not assume the Windows Store python.exe alias is a working Python installation. Ask before submitting sensitive data or taking consequential actions on external sites.')
  }

  if (/\.js$/i.test(cliPath)) {
    return { command: nodePath || 'node', args: [cliPath, ...args] }
  }
  if (/\.(?:cmd|bat)$/i.test(cliPath)) {
    return { command: 'cmd.exe', args: ['/D', '/C', cliPath, ...args] }
  }
  return { command: cliPath, args }
}

async function waitForClaudeSessionStart(
  eventsPath: string | undefined,
  terminalId: string,
  sessionId: string,
  launchedAt: number,
  isCancelled: () => boolean,
): Promise<void> {
  if (!eventsPath) throw new Error('Claude readiness events were not configured.')
  const deadline = Date.now() + 45_000
  while (!isCancelled() && Date.now() < deadline) {
    const result = await host.fs.readFile(eventsPath).catch(() => null)
    const lines = result?.content?.split(/\r?\n/) || []
    const ready = lines.some(line => {
      if (!line.trim()) return false
      try {
        const event = JSON.parse(line) as ClaudeCliSessionEvent
        return event.terminalId === terminalId
          && event.sessionId === sessionId
          && event.hookEventName === 'SessionStart'
          && Number(event.timestamp || 0) >= launchedAt - 1_000
      } catch {
        return false
      }
    })
    if (ready) return
    await new Promise(resolve => window.setTimeout(resolve, 250))
  }
  if (!isCancelled()) throw new Error('Claude Code did not report a ready session within 45 seconds.')
}

function isClaudeCliPreset(value: TerminalInstance['agentPreset']): value is 'claude-cli' | 'claude-cli-worktree' {
  return value === 'claude-cli' || value === 'claude-cli-worktree'
}

export function ClaudeCliPanel({ terminal, isActive, onClose, workspaceId, forceOfficialPermissions = false, model, effort, permissionMode, onReadyChange }: Readonly<ClaudeCliPanelProps>) {
  const startedTokenRef = useRef<string | null>(null)
  const [readySize, setReadySize] = useState<{ cols: number, rows: number } | null>(null)
  const [ptyReady, setPtyReady] = useState(false)

  const handleReadySize = useCallback((size: { cols: number, rows: number }) => {
    const cols = Math.max(DEFAULT_PTY_COLS, Number.isFinite(size.cols) && size.cols > 0 ? Math.floor(size.cols) : DEFAULT_PTY_COLS)
    const rows = Math.max(DEFAULT_PTY_ROWS, Number.isFinite(size.rows) && size.rows > 0 ? Math.floor(size.rows) : DEFAULT_PTY_ROWS)
    setReadySize(prev => (prev?.cols === cols && prev.rows === rows ? prev : { cols, rows }))
  }, [])

  useEffect(() => {
    if (!isClaudeCliPreset(terminal.agentPreset)) return
    const token = `${terminal.id}:${terminal.claudeCliRestartToken ?? 0}`
    const ready = startedClaudeCliTokens.has(token)
    setPtyReady(ready)
    onReadyChange?.(ready)
  }, [onReadyChange, terminal.agentPreset, terminal.claudeCliRestartToken, terminal.id])

  useEffect(() => {
    if (!isClaudeCliPreset(terminal.agentPreset)) return
    if (!readySize) return
    const token = `${terminal.id}:${terminal.claudeCliRestartToken ?? 0}`
    if (startedClaudeCliTokens.has(token)) {
      startedTokenRef.current = token
      setPtyReady(true)
      return
    }
    if (startedTokenRef.current === token) return
    startedTokenRef.current = token
    let cancelled = false
    setPtyReady(false)
    onReadyChange?.(false)
    workspaceStore.setTerminalRuntimeError(terminal.id, undefined)

    const start = async () => {
      const settings = settingsStore.getSettings()
      const workspace = workspaceStore.getState().workspaces.find(w => w.id === terminal.workspaceId)
      const customEnv = mergeEnvVars(settings.globalEnvVars, workspace?.envVars)
      const preset = terminal.agentPreset as AgentPresetId
      const isWorktree = preset === 'claude-cli-worktree'
      let effectiveCwd = terminal.worktreePath || terminal.cwd || workspace?.folderPath || ''

      if (isWorktree && !terminal.worktreePath) {
        const wtResult = await host.worktree.create(
          terminal.id,
          terminal.cwd || workspace?.folderPath || effectiveCwd,
          settings.worktreePnpmInstallEnabled === true,
        ) as WorktreeCreateResult
        if (cancelled) return
        if (!wtResult.success || !wtResult.worktreePath) {
          throw new Error(wtResult.error || 'Failed to create Claude CLI worktree.')
        }
        effectiveCwd = wtResult.worktreePath
        workspaceStore.updateTerminalCwd(terminal.id, wtResult.worktreePath)
        workspaceStore.setTerminalWorktreeInfo(terminal.id, wtResult.worktreePath, wtResult.branchName)
        workspaceStore.setTerminalGeneratedTitle(terminal.id, 'Claude CLI (worktree)')
      }

      const prepared = await host.claude.prepareCliSession(
        terminal.id,
        workspaceId || terminal.workspaceId,
        effectiveCwd,
        preset,
        terminal.claudeCliSessionId,
      ) as ClaudeCliPrepareResult
      if (cancelled) return

      workspaceStore.setTerminalClaudeCliSessionId(terminal.id, prepared.sessionId)
      const cliPath = String(prepared.cliPath || await host.claude.getCliPath()).trim()
      if (!cliPath) {
        throw new Error('Claude CLI not found')
      }
      const launch = buildClaudeLaunch(
        cliPath,
        prepared.settingsPath,
        prepared.sessionId,
        prepared.launchMode,
        prepared.nodePath,
        prepared.contextDir,
        prepared.mcpConfigPath,
        forceOfficialPermissions ? false : settings.allowBypassPermissions,
        model,
        effort,
        permissionMode,
      )
      const launchedAt = Date.now()
      try {
        await host.pty.create({
          id: terminal.id,
          cwd: effectiveCwd,
          type: 'terminal',
          agentPreset: preset,
          command: launch.command,
          args: launch.args,
          cols: readySize.cols,
          rows: readySize.rows,
          customEnv: {
            ...customEnv,
            CLAUDE_CODE_NO_FLICKER: '1',
            MCP_TIMEOUT: '120000',
          },
          perTerminalHistory: settings.perTerminalHistory,
          historyKey: terminal.historyKey,
        })
        if (cancelled) return
        await waitForClaudeSessionStart(prepared.eventsPath, terminal.id, prepared.sessionId, launchedAt, () => cancelled)
        if (cancelled) return
        startedClaudeCliTokens.add(token)
        setPtyReady(true)
        onReadyChange?.(true)
        workspaceStore.setTerminalRuntimeError(terminal.id, undefined)
      } catch (err) {
        const message = formatErrorMessage(err, 'Claude Code could not create its terminal session.')
        if (!message.includes('already exists')) throw err
        if (cancelled) return
        await waitForClaudeSessionStart(prepared.eventsPath, terminal.id, prepared.sessionId, launchedAt, () => cancelled)
        if (cancelled) return
        startedClaudeCliTokens.add(token)
        setPtyReady(true)
        onReadyChange?.(true)
        workspaceStore.setTerminalRuntimeError(terminal.id, undefined)
      }
    }

    void start().catch(err => {
      if (cancelled) return
      startedTokenRef.current = null
      const message = formatErrorMessage(err, 'Claude Code failed to start. Retry from the Chat header or run Claude doctor.')
      setPtyReady(false)
      onReadyChange?.(false)
      workspaceStore.setTerminalRuntimeError(terminal.id, message)
      void host.debug.log(`[ClaudeCliPanel] failed to start ${terminal.id}: ${message}`).catch(() => {})
    })

    return () => {
      cancelled = true
      if (!startedClaudeCliTokens.has(token) && startedTokenRef.current === token) startedTokenRef.current = null
    }
  }, [
    terminal.id,
    terminal.agentPreset,
    terminal.claudeCliRestartToken,
    terminal.cwd,
    terminal.historyKey,
    terminal.worktreePath,
    terminal.workspaceId,
    readySize,
    workspaceId,
    forceOfficialPermissions,
    onReadyChange,
  ])

  return (
    <TerminalPanel
      terminalId={terminal.id}
      isActive={isActive}
      onClose={onClose}
      agentPreset={terminal.agentPreset}
      ptyReady={ptyReady}
      onReadySize={handleReadySize}
      minimumSize={CLAUDE_MINIMUM_PTY_SIZE}
    />
  )
}
