import Editor, { DiffEditor, type BeforeMount } from '@monaco-editor/react'
import {
  ArrowClockwise,
  BracketsCurly,
  CaretDown,
  CaretRight,
  Check,
  Code,
  Command,
  Desktop,
  File,
  FloppyDisk,
  FolderOpen,
  Gear,
  GitBranch,
  Globe,
  MagnifyingGlass,
  Play,
  Robot,
  SelectionForeground,
  SidebarSimple,
  Stop,
  Terminal,
  Warning,
  X,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { detectProject, type ProjectIntelligence } from '../../../packages/preview/src/project-intelligence'
import { isEditableTextPath, languageForPath } from '../../../packages/editor/src'
import {
  sanitizeVisualPacket,
  validateProtocolVersion,
  type CheckpointManifestV1,
  type VisualContextPacketV1,
} from '../../../packages/shared-protocol/src'
import { prepareNativePrompt } from '../../../packages/claude-bridge/src'
import { buildVisualPickerBootstrap, buildVisualPickerStopScript } from '../../../packages/visual-picker/src/bootstrap'
import { ClaudeCliPanel } from '../components/ClaudeCliPanel'
import { TerminalPanel } from '../components/TerminalPanel'
import { getHostKind, host } from '../host-api'
import { workspaceStore } from '../stores/workspace-store'
import type { TerminalInstance, Workspace } from '../types'
import { NativePreviewSurface } from './NativePreviewSurface'

type ExplorerMode = 'files' | 'search' | 'git'
type CenterMode = 'editor' | 'preview' | 'diff'
type BottomMode = 'terminal' | 'problems' | 'output' | 'activity'
type PreviewState = 'idle' | 'starting' | 'running' | 'stopped' | 'failed'

interface EditorDocument {
  path: string
  name: string
  content: string
  savedContent: string
  sha256?: string
  dirty: boolean
  loading: boolean
  error?: string
  mediaUrl?: string
  kind: 'text' | 'image' | 'pdf' | 'unsupported'
}

interface GitFile {
  status: string
  file: string
}

interface TreeEntry {
  name: string
  path: string
  isDirectory: boolean
}

interface PreviewConfiguration {
  command: string
  args: string[]
  display: string
  cwd: string
  url: string
}

interface PreviewBridgeInfo {
  sessionId: string
  endpoint: string
  token: string
  protocolVersion: string
}

interface CheckpointHostResult {
  ok: boolean
  manifest?: CheckpointManifestV1
  restored?: string[]
  conflicts?: string[]
  skipped?: string[]
  error?: string
}

interface ClaudeRuntimeResult {
  ok: boolean
  path?: string
  version?: string
  error?: string
}

const PREVIEW_VIEWPORTS = [375, 768, 1024, 1440] as const
const EMPTY_INTELLIGENCE: ProjectIntelligence = {
  framework: 'Unknown',
  language: 'Unknown',
  packageManager: 'unknown',
  styling: [],
  tests: [],
  defaultUrl: 'http://127.0.0.1:5173',
  isMonorepo: false,
  evidence: [],
}

function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1) || path
}

function joinPath(root: string, name: string): string {
  const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  return `${root.replace(/[\\/]+$/, '')}${separator}${name}`
}

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r/g, '')
}

function isLoopbackUrl(value: string): boolean {
  try {
    const parsed = new URL(value)
    return ['http:', 'https:'].includes(parsed.protocol)
      && ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname)
  } catch {
    return false
  }
}

function splitCommandLine(value: string): string[] {
  const parts: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let escaped = false
  for (const char of value.trim()) {
    if (escaped) {
      current += char
      escaped = false
      continue
    }
    if (char === '\\' && quote !== "'") {
      escaped = true
      continue
    }
    if (char === '"' || char === "'") {
      if (quote === char) quote = null
      else if (!quote) quote = char
      else current += char
      continue
    }
    if (/\s/.test(char) && !quote) {
      if (current) parts.push(current)
      current = ''
      continue
    }
    current += char
  }
  if (escaped) current += '\\'
  if (quote) throw new Error('Preview command contains an unmatched quote.')
  if (current) parts.push(current)
  return parts
}

function useWorkspaceState() {
  return useSyncExternalStore(
    listener => workspaceStore.subscribe(listener),
    () => workspaceStore.getState(),
  )
}

const configureMonaco: BeforeMount = monaco => {
  monaco.editor.defineTheme('claude-workbench-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#151717',
      'editor.foreground': '#d8ddda',
      'editorLineNumber.foreground': '#606865',
      'editorLineNumber.activeForeground': '#aeb7b2',
      'editor.selectionBackground': '#28564588',
      'editor.inactiveSelectionBackground': '#25453866',
      'editorCursor.foreground': '#77bda5',
      'editorIndentGuide.background1': '#262b29',
      'editorIndentGuide.activeBackground1': '#46504c',
      'editorWidget.background': '#1d201f',
      'editorWidget.border': '#343a37',
      'editorHoverWidget.background': '#1d201f',
      'editorHoverWidget.border': '#343a37',
    },
  })
}

function FileTreeNode({ entry, depth, onOpen }: Readonly<{
  entry: TreeEntry
  depth: number
  onOpen(path: string): void
}>) {
  const [expanded, setExpanded] = useState(false)
  const [children, setChildren] = useState<TreeEntry[]>([])
  const [loading, setLoading] = useState(false)

  const toggle = async () => {
    if (!entry.isDirectory) {
      onOpen(entry.path)
      return
    }
    const next = !expanded
    setExpanded(next)
    if (next && children.length === 0 && !loading) {
      setLoading(true)
      try {
        setChildren(await host.fs.readdir(entry.path))
      } catch (error) {
        void host.debug.log(`[Workbench] directory read failed ${entry.path}: ${String(error)}`).catch(() => {})
      } finally {
        setLoading(false)
      }
    }
  }

  return (
    <div className="wb-tree-node">
      <button
        className="wb-tree-row"
        style={{ paddingLeft: 8 + depth * 13 }}
        onClick={() => { void toggle() }}
        title={entry.path}
      >
        {entry.isDirectory
          ? expanded ? <CaretDown size={12} /> : <CaretRight size={12} />
          : <span className="wb-tree-spacer" />}
        {entry.isDirectory ? <FolderOpen size={15} /> : <File size={14} />}
        <span>{entry.name}</span>
        {loading && <span className="wb-inline-loader" />}
      </button>
      {expanded && children.map(child => (
        <FileTreeNode key={child.path} entry={child} depth={depth + 1} onOpen={onOpen} />
      ))}
    </div>
  )
}

function Explorer({
  workspace,
  mode,
  onMode,
  onOpen,
  gitFiles,
  onRefreshGit,
}: Readonly<{
  workspace: Workspace
  mode: ExplorerMode
  onMode(mode: ExplorerMode): void
  onOpen(path: string): void
  gitFiles: GitFile[]
  onRefreshGit(): void
}>) {
  const [entries, setEntries] = useState<TreeEntry[]>([])
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<TreeEntry[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void host.fs.readdir(workspace.folderPath)
      .then((value: TreeEntry[]) => { if (!cancelled) setEntries(value) })
      .catch((error: unknown) => {
        void host.debug.log(`[Workbench] root read failed: ${String(error)}`).catch(() => {})
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [workspace.folderPath])

  useEffect(() => {
    if (!query.trim()) {
      setResults([])
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void host.fs.search(workspace.folderPath, query.trim(), true)
        .then((value: TreeEntry[]) => { if (!cancelled) setResults(value.slice(0, 200)) })
        .catch(() => { if (!cancelled) setResults([]) })
    }, 160)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, workspace.folderPath])

  return (
    <aside className="wb-explorer" aria-label="Workspace explorer">
      <div className="wb-panel-title-row">
        <span>{mode === 'files' ? 'Explorer' : mode === 'search' ? 'Search' : 'Source control'}</span>
        {mode === 'git' && (
          <button className="wb-icon-button" title="Refresh Git status" onClick={onRefreshGit}>
            <ArrowClockwise size={14} />
          </button>
        )}
      </div>
      <div className="wb-explorer-tabs" role="tablist">
        <button className={mode === 'files' ? 'active' : ''} onClick={() => onMode('files')} title="Files">
          <SidebarSimple size={16} />
        </button>
        <button className={mode === 'search' ? 'active' : ''} onClick={() => onMode('search')} title="Search">
          <MagnifyingGlass size={16} />
        </button>
        <button className={mode === 'git' ? 'active' : ''} onClick={() => onMode('git')} title="Source control">
          <GitBranch size={16} />
          {gitFiles.length > 0 && <span className="wb-count">{gitFiles.length}</span>}
        </button>
      </div>
      {mode === 'files' && (
        <div className="wb-tree" role="tree">
          <div className="wb-workspace-label" title={workspace.folderPath}>{workspace.alias || workspace.name}</div>
          {loading
            ? <div className="wb-empty-copy">Reading workspace…</div>
            : entries.map(entry => <FileTreeNode key={entry.path} entry={entry} depth={0} onOpen={onOpen} />)}
        </div>
      )}
      {mode === 'search' && (
        <div className="wb-search-panel">
          <label className="wb-search-box">
            <MagnifyingGlass size={14} />
            <input autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder="Find files" />
          </label>
          <div className="wb-result-list">
            {query && results.length === 0 && <div className="wb-empty-copy">No matching files</div>}
            {results.map(result => (
              <button key={result.path} onClick={() => onOpen(result.path)} title={result.path}>
                <File size={14} />
                <span>{result.name}</span>
                <small>{result.path.replace(workspace.folderPath, '').replace(/^[\\/]/, '')}</small>
              </button>
            ))}
          </div>
        </div>
      )}
      {mode === 'git' && (
        <div className="wb-result-list wb-git-list">
          {gitFiles.length === 0 && <div className="wb-empty-copy"><Check size={15} /> Working tree is clean</div>}
          {gitFiles.map(file => (
            <button key={`${file.status}:${file.file}`} onClick={() => onOpen(joinPath(workspace.folderPath, file.file))}>
              <span className="wb-git-status">{file.status.trim() || 'M'}</span>
              <span>{basename(file.file)}</span>
              <small>{file.file}</small>
            </button>
          ))}
        </div>
      )}
    </aside>
  )
}

function CommandPalette({
  open,
  workspace,
  onClose,
  onOpenFile,
  commands,
}: Readonly<{
  open: boolean
  workspace: Workspace
  onClose(): void
  onOpenFile(path: string): void
  commands: { label: string; detail?: string; run(): void }[]
}>) {
  const [query, setQuery] = useState('')
  const [files, setFiles] = useState<TreeEntry[]>([])
  useEffect(() => {
    if (!open) {
      setQuery('')
      setFiles([])
      return
    }
    const handler = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose, open])
  useEffect(() => {
    if (!open || !query.trim()) {
      setFiles([])
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void host.fs.search(workspace.folderPath, query.trim(), true)
        .then((value: TreeEntry[]) => { if (!cancelled) setFiles(value.slice(0, 12)) })
        .catch(() => {})
    }, 120)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, query, workspace.folderPath])
  if (!open) return null
  const matchedCommands = commands.filter(command => command.label.toLowerCase().includes(query.toLowerCase())).slice(0, 8)
  return (
    <div className="wb-command-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
      <div className="wb-command-palette" role="dialog" aria-label="Command palette">
        <label>
          <Command size={18} />
          <input autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder="Type a command or file name" />
          <kbd>Esc</kbd>
        </label>
        <div className="wb-command-results">
          {matchedCommands.map(command => (
            <button key={command.label} onClick={() => { command.run(); onClose() }}>
              <span>{command.label}</span>
              {command.detail && <small>{command.detail}</small>}
            </button>
          ))}
          {files.map(file => (
            <button key={file.path} onClick={() => { onOpenFile(file.path); onClose() }}>
              <span>{file.name}</span>
              <small>{file.path.replace(workspace.folderPath, '').replace(/^[\\/]/, '')}</small>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

function EmptyWorkbench({ onOpen }: Readonly<{ onOpen(): void }>) {
  return (
    <div className="wb-empty-root">
      <div className="wb-wordmark"><BracketsCurly size={24} weight="duotone" /> Claude Workbench</div>
      <div className="wb-empty-intro">
        <p className="wb-eyebrow">Local-first desktop IDE</p>
        <h1>Bring a repository.<br />Keep the work visible.</h1>
        <p>Open a local project to edit, run its preview, work with your installed Claude Code, and review every change in one place.</p>
        <button className="wb-primary-button" onClick={onOpen}><FolderOpen size={17} /> Open repository</button>
        <div className="wb-safety-note"><Check size={14} /> Claude authentication stays in the official CLI.</div>
      </div>
    </div>
  )
}

export function WorkbenchApp() {
  const state = useWorkspaceState()
  const [loaded, setLoaded] = useState(false)
  const [explorerMode, setExplorerMode] = useState<ExplorerMode>('files')
  const [centerMode, setCenterMode] = useState<CenterMode>('editor')
  const [bottomMode, setBottomMode] = useState<BottomMode>('terminal')
  const [bottomOpen, setBottomOpen] = useState(false)
  const [documents, setDocuments] = useState<EditorDocument[]>([])
  const [activePath, setActivePath] = useState<string | null>(null)
  const [gitFiles, setGitFiles] = useState<GitFile[]>([])
  const [gitDiff, setGitDiff] = useState('')
  const [branch, setBranch] = useState<string | null>(null)
  const [intelligence, setIntelligence] = useState<ProjectIntelligence>(EMPTY_INTELLIGENCE)
  const [intelligenceLoading, setIntelligenceLoading] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [previewState, setPreviewState] = useState<PreviewState>('idle')
  const [previewUrl, setPreviewUrl] = useState('http://127.0.0.1:5173')
  const [previewWidth, setPreviewWidth] = useState<number>(1024)
  const [previewReloadToken, setPreviewReloadToken] = useState(0)
  const [previewOutput, setPreviewOutput] = useState('')
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewCommand, setPreviewCommand] = useState('')
  const [previewSettingsOpen, setPreviewSettingsOpen] = useState(false)
  const [previewStatus, setPreviewStatus] = useState('Not started')
  const [designMode, setDesignMode] = useState(false)
  const [designModeStatus, setDesignModeStatus] = useState('Waiting for preview')
  const [previewWebviewLabel, setPreviewWebviewLabel] = useState<string | null>(null)
  const [visualPacket, setVisualPacket] = useState<VisualContextPacketV1 | null>(null)
  const [showPayload, setShowPayload] = useState(false)
  const [includeVisualContext, setIncludeVisualContext] = useState(true)
  const [claudeStarted, setClaudeStarted] = useState(false)
  const [composer, setComposer] = useState('')
  const [composerStatus, setComposerStatus] = useState<string | null>(null)
  const [checkpoint, setCheckpoint] = useState<CheckpointManifestV1 | null>(null)
  const [checkpointConflicts, setCheckpointConflicts] = useState<string[]>([])
  const [checkpointBusy, setCheckpointBusy] = useState(false)
  const [claudePath, setClaudePath] = useState<string | null>(null)
  const [claudeVersion, setClaudeVersion] = useState<string | null>(null)
  const [autosave, setAutosave] = useState(() => localStorage.getItem('workbench.autosave') === 'true')
  const previewProcessRef = useRef<string | null>(null)
  const visualBridgeSessionRef = useRef<string | null>(null)
  const currentWorkspace = state.workspaces.find(workspace => workspace.id === state.activeWorkspaceId) || state.workspaces[0]
  const activeDocument = documents.find(document => document.path === activePath) || null
  const agentTerminal = currentWorkspace
    ? state.terminals.find(terminal => terminal.workspaceId === currentWorkspace.id && terminal.agentPreset === 'claude-cli')
    : undefined
  const plainTerminal = currentWorkspace
    ? state.terminals.find(terminal => terminal.workspaceId === currentWorkspace.id && !terminal.agentPreset)
    : undefined

  const ensureTerminal = useCallback((preset?: 'claude-cli'): TerminalInstance | null => {
    const workspace = workspaceStore.getState().workspaces.find(item => item.id === workspaceStore.getState().activeWorkspaceId)
    if (!workspace) return null
    const existing = workspaceStore.getState().terminals.find(terminal => (
      terminal.workspaceId === workspace.id && (preset ? terminal.agentPreset === preset : !terminal.agentPreset)
    ))
    if (existing) return existing
    const terminal = workspaceStore.addTerminal(workspace.id, preset)
    void workspaceStore.save()
    return terminal
  }, [])

  useEffect(() => {
    let cancelled = false
    const unlistenReload = workspaceStore.listenForReload()
    void workspaceStore.load().catch(error => {
      void host.debug.log(`[Workbench] workspace load failed: ${String(error)}`).catch(() => {})
    }).finally(() => { if (!cancelled) setLoaded(true) })
    return () => {
      cancelled = true
      unlistenReload()
    }
  }, [])

  const refreshGit = useCallback(async () => {
    if (!currentWorkspace) return
    const [status, diff, currentBranch] = await Promise.all([
      host.git.getStatus(currentWorkspace.folderPath).catch(() => []),
      host.git.getDiff(currentWorkspace.folderPath).catch(() => ''),
      host.git.getBranch(currentWorkspace.folderPath).catch(() => null),
    ])
    setGitFiles(status)
    setGitDiff(diff)
    setBranch(currentBranch)
  }, [currentWorkspace])

  useEffect(() => {
    if (!currentWorkspace) return
    let cancelled = false
    setIntelligenceLoading(true)
    setDocuments([])
    setActivePath(null)
    setPreviewCommand('')
    setVisualPacket(null)
    setDesignMode(false)
    setDesignModeStatus('Waiting for preview')
    setPreviewWebviewLabel(null)
    setCheckpoint(null)
    setCheckpointConflicts([])
    setClaudeStarted(false)
    void Promise.all([
      detectProject(host.fs, currentWorkspace.folderPath),
      host.claude.probeWorkbenchCli().catch(() => ({ ok: false })),
    ]).then(([project, runtime]: [ProjectIntelligence, ClaudeRuntimeResult]) => {
      if (cancelled) return
      setIntelligence(project)
      setPreviewUrl(project.defaultUrl)
      setPreviewCommand(project.devCommand?.display || '')
      setClaudePath(runtime.ok && runtime.path ? runtime.path : null)
      setClaudeVersion(runtime.ok && runtime.version ? runtime.version : null)
    }).catch(error => {
      void host.debug.log(`[Workbench] project detection failed: ${String(error)}`).catch(() => {})
      if (!cancelled) setIntelligence(EMPTY_INTELLIGENCE)
    }).finally(() => { if (!cancelled) setIntelligenceLoading(false) })
    void refreshGit()
    return () => { cancelled = true }
  }, [currentWorkspace?.id, currentWorkspace?.folderPath, refreshGit])

  useEffect(() => {
    const onOutput = host.pty.onOutput((id: string, data: string) => {
      if (id !== previewProcessRef.current) return
      const cleaned = stripAnsi(data)
      setPreviewOutput(previous => `${previous}${cleaned}`.slice(-50_000))
      const urls = cleaned.match(/https?:\/\/[^\s\])}"']+/g) || []
      const localUrl = urls.find(isLoopbackUrl)
      if (localUrl) {
        setPreviewUrl(localUrl.replace(/[.,;]$/, ''))
        setPreviewState('running')
        setPreviewStatus('Server ready')
      }
    })
    const onExit = host.pty.onExit((id: string, exitCode: number) => {
      if (id !== previewProcessRef.current) return
      previewProcessRef.current = null
      setPreviewState(exitCode === 0 ? 'stopped' : 'failed')
      setPreviewStatus(exitCode === 0 ? 'Server stopped' : `Server exited with code ${exitCode}`)
    })
    return () => {
      onOutput()
      onExit()
      const processId = previewProcessRef.current
      previewProcessRef.current = null
      if (processId) void host.pty.kill(processId).catch(() => {})
    }
  }, [])

  useEffect(() => {
    if (!currentWorkspace) return
    const handler = (event: MessageEvent) => {
      if (!event.data || event.data.source !== 'claude-workbench-picker' || !event.data.packet) return
      let expectedOrigin = ''
      try {
        expectedOrigin = new URL(previewUrl).origin
      } catch {
        return
      }
      if (event.origin !== expectedOrigin) return
      const packet = event.data.packet as VisualContextPacketV1
      const version = validateProtocolVersion(String(packet.version || ''))
      if (!version.compatible) {
        setPreviewError(version.message || 'Incompatible visual bridge.')
        return
      }
      const cleaned = sanitizeVisualPacket(packet)
      if (cleaned.workspace.rootPath !== currentWorkspace.folderPath) {
        setPreviewError('The visual packet does not belong to the active workspace.')
        return
      }
      setVisualPacket(cleaned)
      setPreviewError(null)
    }
    window.addEventListener('message', handler)
    return () => window.removeEventListener('message', handler)
  }, [currentWorkspace, previewUrl])

  useEffect(() => {
    if (!currentWorkspace || getHostKind() !== 'tauri') return
    return host.preview.onVisualPacket(({ sessionId, packet: rawPacket }: { sessionId: string; packet: unknown }) => {
      if (sessionId !== visualBridgeSessionRef.current || !rawPacket || typeof rawPacket !== 'object') return
      if ((rawPacket as { cancelled?: unknown }).cancelled === true) {
        setDesignModeStatus('Inspect mode cancelled')
        setDesignMode(false)
        return
      }
      const packet = rawPacket as VisualContextPacketV1
      const version = validateProtocolVersion(String(packet.version || ''))
      if (!version.compatible) {
        setPreviewError(version.message || 'Incompatible visual bridge.')
        return
      }
      const cleaned = sanitizeVisualPacket(packet)
      if (cleaned.workspace.id !== currentWorkspace.id || cleaned.workspace.rootPath !== currentWorkspace.folderPath) {
        setPreviewError('The visual packet does not belong to the active workspace.')
        return
      }
      setVisualPacket(cleaned)
      setDesignModeStatus(`${cleaned.elements.length} element${cleaned.elements.length === 1 ? '' : 's'} selected`)
      setPreviewError(null)
    })
  }, [currentWorkspace?.id, currentWorkspace?.folderPath])

  useEffect(() => {
    if (!designMode || previewState !== 'running' || !previewWebviewLabel || !currentWorkspace || getHostKind() !== 'tauri') {
      return
    }
    let cancelled = false
    let bridge: PreviewBridgeInfo | null = null
    const label = previewWebviewLabel
    const activate = async () => {
      let origin: string
      try {
        origin = new URL(previewUrl).origin
      } catch {
        setDesignModeStatus('Preview URL is invalid')
        return
      }
      setDesignModeStatus('Starting secure selection bridge…')
      try {
        bridge = await host.preview.startBridge(currentWorkspace.id, currentWorkspace.folderPath, origin) as PreviewBridgeInfo
        if (cancelled) {
          await host.preview.stopBridge(bridge.sessionId).catch(() => {})
          return
        }
        const version = validateProtocolVersion(bridge.protocolVersion)
        if (!version.compatible) throw new Error(version.message || 'Incompatible visual bridge')
        visualBridgeSessionRef.current = bridge.sessionId
        const script = buildVisualPickerBootstrap({
          endpoint: bridge.endpoint,
          token: bridge.token,
          workspace: { id: currentWorkspace.id, rootPath: currentWorkspace.folderPath, backend: 'local' },
        })
        await host.preview.evalPicker(label, script)
        if (!cancelled) {
          setDesignModeStatus('Inspecting · click to select · Shift-click to add · Esc to exit')
          setPreviewError(null)
        }
      } catch (error) {
        if (!cancelled) {
          setDesignModeStatus('Design Mode unavailable')
          setPreviewError(error instanceof Error ? error.message : String(error))
        }
        if (bridge) await host.preview.stopBridge(bridge.sessionId).catch(() => {})
        if (visualBridgeSessionRef.current === bridge?.sessionId) visualBridgeSessionRef.current = null
      }
    }
    void activate()
    return () => {
      cancelled = true
      void host.preview.evalPicker(label, buildVisualPickerStopScript()).catch(() => {})
      if (bridge) void host.preview.stopBridge(bridge.sessionId).catch(() => {})
      if (visualBridgeSessionRef.current === bridge?.sessionId) visualBridgeSessionRef.current = null
    }
  }, [currentWorkspace?.folderPath, currentWorkspace?.id, designMode, previewState, previewUrl, previewWebviewLabel])

  const openRepository = async () => {
    const selected = await host.dialog.selectFolder()
    const folderPath = selected?.[0]
    if (!folderPath) return
    const existing = workspaceStore.getState().workspaces.find(workspace => workspace.folderPath === folderPath)
    if (existing) workspaceStore.setActiveWorkspace(existing.id)
    else workspaceStore.addWorkspace(basename(folderPath), folderPath)
    await workspaceStore.save()
  }

  const openFile = useCallback(async (path: string) => {
    const existing = documents.find(document => document.path === path)
    if (existing) {
      setActivePath(path)
      setCenterMode('editor')
      return
    }
    const name = basename(path)
    const lower = name.toLowerCase()
    const kind: EditorDocument['kind'] = /\.(?:png|jpe?g|gif|webp|svg|ico)$/.test(lower)
      ? 'image'
      : lower.endsWith('.pdf')
        ? 'pdf'
        : isEditableTextPath(path) ? 'text' : 'unsupported'
    const placeholder: EditorDocument = {
      path,
      name,
      content: '',
      savedContent: '',
      dirty: false,
      loading: true,
      kind,
    }
    setDocuments(previous => [...previous, placeholder])
    setActivePath(path)
    setCenterMode('editor')
    try {
      if (kind === 'image') {
        const mediaUrl = await host.image.readAsDataUrl(path)
        setDocuments(previous => previous.map(document => document.path === path ? { ...document, mediaUrl, loading: false } : document))
        return
      }
      if (kind === 'pdf') {
        let mediaUrl = path
        if (getHostKind() === 'tauri') {
          const { convertFileSrc } = await import('@tauri-apps/api/core')
          mediaUrl = convertFileSrc(path)
        }
        setDocuments(previous => previous.map(document => document.path === path ? { ...document, mediaUrl, loading: false } : document))
        return
      }
      if (kind === 'unsupported') {
        setDocuments(previous => previous.map(document => document.path === path ? { ...document, loading: false, error: 'This binary file is read-only and has no built-in viewer.' } : document))
        return
      }
      const result = await host.fs.readFile(path)
      if (result.error || result.content === undefined) throw new Error(result.error || 'Unable to read file')
      setDocuments(previous => previous.map(document => document.path === path ? {
        ...document,
        content: result.content,
        savedContent: result.content,
        sha256: result.sha256,
        loading: false,
      } : document))
    } catch (error) {
      setDocuments(previous => previous.map(document => document.path === path ? {
        ...document,
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      } : document))
    }
  }, [documents])

  const closeDocument = (path: string) => {
    const document = documents.find(item => item.path === path)
    if (document?.dirty && !window.confirm(`Close ${document.name} without saving?`)) return
    const index = documents.findIndex(item => item.path === path)
    const remaining = documents.filter(item => item.path !== path)
    setDocuments(remaining)
    if (activePath === path) setActivePath(remaining[Math.min(index, remaining.length - 1)]?.path || null)
  }

  const saveDocument = useCallback(async (path = activePath) => {
    if (!path || !currentWorkspace) return
    const document = documents.find(item => item.path === path)
    if (!document || document.kind !== 'text' || !document.dirty) return
    setDocuments(previous => previous.map(item => item.path === path ? { ...item, error: undefined } : item))
    const result = await host.fs.writeFile(
      currentWorkspace.folderPath,
      path,
      document.content,
      document.sha256,
    )
    if (!result.ok) {
      setDocuments(previous => previous.map(item => item.path === path ? { ...item, error: result.error || 'Save failed' } : item))
      return
    }
    setDocuments(previous => previous.map(item => item.path === path ? {
      ...item,
      savedContent: item.content,
      dirty: false,
      sha256: result.sha256,
    } : item))
    void refreshGit()
  }, [activePath, currentWorkspace, documents, refreshGit])

  useEffect(() => {
    localStorage.setItem('workbench.autosave', String(autosave))
    if (!autosave || !activeDocument?.dirty) return
    const timer = window.setTimeout(() => { void saveDocument(activeDocument.path) }, 850)
    return () => window.clearTimeout(timer)
  }, [activeDocument?.content, activeDocument?.dirty, activeDocument?.path, autosave, saveDocument])

  const previewConfiguration = useMemo<PreviewConfiguration | null>(() => {
    if (!currentWorkspace || !previewCommand.trim()) return null
    try {
      const [command, ...args] = splitCommandLine(previewCommand)
      if (!command) return null
      return { command, args, display: previewCommand.trim(), cwd: currentWorkspace.folderPath, url: previewUrl }
    } catch {
      return null
    }
  }, [currentWorkspace, previewCommand, previewUrl])

  const stopPreview = useCallback(async () => {
    const processId = previewProcessRef.current
    if (!processId) return
    previewProcessRef.current = null
    await host.pty.kill(processId).catch(() => {})
    setPreviewState('stopped')
    setPreviewStatus('Server stopped')
  }, [])

  const startPreview = async () => {
    if (!currentWorkspace) return
    if (!previewConfiguration) {
      setPreviewError('Set a valid preview command first. Commands are launched as an executable plus arguments, without shell expansion.')
      setPreviewSettingsOpen(true)
      return
    }
    await stopPreview()
    const id = `workbench-preview-${currentWorkspace.id}`
    previewProcessRef.current = id
    setPreviewError(null)
    setPreviewOutput('')
    setPreviewState('starting')
    setPreviewStatus('Waiting for server')
    setCenterMode('preview')
    try {
      await host.pty.create({
        id,
        cwd: previewConfiguration.cwd,
        type: 'terminal',
        command: previewConfiguration.command,
        args: previewConfiguration.args,
        cols: 120,
        rows: 30,
        customEnv: { CLAUDE_WORKBENCH_PREVIEW: '1' },
      })
      setPreviewState('running')
    } catch (error) {
      previewProcessRef.current = null
      setPreviewState('failed')
      setPreviewStatus('Failed to start')
      setPreviewError(error instanceof Error ? error.message : String(error))
    }
  }

  const startClaude = () => {
    const terminal = ensureTerminal('claude-cli')
    if (!terminal) return
    setClaudeStarted(true)
  }

  const chooseClaudeBinary = async () => {
    const selected = await host.dialog.selectFiles()
    const path = selected?.[0]
    if (!path) return
    const result = await host.claude.setWorkbenchCliPath(path) as ClaudeRuntimeResult
    if (!result.ok || !result.path) {
      setComposerStatus(result.error || 'The selected file is not a working Claude Code binary.')
      return
    }
    if (agentTerminal) {
      await host.pty.kill(agentTerminal.id).catch(() => {})
      workspaceStore.removeTerminal(agentTerminal.id)
      await workspaceStore.save()
    }
    setClaudeStarted(false)
    setClaudePath(result.path)
    setClaudeVersion(result.version || null)
    setComposerStatus(`Using ${result.version || basename(result.path)}. Open a new Claude terminal to continue.`)
  }

  const sendToClaude = async () => {
    if (!composer.trim() || !currentWorkspace) return
    if (!claudeStarted || !agentTerminal) {
      setComposerStatus('Open the Claude terminal and complete any login or company permission prompts before sending Workbench context.')
      return
    }
    if (checkpoint?.status === 'open') {
      setComposerStatus(checkpoint.completedAt
        ? 'Accept or undo the reviewed turn before starting another checkpoint.'
        : 'Finish and review the current Claude turn before sending another prompt.')
      return
    }
    const terminal = agentTerminal
    setCheckpointBusy(true)
    setComposerStatus('Creating a safe pre-turn checkpoint outside the repository…')
    const created = await host.checkpoint.create(currentWorkspace.id, currentWorkspace.folderPath) as CheckpointHostResult
    setCheckpointBusy(false)
    if (!created.ok || !created.manifest) {
      const skipped = created.skipped?.length ? ` Files requiring approval: ${created.skipped.join(', ')}` : ''
      setComposerStatus(`${created.error || 'Unable to create a safe checkpoint.'}${skipped}`)
      return
    }
    setCheckpoint(created.manifest)
    setCheckpointConflicts([])
    setComposerStatus('Checkpoint ready. Preparing visible context…')
    const contextLines: string[] = []
    if (activeDocument) contextLines.push(`Active file: ${activeDocument.path}`)
    if (gitFiles.length) contextLines.push(`Current workspace changes: ${gitFiles.map(file => `${file.status} ${file.file}`).join(', ')}`)
    if (visualPacket && includeVisualContext) {
      contextLines.push(`Selected rendered elements (redacted payload):\n${JSON.stringify(visualPacket, null, 2)}`)
    }
    const prompt = prepareNativePrompt({
      text: [contextLines.join('\n'), composer.trim()].filter(Boolean).join('\n\n'),
    })
    let sent = false
    for (let attempt = 0; attempt < 15 && !sent; attempt += 1) {
      try {
        await host.pty.write(terminal.id, `${prompt}\r`)
        sent = true
      } catch {
        await new Promise(resolve => window.setTimeout(resolve, 200))
      }
    }
    if (!sent) {
      const finalized = await host.checkpoint.finalize(created.manifest.checkpointId) as CheckpointHostResult
      if (finalized.ok) await host.checkpoint.accept(created.manifest.checkpointId)
      setCheckpoint(null)
      setComposerStatus('Claude is still starting. The prepared prompt remains here; send again when the terminal is ready.')
      return
    }
    setComposer('')
    setComposerStatus('Prompt sent to the official Claude terminal. Review permission prompts there.')
    window.setTimeout(() => setComposerStatus(null), 5000)
  }

  const reviewTurn = async () => {
    if (!checkpoint || checkpoint.completedAt || checkpointBusy) return
    setCheckpointBusy(true)
    setComposerStatus('Finalizing post-turn hashes and Git state…')
    const result = await host.checkpoint.finalize(checkpoint.checkpointId) as CheckpointHostResult
    setCheckpointBusy(false)
    if (!result.ok || !result.manifest) {
      setComposerStatus(result.error || 'Unable to finalize this checkpoint.')
      return
    }
    setCheckpoint(result.manifest)
    setComposerStatus(`${result.manifest.files.length} file change${result.manifest.files.length === 1 ? '' : 's'} captured. Review the exact diff, then accept or undo.`)
    await refreshGit()
    setCenterMode('diff')
  }

  const acceptTurn = async () => {
    if (!checkpoint?.completedAt || checkpointBusy) return
    setCheckpointBusy(true)
    const result = await host.checkpoint.accept(checkpoint.checkpointId) as CheckpointHostResult
    setCheckpointBusy(false)
    if (!result.ok) {
      setComposerStatus(result.error || 'Unable to accept this checkpoint.')
      return
    }
    setCheckpoint(result.manifest || { ...checkpoint, status: 'accepted' })
    setComposerStatus('Turn accepted. Its external checkpoint remains available under the retention policy.')
    await refreshGit()
  }

  const undoTurn = async () => {
    if (!checkpoint?.completedAt || checkpointBusy) return
    setCheckpointBusy(true)
    setComposerStatus('Verifying post-turn hashes before restore…')
    const result = await host.checkpoint.restore(checkpoint.checkpointId) as CheckpointHostResult
    setCheckpointBusy(false)
    if (!result.ok) {
      setCheckpointConflicts(result.conflicts || [])
      setCheckpoint(result.manifest || { ...checkpoint, status: 'conflicted' })
      setComposerStatus(result.error || 'Undo requires conflict review.')
      return
    }
    setCheckpointConflicts([])
    setCheckpoint(result.manifest || { ...checkpoint, status: 'undone' })
    setComposerStatus(`Turn undone safely${result.restored?.length ? ` across ${result.restored.length} files` : ''}.`)
    setDocuments([])
    setActivePath(null)
    await refreshGit()
    setCenterMode('diff')
  }

  const handlePreviewStatus = useCallback((status: 'loading' | 'ready' | 'fallback' | 'error', message?: string) => {
    setPreviewStatus(message || (status === 'ready' ? 'Preview ready' : status))
  }, [])

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const modifier = event.metaKey || event.ctrlKey
      if (modifier && event.key.toLowerCase() === 's' && !event.shiftKey) {
        event.preventDefault()
        void saveDocument()
      }
      if (modifier && (event.key.toLowerCase() === 'k' || event.key.toLowerCase() === 'p')) {
        event.preventDefault()
        setPaletteOpen(true)
      }
      if (modifier && event.shiftKey && event.key.toLowerCase() === 's') {
        event.preventDefault()
        setCenterMode('preview')
        setDesignMode(value => !value)
      }
      if (modifier && event.key === '`') {
        event.preventDefault()
        setBottomOpen(value => !value)
        setBottomMode('terminal')
        ensureTerminal()
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [ensureTerminal, saveDocument])

  if (!loaded) return <div className="wb-loading-root"><span className="wb-inline-loader" /> Loading Workbench</div>
  if (!currentWorkspace) return <EmptyWorkbench onOpen={() => { void openRepository() }} />

  const commands = [
    { label: 'Open repository', detail: 'Choose a local folder', run: () => { void openRepository() } },
    { label: 'Show editor', detail: 'Center workspace', run: () => setCenterMode('editor') },
    { label: 'Show preview', detail: 'Embedded application', run: () => setCenterMode('preview') },
    { label: previewState === 'running' ? 'Stop preview' : 'Start preview', detail: previewCommand || 'Configure command', run: () => { void (previewState === 'running' ? stopPreview() : startPreview()) } },
    { label: 'Toggle Design Mode', detail: 'Ctrl/Cmd+Shift+S', run: () => { setCenterMode('preview'); setDesignMode(value => !value) } },
    { label: 'Show Git changes', detail: `${gitFiles.length} changed files`, run: () => { setExplorerMode('git'); setCenterMode('diff') } },
    { label: 'Toggle terminal panel', detail: 'Ctrl/Cmd+`', run: () => { ensureTerminal(); setBottomOpen(value => !value); setBottomMode('terminal') } },
    { label: 'Open legacy BAT interface', detail: 'Compatibility mode', run: () => { window.location.search = '?legacy=1' } },
  ]

  const packetBytes = visualPacket ? new TextEncoder().encode(JSON.stringify(visualPacket)).length : 0

  return (
    <div className="claude-workbench">
      <header className="wb-titlebar" data-tauri-drag-region>
        <div className="wb-brand"><BracketsCurly size={18} weight="duotone" /> <span>Claude Workbench</span></div>
        <button className="wb-project-switcher" onClick={() => { void openRepository() }} title={currentWorkspace.folderPath}>
          <span>{currentWorkspace.alias || currentWorkspace.name}</span>
          <small>{intelligenceLoading ? 'Detecting project…' : `${intelligence.framework} · ${intelligence.language}`}</small>
        </button>
        <div className="wb-titlebar-meta">
          {branch && <span><GitBranch size={13} /> {branch}</span>}
          <span className={claudePath ? 'ready' : 'warning'} title={claudePath || undefined}><Robot size={13} /> {claudePath ? `Claude · ${claudeVersion || basename(claudePath)}` : 'Claude not found'}</span>
          <button className="wb-icon-button" onClick={() => setPaletteOpen(true)} title="Command palette"><Command size={15} /></button>
        </div>
      </header>

      <main className={`wb-layout ${bottomOpen ? 'with-bottom' : ''}`}>
        <Explorer
          workspace={currentWorkspace}
          mode={explorerMode}
          onMode={setExplorerMode}
          onOpen={path => { void openFile(path) }}
          gitFiles={gitFiles}
          onRefreshGit={() => { void refreshGit() }}
        />

        <section className="wb-workspace">
          <div className="wb-workspace-toolbar">
            <div className="wb-segmented" role="tablist">
              <button className={centerMode === 'editor' ? 'active' : ''} onClick={() => setCenterMode('editor')}><Code size={14} /> Editor</button>
              <button className={centerMode === 'preview' ? 'active' : ''} onClick={() => setCenterMode('preview')}><Desktop size={14} /> Preview</button>
              <button className={centerMode === 'diff' ? 'active' : ''} onClick={() => { setCenterMode('diff'); void refreshGit() }}><GitBranch size={14} /> Changes <span>{gitFiles.length}</span></button>
            </div>
            <div className="wb-toolbar-actions">
              <label className="wb-autosave"><input type="checkbox" checked={autosave} onChange={event => setAutosave(event.target.checked)} /> Auto save</label>
              {activeDocument?.dirty && <button className="wb-quiet-button" onClick={() => { void saveDocument() }}><FloppyDisk size={14} /> Save</button>}
            </div>
          </div>

          {centerMode === 'editor' && (
            <div className="wb-editor-area">
              <div className="wb-editor-tabs">
                {documents.map(document => (
                  <button key={document.path} className={document.path === activePath ? 'active' : ''} onClick={() => setActivePath(document.path)} title={document.path}>
                    <File size={13} />
                    <span>{document.name}</span>
                    {document.dirty && <i />}
                    <span className="wb-tab-close" role="button" tabIndex={0} onClick={event => { event.stopPropagation(); closeDocument(document.path) }}><X size={11} /></span>
                  </button>
                ))}
              </div>
              {!activeDocument && (
                <div className="wb-center-empty">
                  <Code size={32} weight="thin" />
                  <h2>Open a file to begin</h2>
                  <p>Use the explorer or press <kbd>Ctrl/Cmd+P</kbd> for quick open.</p>
                </div>
              )}
              {activeDocument?.loading && <div className="wb-center-empty"><span className="wb-inline-loader" /> Reading {activeDocument.name}</div>}
              {activeDocument && !activeDocument.loading && activeDocument.error && (
                <div className="wb-file-error"><Warning size={18} /> <div><strong>Could not open this file</strong><p>{activeDocument.error}</p></div></div>
              )}
              {activeDocument && !activeDocument.loading && !activeDocument.error && activeDocument.kind === 'text' && (
                <Editor
                  path={activeDocument.path}
                  value={activeDocument.content}
                  language={languageForPath(activeDocument.path)}
                  beforeMount={configureMonaco}
                  theme="claude-workbench-dark"
                  onChange={value => setDocuments(previous => previous.map(document => document.path === activeDocument.path ? {
                    ...document,
                    content: value ?? '',
                    dirty: (value ?? '') !== document.savedContent,
                  } : document))}
                  options={{
                    automaticLayout: true,
                    fontFamily: '"SFMono-Regular", Consolas, "Liberation Mono", monospace',
                    fontSize: 13,
                    lineHeight: 21,
                    minimap: { enabled: false },
                    scrollBeyondLastLine: false,
                    renderWhitespace: 'selection',
                    folding: true,
                    multiCursorModifier: 'alt',
                    padding: { top: 12, bottom: 12 },
                    wordWrap: 'off',
                    bracketPairColorization: { enabled: true },
                  }}
                />
              )}
              {activeDocument && !activeDocument.loading && !activeDocument.error && activeDocument.kind === 'image' && (
                <div className="wb-media-viewer"><img src={activeDocument.mediaUrl} alt={activeDocument.name} /><span>{activeDocument.name}</span></div>
              )}
              {activeDocument && !activeDocument.loading && !activeDocument.error && activeDocument.kind === 'pdf' && (
                <iframe className="wb-pdf-viewer" src={activeDocument.mediaUrl} title={activeDocument.name} />
              )}
            </div>
          )}

          {centerMode === 'preview' && (
            <div className="wb-preview-area">
              <div className="wb-preview-toolbar">
                <button className={`wb-run-button ${previewState === 'running' ? 'running' : ''}`} onClick={() => { void (previewState === 'running' ? stopPreview() : startPreview()) }}>
                  {previewState === 'running' ? <Stop size={13} weight="fill" /> : <Play size={13} weight="fill" />}
                  {previewState === 'running' ? 'Stop' : 'Start'}
                </button>
                <button className="wb-icon-button" onClick={() => setPreviewReloadToken(value => value + 1)} title="Reload preview"><ArrowClockwise size={15} /></button>
                <label className="wb-url-field"><Globe size={14} /><input value={previewUrl} onChange={event => setPreviewUrl(event.target.value)} aria-label="Preview URL" /></label>
                <div className="wb-viewport-buttons">
                  {PREVIEW_VIEWPORTS.map(width => <button key={width} className={previewWidth === width ? 'active' : ''} onClick={() => setPreviewWidth(width)}>{width}</button>)}
                </div>
                <button className={`wb-design-button ${designMode ? 'active' : ''}`} onClick={() => setDesignMode(value => !value)} title="Inspect rendered elements">
                  <SelectionForeground size={15} /> Design
                </button>
                <button className="wb-icon-button" onClick={() => setPreviewSettingsOpen(value => !value)} title="Preview settings"><Gear size={15} /></button>
              </div>
              {previewSettingsOpen && (
                <div className="wb-preview-settings">
                  <label><span>Command</span><input value={previewCommand} onChange={event => setPreviewCommand(event.target.value)} placeholder="pnpm dev" /></label>
                  <label><span>Working directory</span><input readOnly value={currentWorkspace.folderPath} /></label>
                  <p>Launched without shell interpolation. Workbench manages only this process.</p>
                </div>
              )}
              {previewError && <div className="wb-preview-alert"><Warning size={15} /> {previewError}</div>}
              {designMode && (
                <div className="wb-design-banner">
                  <SelectionForeground size={15} />
                  <span>{visualPacket ? `${visualPacket.elements.length} element${visualPacket.elements.length === 1 ? '' : 's'} selected · ${designModeStatus}` : designModeStatus}</span>
                  {visualPacket && <button onClick={() => setShowPayload(true)}>Review payload</button>}
                  <button className="wb-icon-button" onClick={() => setDesignMode(false)}><X size={13} /></button>
                </div>
              )}
              <div className="wb-preview-stage">
                {previewState === 'idle' || previewState === 'stopped' || previewState === 'failed' ? (
                  <div className="wb-center-empty">
                    <Desktop size={34} weight="thin" />
                    <h2>Preview is off</h2>
                    <p>Workbench never executes repository code until you start it.</p>
                    <button className="wb-primary-button" onClick={() => { void startPreview() }}><Play size={14} weight="fill" /> Start {previewCommand || 'preview'}</button>
                  </div>
                ) : (
                  <div className="wb-device-frame" style={{ width: Math.min(previewWidth, 1440) }}>
                    <NativePreviewSurface
                      url={isLoopbackUrl(previewUrl) ? previewUrl : intelligence.defaultUrl}
                      workspaceId={currentWorkspace.id}
                      reloadToken={previewReloadToken}
                      onStatus={handlePreviewStatus}
                      onWebviewLabel={setPreviewWebviewLabel}
                    />
                  </div>
                )}
              </div>
              <div className="wb-preview-status"><span className={previewState}>{previewStatus}</span><span>{previewWidth} × responsive</span><span>{intelligence.framework}</span></div>
            </div>
          )}

          {centerMode === 'diff' && (
            <div className="wb-diff-area">
              <div className="wb-diff-summary">
                <div><p className="wb-eyebrow">Working tree review</p><h2>{gitFiles.length} changed file{gitFiles.length === 1 ? '' : 's'}</h2></div>
                <button className="wb-quiet-button" onClick={() => { void refreshGit() }}><ArrowClockwise size={14} /> Refresh</button>
              </div>
              {gitDiff ? (
                <DiffEditor
                  original=""
                  modified={gitDiff}
                  language="diff"
                  beforeMount={configureMonaco}
                  theme="claude-workbench-dark"
                  options={{ readOnly: true, renderSideBySide: false, automaticLayout: true, minimap: { enabled: false }, lineNumbers: 'off' }}
                />
              ) : <div className="wb-center-empty"><Check size={28} weight="thin" /><h2>No tracked changes</h2><p>Untracked files remain visible in Source Control.</p></div>}
            </div>
          )}
        </section>

        <aside className="wb-claude-pane">
          <div className="wb-claude-header">
            <div><span>Claude</span><small>Native CLI mode</small></div>
            <div className="wb-claude-header-actions">
              <button className="wb-icon-button" title="Choose alternate Claude binary" onClick={() => { void chooseClaudeBinary() }}><Gear size={14} /></button>
              {claudeStarted && agentTerminal && <button className="wb-icon-button" title="Restart Claude" onClick={() => workspaceStore.bumpTerminalClaudeCliRestart(agentTerminal.id)}><ArrowClockwise size={14} /></button>}
            </div>
          </div>
          {!claudeStarted || !agentTerminal ? (
            <div className="wb-claude-empty">
              <Robot size={34} weight="thin" />
              <h2>Your installed Claude Code</h2>
              <p>Authentication, permissions, managed settings, MCP, skills, hooks, and session files remain owned by the official CLI.</p>
              <div className="wb-claude-runtime-actions">
                <button className="wb-primary-button" disabled={!claudePath} onClick={startClaude}><Terminal size={15} /> Open Claude terminal</button>
                <button className="wb-quiet-button" onClick={() => { void chooseClaudeBinary() }}>{claudePath ? 'Choose another binary' : 'Choose binary'}</button>
              </div>
              {!claudePath && <small>Install Claude Code or choose an approved binary path.</small>}
            </div>
          ) : (
            <div className="wb-claude-terminal">
              <ClaudeCliPanel
                terminal={agentTerminal}
                isActive
                workspaceId={currentWorkspace.id}
                forceOfficialPermissions
                onClose={id => {
                  void host.pty.kill(id).catch(() => {})
                  workspaceStore.removeTerminal(id)
                  void workspaceStore.save()
                  setClaudeStarted(false)
                }}
              />
            </div>
          )}
          <div className="wb-context-composer">
            {checkpoint?.status === 'open' && (
              <div className={`wb-checkpoint-strip ${checkpoint.completedAt ? 'reviewed' : ''}`}>
                <div>
                  <Check size={13} />
                  <span>{checkpoint.completedAt ? `${checkpoint.files.length} changes captured` : 'Pre-turn checkpoint active'}</span>
                </div>
                {!checkpoint.completedAt
                  ? <button disabled={checkpointBusy} onClick={() => { void reviewTurn() }}>Review turn</button>
                  : <div className="wb-checkpoint-actions">
                    <button disabled={checkpointBusy} onClick={() => { void undoTurn() }}>Undo turn</button>
                    <button disabled={checkpointBusy} className="accept" onClick={() => { void acceptTurn() }}>Accept</button>
                  </div>}
              </div>
            )}
            {checkpoint?.status === 'conflicted' && (
              <div className="wb-checkpoint-conflict"><Warning size={13} /> Concurrent edits blocked automatic undo{checkpointConflicts.length ? `: ${checkpointConflicts.join(', ')}` : ''}</div>
            )}
            {(checkpoint?.status === 'accepted' || checkpoint?.status === 'undone') && (
              <div className="wb-checkpoint-complete"><Check size={13} /> Last turn {checkpoint.status}</div>
            )}
            <div className="wb-context-label"><span>Context</span><button onClick={() => setShowPayload(true)} disabled={!visualPacket}>Review exact payload</button></div>
            <div className="wb-context-chips">
              {activeDocument && <span><File size={12} /> {activeDocument.name}</span>}
              {gitFiles.length > 0 && <span><GitBranch size={12} /> {gitFiles.length} changes</span>}
              {visualPacket && <button className={includeVisualContext ? 'active' : ''} onClick={() => setIncludeVisualContext(value => !value)}><SelectionForeground size={12} /> {visualPacket.elements.length} selected</button>}
              {!activeDocument && gitFiles.length === 0 && !visualPacket && <small>No staged context. Claude still has workspace access.</small>}
            </div>
            <textarea value={composer} onChange={event => setComposer(event.target.value)} placeholder="Ask Claude about this workspace…" onKeyDown={event => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                void sendToClaude()
              }
            }} />
            {composerStatus && <div className="wb-composer-status">{composerStatus}</div>}
            <div className="wb-composer-footer"><span>Ctrl/Cmd+Enter to send</span><button disabled={!composer.trim() || !claudePath || !claudeStarted || !agentTerminal || checkpointBusy || checkpoint?.status === 'open'} onClick={() => { void sendToClaude() }}><Robot size={14} /> Send</button></div>
          </div>
        </aside>

        {bottomOpen && (
          <section className="wb-bottom-panel">
            <div className="wb-bottom-tabs">
              {(['terminal', 'problems', 'output', 'activity'] as BottomMode[]).map(mode => (
                <button key={mode} className={bottomMode === mode ? 'active' : ''} onClick={() => setBottomMode(mode)}>{mode === 'output' ? 'Preview output' : mode[0].toUpperCase() + mode.slice(1)}</button>
              ))}
              <button className="wb-icon-button wb-bottom-close" onClick={() => setBottomOpen(false)}><X size={13} /></button>
            </div>
            <div className="wb-bottom-content">
              {bottomMode === 'terminal' && (plainTerminal ? (
                <div className="wb-plain-terminal">
                  <TerminalPanel
                    terminalId={plainTerminal.id}
                    isActive
                    agentPreset={plainTerminal.agentPreset}
                    onClose={id => {
                      void host.pty.kill(id).catch(() => {})
                      workspaceStore.removeTerminal(id)
                      void workspaceStore.save()
                    }}
                  />
                </div>
              ) : <button className="wb-primary-button" onClick={() => ensureTerminal()}><Terminal size={14} /> Create terminal</button>)}
              {bottomMode === 'problems' && <div className="wb-empty-copy"><Check size={14} /> No diagnostics reported.</div>}
              {bottomMode === 'output' && <pre>{previewOutput || 'Start Preview to capture server output.'}</pre>}
              {bottomMode === 'activity' && <div className="wb-empty-copy">Native mode keeps the real Claude terminal visible. Structured activity becomes available only when the installed runtime and company policy approve it.</div>}
            </div>
          </section>
        )}
      </main>

      {showPayload && (
        <div className="wb-payload-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setShowPayload(false) }}>
          <section className="wb-payload-drawer" role="dialog" aria-label="Visual context payload">
            <header><div><p className="wb-eyebrow">VisualContextPacketV1</p><h2>Review before sending</h2></div><button className="wb-icon-button" onClick={() => setShowPayload(false)}><X size={16} /></button></header>
            {visualPacket ? (
              <>
                <div className="wb-payload-meta"><span>{visualPacket.elements.length} elements</span><span>{Math.ceil(packetBytes / 1024)} KB</span><span>{visualPacket.truncated ? 'Size-limited' : 'Complete'}</span></div>
                <div className="wb-redaction-note"><Check size={14} /> Passwords, form values, cookies, authorization headers, token-like fields, and secret-like values are redacted before this view.</div>
                <pre>{JSON.stringify(visualPacket, null, 2)}</pre>
              </>
            ) : <div className="wb-center-empty"><SelectionForeground size={28} weight="thin" /><h2>No element selected</h2><p>Start Design Mode and choose an element in a configured preview.</p></div>}
          </section>
        </div>
      )}

      <CommandPalette
        open={paletteOpen}
        workspace={currentWorkspace}
        onClose={() => setPaletteOpen(false)}
        onOpenFile={path => { void openFile(path) }}
        commands={commands}
      />
    </div>
  )
}
