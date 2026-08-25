import Editor, { DiffEditor, loader as monacoLoader, type BeforeMount } from '@monaco-editor/react'
import * as monaco from 'monaco-editor'
import type { editor as MonacoEditor } from 'monaco-editor'
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker'
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker'
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker'
import TypeScriptWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker'
import {
  ArrowClockwise,
  ArrowLeft,
  ArrowRight,
  ArrowSquareOut,
  BracketsCurly,
  Bug,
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
  Minus,
  Paperclip,
  Play,
  PencilSimple,
  Plus,
  Robot,
  SelectionForeground,
  SidebarSimple,
  Stop,
  Terminal,
  Trash,
  Warning,
  X,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ClipboardEvent as ReactClipboardEvent, type CSSProperties } from 'react'
import { detectProject, type ProjectIntelligence } from '../../../packages/preview/src/project-intelligence'
import { normalizePreviewLaunchCommand, normalizePreviewLaunchCwd, splitPreviewCommandLine } from '../../../packages/preview/src/command-line'
import { isEditableTextPath, languageForPath } from '../../../packages/editor/src'
import {
  sanitizeVisualPacket,
  validateProtocolVersion,
  type CheckpointManifestV1,
  type VisualContextPacketV1,
  type AgentEvent,
  type AgentCapabilities,
} from '../../../packages/shared-protocol/src'
import { prepareNativePrompt } from '../../../packages/claude-bridge/src'
import { calculateClaudeTranscriptUsage, parseClaudeTranscript, type ClaudeTranscriptUsage } from '../../../packages/claude-observer/src'
import { buildVisualPickerBootstrap, buildVisualPickerCaptureScript, buildVisualPickerClearScript, buildVisualPickerFinishNativeCaptureScript, buildVisualPickerPrepareNativeCaptureScript, buildVisualPickerStopScript } from '../../../packages/visual-picker/src/bootstrap'
import { normalizePendingAskUser, type PendingAskUser } from '../components/AskUserQuestion.helpers'
import type { PendingPermission } from '../components/CodexAgentPanel.types'
import { MarkdownPreview } from '../components/MarkdownPreview'
import { ResizeHandle } from '../components/ResizeHandle'
import { TerminalPanel } from '../components/TerminalPanel'
import { getHostKind, host } from '../host-api'
import { workspaceStore } from '../stores/workspace-store'
import type { TerminalInstance, Workspace } from '../types'
import type { ClaudeMessage, ClaudeSessionState, ClaudeToolCall } from '../types/claude-agent'
import { filenameForPastedImage, maybeResizeImageDataUrl, readFileAsDataUrl } from '../utils/file-data-url'
import { formatErrorMessage } from '../utils/error-message'
import { NativePreviewSurface } from './NativePreviewSurface'

type ExplorerMode = 'files' | 'search' | 'git' | 'claude'
type CenterMode = 'editor' | 'preview' | 'diff'
type BottomMode = 'terminal' | 'problems' | 'output' | 'activity'
type PreviewState = 'idle' | 'starting' | 'running' | 'stopped' | 'failed'
type ClaudeChatActivity = 'starting' | 'ready' | 'sending' | 'waiting' | 'working' | 'replied' | 'attention'
type ClaudeView = 'chat' | 'cli'

interface ClaudeSessionTraceEntry {
  id: string
  timestamp: number
  kind: 'status' | 'message' | 'thinking' | 'tool' | 'permission' | 'question' | 'result' | 'error'
  detail: string
}

const monacoGlobal = globalThis as typeof globalThis & {
  MonacoEnvironment?: { getWorker(moduleId: string, label: string): Worker }
}
monacoGlobal.MonacoEnvironment = {
  getWorker(_moduleId: string, label: string) {
    if (label === 'json') return new JsonWorker()
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker()
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker()
    if (label === 'typescript' || label === 'javascript') return new TypeScriptWorker()
    return new EditorWorker()
  },
}
monacoLoader.config({ monaco })

type AskAnswerValue = string | string[]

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

interface GitLogEntry {
  hash: string
  author: string
  date: string
  message: string
}

interface WorkbenchProblem {
  path: string
  message: string
  severity: number
  startLineNumber: number
  startColumn: number
  source?: string
  code?: string | number
}

interface WorkspaceDiagnosticsResult {
  diagnostics: WorkbenchProblem[]
  toolsRun: string[]
  unavailable: string[]
  output: string
}

interface TreeEntry {
  name: string
  path: string
  isDirectory: boolean
}

interface TextSearchMatch {
  path: string
  line: number
  column: number
  preview: string
}

interface EditorSelectionContext {
  path: string
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
  text: string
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

interface WorktreeStatus {
  diff: string
  branchName: string
  worktreePath: string
  sourceBranch: string
  changedFiles: string[]
  untrackedFiles: string[]
  dirty: boolean
  merged: boolean
  mergedKind: TerminalInstance['worktreeMergedKind']
}

interface StoredPreviewConfig {
  command?: string
  url?: string
  width?: number
  cwd?: string
}

interface WorkbenchBrowserTab {
  id: string
  kind: 'preview' | 'browser'
  title: string
  url: string
  address: string
  reloadToken: number
}

interface ComposerImage {
  id: string
  name: string
  path: string
  dataUrl: string
}

interface ComposerFile {
  id: string
  name: string
  path: string
  kind: 'file' | 'text'
  size?: number
}

interface SentVisualMessage {
  id: string
  prompt: string
  packet?: VisualContextPacketV1
  thumbnails: Record<string, string>
  images: Array<{ name: string, dataUrl: string }>
  files: Array<{ name: string, path: string, kind: ComposerFile['kind'] }>
}

interface QueuedPrompt {
  id: string
  prompt: string
  images: ComposerImage[]
  files: ComposerFile[]
  createdAt: number
}

interface WorkbenchClaudePreparedSession {
  mcpConfigPath?: string
}

function persistedStringMap(key: string): Record<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '{}') as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, string> : {}
  } catch {
    return {}
  }
}

function ClaudeOptionMenu({ label, value, options, disabled, title, onChange }: Readonly<{
  label: string
  value: string
  options: string[]
  disabled?: boolean
  title: string
  onChange(value: string): void
}>) {
  const displayValue = (option: string) => label === 'Access'
    ? ({ acceptEdits: 'Edit automatically', bypassPermissions: 'Full access', plan: 'Plan', auto: 'Auto' }[option] || option)
    : option
  const [open, setOpen] = useState(false)
  return (
    <div className={`wb-claude-option-menu ${open ? 'open' : ''}`} title={title} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false)
    }}>
      <button type="button" aria-haspopup="listbox" aria-expanded={open} disabled={disabled} onClick={() => setOpen(previous => !previous)}>
        <span>{label}</span><strong>{displayValue(value)}</strong><CaretDown size={11} />
      </button>
      {open && <div role="listbox" aria-label={`Claude ${label.toLowerCase()}`}>
        {options.map(option => <button type="button" role="option" aria-selected={option === value} className={option === value ? 'selected' : ''} key={option} onMouseDown={event => event.preventDefault()} onClick={() => { onChange(option); setOpen(false) }}><span>{displayValue(option)}</span>{option === value && <Check size={11} />}</button>)}
      </div>}
    </div>
  )
}

interface ClaudeSessionListEntry {
  sdkSessionId: string
  timestamp: number
  preview: string
  messageCount: number
  customTitle?: string
  firstPrompt?: string
  gitBranch?: string
  summary?: string
}

interface ClaudeConfigEntry {
  kind: 'memory' | 'settings' | 'rule' | 'skill' | 'agent' | 'command' | 'mcp'
  name: string
  scope: string
  path: string
  editable: boolean
  summary: string
  redactedPreview?: string
}

const PREVIEW_VIEWPORTS = [375, 768, 1024, 1440] as const
const MAX_COMPOSER_IMAGES = 5
const MAX_COMPOSER_FILES = 12
const LARGE_PASTE_THRESHOLD = 10_000
const MAX_BROWSER_TABS = 10

function safeWorkbenchPermissionMode(value: string | undefined): string {
  const mode = value?.trim()
  // Workbench previously exposed two ambiguous modes: `default` and
  // `dontAsk`. The latter sounds like full access but actually silently denies
  // tools. Migrate it to the user's intended unrestricted mode; collapse the
  // vague default into the practical coding mode that edits files and asks for
  // commands.
  if (mode === 'dontAsk') return 'bypassPermissions'
  if (mode === 'default') return 'acceptEdits'
  return mode || 'acceptEdits'
}

function normalizeBrowserAddress(raw: string): string {
  const value = raw.trim()
  if (!value) return 'https://www.google.com/'
  try {
    const parsed = new URL(value)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.toString()
  } catch {
    // Continue with host/search normalization.
  }
  if (/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(value)) return `http://${value}`
  if (/^[^\s/]+\.[^\s/]+(?:\/.*)?$/i.test(value)) return `https://${value}`
  return `https://www.google.com/search?q=${encodeURIComponent(value)}`
}

function browserTabTitle(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.hostname === 'www.google.com' && parsed.pathname === '/search') return parsed.searchParams.get('q') || 'Search'
    return parsed.hostname.replace(/^www\./, '') || 'Browser'
  } catch {
    return 'Browser'
  }
}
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
const EMPTY_AGENT_CAPABILITIES: AgentCapabilities = {
  mode: 'native', available: false, structuredEvents: false, permissions: false,
  resume: false, interrupt: false, models: [], effortLevels: [], fastMode: 'unknown',
  reason: 'Claude Code has not been detected yet.',
}

function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1) || path
}

function permissionSummary(permission: PendingPermission): string {
  const input = permission.input || {}
  const candidate = input.command ?? input.description ?? input.file_path ?? input.path ?? input.pattern
  if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  try {
    const serialized = JSON.stringify(input)
    return serialized === '{}' ? 'Claude is waiting for your approval.' : serialized
  } catch {
    return 'Claude is waiting for your approval.'
  }
}

function joinPath(root: string, name: string): string {
  const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  return `${root.replace(/[\\/]+$/, '')}${separator}${name}`
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

function formatCompactDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(date)
}

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r/g, '')
}

function compareVisualEvidence(before: VisualContextPacketV1, after: VisualContextPacketV1) {
  let dimensionChanges = 0
  let styleChanges = 0
  for (const earlier of before.elements) {
    const later = after.elements.find(element => element.selector === earlier.selector)
    if (!later) continue
    if (Math.round(earlier.rect.width) !== Math.round(later.rect.width) || Math.round(earlier.rect.height) !== Math.round(later.rect.height)) dimensionChanges += 1
    const keys = new Set([...Object.keys(earlier.computedStyles), ...Object.keys(later.computedStyles)])
    for (const key of keys) if (earlier.computedStyles[key] !== later.computedStyles[key]) styleChanges += 1
  }
  const designProperties = new Set([
    'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height',
    'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'gap', 'border-radius', 'box-shadow',
  ])
  const valuesByProperty = new Map<string, Set<string>>()
  const directLiterals = new Set<string>()
  for (const element of after.elements) {
    for (const [property, value] of Object.entries(element.computedStyles)) {
      if (!designProperties.has(property) || !value) continue
      const values = valuesByProperty.get(property) || new Set<string>()
      values.add(value)
      valuesByProperty.set(property, values)
      if (!value.includes('var(') && (/#[0-9a-f]{3,8}\b/i.test(value) || /\brgba?\(/i.test(value) || /\b\d+(?:\.\d+)?px\b/i.test(value))) directLiterals.add(`${property}:${value}`)
    }
  }
  return {
    dimensionChanges,
    styleChanges,
    consoleBefore: before.runtime.console.filter(issue => issue.level === 'error').length,
    consoleAfter: after.runtime.console.filter(issue => issue.level === 'error').length,
    networkAfter: after.runtime.network.length,
    accessibilityAfter: after.elements.reduce((count, element) => count + element.accessibility.issues.length, 0),
    cssVariables: new Set(after.elements.flatMap(element => Object.keys(element.cssVariables))).size,
    directLiterals: directLiterals.size,
    inconsistentTokens: [...valuesByProperty.values()].filter(values => values.size > 1).length,
  }
}

function loadComparisonImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Unable to decode screenshot evidence.'))
    image.src = source
  })
}

async function compareScreenshots(beforeSource: string, afterSource: string, tolerance: number): Promise<number> {
  const [before, after] = await Promise.all([loadComparisonImage(beforeSource), loadComparisonImage(afterSource)])
  const width = Math.max(1, Math.min(before.naturalWidth, after.naturalWidth, 1440))
  const height = Math.max(1, Math.min(before.naturalHeight, after.naturalHeight, 1200))
  const beforeCanvas = document.createElement('canvas')
  const afterCanvas = document.createElement('canvas')
  beforeCanvas.width = afterCanvas.width = width
  beforeCanvas.height = afterCanvas.height = height
  const beforeContext = beforeCanvas.getContext('2d', { willReadFrequently: true })
  const afterContext = afterCanvas.getContext('2d', { willReadFrequently: true })
  if (!beforeContext || !afterContext) throw new Error('Screenshot comparison is unavailable.')
  beforeContext.drawImage(before, 0, 0, width, height)
  afterContext.drawImage(after, 0, 0, width, height)
  const beforePixels = beforeContext.getImageData(0, 0, width, height).data
  const afterPixels = afterContext.getImageData(0, 0, width, height).data
  const threshold = Math.round(255 * Math.max(0, Math.min(tolerance, 1)))
  let changed = 0
  for (let index = 0; index < beforePixels.length; index += 4) {
    if (
      Math.abs(beforePixels[index] - afterPixels[index]) > threshold
      || Math.abs(beforePixels[index + 1] - afterPixels[index + 1]) > threshold
      || Math.abs(beforePixels[index + 2] - afterPixels[index + 2]) > threshold
    ) changed += 1
  }
  return changed / (width * height)
}

async function cropElementThumbnail(
  pageSource: string,
  element: VisualContextPacketV1['elements'][number],
  viewport: VisualContextPacketV1['page']['viewport'],
): Promise<string> {
  const image = await loadComparisonImage(pageSource)
  const scaleX = image.naturalWidth / Math.max(1, viewport.width)
  const scaleY = image.naturalHeight / Math.max(1, viewport.height)
  const padding = 8
  const sourceX = clamp(Math.floor((element.rect.x - padding) * scaleX), 0, Math.max(0, image.naturalWidth - 1))
  const sourceY = clamp(Math.floor((element.rect.y - padding) * scaleY), 0, Math.max(0, image.naturalHeight - 1))
  const targetRight = clamp(Math.ceil((element.rect.x + element.rect.width + padding) * scaleX), sourceX + 1, image.naturalWidth)
  const targetBottom = clamp(Math.ceil((element.rect.y + element.rect.height + padding) * scaleY), sourceY + 1, image.naturalHeight)
  const sourceWidth = Math.max(1, targetRight - sourceX)
  const sourceHeight = Math.max(1, targetBottom - sourceY)
  const canvas = document.createElement('canvas')
  canvas.width = sourceWidth
  canvas.height = sourceHeight
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Element thumbnail capture is unavailable.')
  context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png')
}

async function materializeVisualEvidence(packet: VisualContextPacketV1, renderedPageSource?: string | null): Promise<{
  packet: VisualContextPacketV1
  thumbnails: Record<string, string>
}> {
  const pageSource = renderedPageSource || (packet.page.screenshotPath
    ? await host.image.readAsDataUrl(packet.page.screenshotPath).catch(() => null)
    : null)
  const renderedPagePath = renderedPageSource
    ? await host.image.saveTempDataUrl(renderedPageSource, `rendered-page-${packet.packetId}.png`).catch(() => null)
    : null
  const prepared = await Promise.all(packet.elements.map(async element => {
    let thumbnail: string | null = null
    if (pageSource) thumbnail = await cropElementThumbnail(pageSource, element, packet.page.viewport).catch(() => null)
    if (!thumbnail && element.elementScreenshotPath) {
      thumbnail = await host.image.readAsDataUrl(element.elementScreenshotPath).catch(() => null)
    }
    if (!thumbnail) return { element, thumbnail: null }
    const safeName = (element.componentName || element.tagName || 'element').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 60)
    const savedPath = await host.image.saveTempDataUrl(thumbnail, `selected-${safeName}-${element.id}.png`).catch(() => null)
    return {
      element: savedPath ? { ...element, elementScreenshotPath: savedPath } : element,
      thumbnail,
    }
  }))
  return {
    packet: {
      ...packet,
      page: renderedPagePath ? { ...packet.page, screenshotPath: renderedPagePath } : packet.page,
      elements: prepared.map(item => item.element),
    },
    thumbnails: Object.fromEntries(prepared.flatMap(item => item.thumbnail ? [[item.element.id, item.thumbnail] as const] : [])),
  }
}

async function captureRenderedPreview(webviewLabel: string): Promise<string | null> {
  try {
    await host.preview.evalPicker(webviewLabel, buildVisualPickerPrepareNativeCaptureScript())
    await new Promise(resolve => window.setTimeout(resolve, 40))
    return await host.preview.capture(webviewLabel)
  } catch {
    return null
  } finally {
    await host.preview.evalPicker(webviewLabel, buildVisualPickerFinishNativeCaptureScript()).catch(() => {})
  }
}

function agentEventTitle(event: AgentEvent): string {
  switch (event.type) {
    case 'message': return event.role === 'assistant' ? 'Claude message' : 'User message'
    case 'tool.started': return `${event.name} started`
    case 'tool.completed': return `${event.name} completed`
    case 'file.changed': return `${event.operation} ${event.path}`
    case 'permission.requested': return event.title
    case 'context.updated': return `Context ${event.usedTokens.toLocaleString()} / ${event.contextWindow.toLocaleString()}`
    case 'context.compacted': return 'Context compacted'
    case 'subagent.updated': return `${event.label} · ${event.status}`
    case 'session.started': return 'Session started'
    case 'session.completed': return 'Session completed'
    case 'session.failed': return event.message || 'Session failed'
  }
}

function agentEventDetail(event: AgentEvent): string | undefined {
  if (event.type === 'message') return event.text
  if (event.type === 'tool.started' || event.type === 'tool.completed') return event.summary
  if (event.type === 'permission.requested') return event.detail
  return undefined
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

function FileTreeNode({ entry, depth, onOpen, onRename, onDelete }: Readonly<{
  entry: TreeEntry
  depth: number
  onOpen(path: string, line?: number, column?: number): void
  onRename(entry: TreeEntry): void
  onDelete(entry: TreeEntry): void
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
      <div className="wb-tree-line">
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
        <div className="wb-tree-actions">
          <button title={`Rename ${entry.name}`} onClick={() => onRename(entry)}><PencilSimple size={11} /></button>
          <button title={`Delete ${entry.name}`} onClick={() => onDelete(entry)}><Trash size={11} /></button>
        </div>
      </div>
      {expanded && children.map(child => (
        <FileTreeNode key={child.path} entry={child} depth={depth + 1} onOpen={onOpen} onRename={onRename} onDelete={onDelete} />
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
  gitLog,
  claudeConfig,
  onRefreshGit,
  onRefreshClaudeConfig,
  onGitAction,
  onAskClaude,
  onOpenCommit,
  onOpenClaudeConfig,
  onPathRenamed,
  onPathRemoved,
  gitBusy,
}: Readonly<{
  workspace: Workspace
  mode: ExplorerMode
  onMode(mode: ExplorerMode): void
  onOpen(path: string, line?: number, column?: number): void
  gitFiles: GitFile[]
  gitLog: GitLogEntry[]
  claudeConfig: ClaudeConfigEntry[]
  onRefreshGit(): void
  onRefreshClaudeConfig(): void
  onGitAction(action: 'stage' | 'unstage' | 'revert', file: GitFile): void
  onAskClaude(file: GitFile): void
  onOpenCommit(commit: GitLogEntry): void
  onOpenClaudeConfig(entry: ClaudeConfigEntry): void
  onPathRenamed(fromPath: string, toPath: string): void
  onPathRemoved(path: string): void
  gitBusy: string | null
}>) {
  const [entries, setEntries] = useState<TreeEntry[]>([])
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<TreeEntry[]>([])
  const [textResults, setTextResults] = useState<TextSearchMatch[]>([])
  const [searchKind, setSearchKind] = useState<'files' | 'text'>('text')
  const [loading, setLoading] = useState(true)
  const [treeRevision, setTreeRevision] = useState(0)
  const [fileMutationStatus, setFileMutationStatus] = useState('')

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
  }, [treeRevision, workspace.folderPath])

  const createWorkspaceEntry = async (isDirectory: boolean) => {
    const name = window.prompt(isDirectory ? 'New folder name' : 'New file name')?.trim()
    if (!name) return
    setFileMutationStatus(isDirectory ? 'Creating folder…' : 'Creating file…')
    try {
      const result = await host.fs.createWorkspaceEntry(workspace.folderPath, workspace.folderPath, name, isDirectory)
      if (result.error || !result.path) throw new Error(result.error || 'Unable to create workspace entry.')
      setTreeRevision(value => value + 1)
      setFileMutationStatus(`${isDirectory ? 'Created folder' : 'Created file'} ${name}`)
      if (!isDirectory) onOpen(result.path)
    } catch (error) {
      setFileMutationStatus(error instanceof Error ? error.message : String(error))
    }
  }

  const renameWorkspaceEntry = async (entry: TreeEntry) => {
    const name = window.prompt(`Rename ${entry.name}`, entry.name)?.trim()
    if (!name || name === entry.name) return
    setFileMutationStatus(`Renaming ${entry.name}…`)
    try {
      const result = await host.fs.renameWorkspaceEntry(workspace.folderPath, entry.path, name)
      if (result.error || !result.path) throw new Error(result.error || 'Unable to rename workspace entry.')
      onPathRenamed(entry.path, result.path)
      setTreeRevision(value => value + 1)
      setFileMutationStatus(`Renamed ${entry.name} to ${name}`)
    } catch (error) {
      setFileMutationStatus(error instanceof Error ? error.message : String(error))
    }
  }

  const deleteWorkspaceEntry = async (entry: TreeEntry) => {
    const confirmed = await host.dialog.confirm(
      `Delete ${entry.name}${entry.isDirectory ? ' and everything inside it' : ''}? Any unsaved editor state for this path will be closed. Git can restore tracked content; untracked content may not be recoverable.`,
      `Delete ${entry.isDirectory ? 'folder' : 'file'}`,
    )
    if (!confirmed) return
    setFileMutationStatus(`Deleting ${entry.name}…`)
    try {
      const result = await host.fs.removeWorkspaceEntry(workspace.folderPath, entry.path)
      if (result.error) throw new Error(result.error)
      onPathRemoved(entry.path)
      setTreeRevision(value => value + 1)
      setFileMutationStatus(`Deleted ${entry.name}`)
    } catch (error) {
      setFileMutationStatus(error instanceof Error ? error.message : String(error))
    }
  }

  useEffect(() => {
    if (!query.trim()) {
      setResults([])
      setTextResults([])
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (searchKind === 'text') {
        void host.fs.searchText(workspace.folderPath, query.trim())
          .then((value: TextSearchMatch[]) => { if (!cancelled) { setTextResults(value.slice(0, 250)); setResults([]) } })
          .catch(() => { if (!cancelled) setTextResults([]) })
      } else {
        void host.fs.search(workspace.folderPath, query.trim(), true)
          .then((value: TreeEntry[]) => { if (!cancelled) { setResults(value.slice(0, 200)); setTextResults([]) } })
          .catch(() => { if (!cancelled) setResults([]) })
      }
    }, 160)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, searchKind, workspace.folderPath])

  return (
    <aside className="wb-explorer" aria-label="Workspace explorer">
      <div className="wb-panel-title-row">
        <span>{mode === 'files' ? 'Explorer' : mode === 'search' ? 'Search' : mode === 'git' ? 'Source control' : 'Claude configuration'}</span>
        {mode === 'git' && (
          <button className="wb-icon-button" title="Refresh Git status" onClick={onRefreshGit}>
            <ArrowClockwise size={14} />
          </button>
        )}
        {mode === 'claude' && (
          <button className="wb-icon-button" title="Refresh Claude configuration" onClick={onRefreshClaudeConfig}>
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
        <button className={mode === 'claude' ? 'active' : ''} onClick={() => onMode('claude')} title="Claude configuration">
          <Robot size={16} />
          {claudeConfig.length > 0 && <span className="wb-count">{claudeConfig.length}</span>}
        </button>
      </div>
      {mode === 'files' && (
        <div className="wb-tree" role="tree">
          <div className="wb-workspace-label" title={workspace.folderPath}>
            <span>{workspace.alias || workspace.name}</span>
            <div>
              <button title="New file in workspace root" onClick={() => { void createWorkspaceEntry(false) }}><Plus size={12} /></button>
              <button title="New folder in workspace root" onClick={() => { void createWorkspaceEntry(true) }}><FolderOpen size={12} /></button>
            </div>
          </div>
          {fileMutationStatus && <div className="wb-tree-status" title={fileMutationStatus}>{fileMutationStatus}</div>}
          {loading
            ? <div className="wb-empty-copy">Reading workspace…</div>
            : entries.map(entry => <FileTreeNode key={entry.path} entry={entry} depth={0} onOpen={onOpen} onRename={entry => { void renameWorkspaceEntry(entry) }} onDelete={entry => { void deleteWorkspaceEntry(entry) }} />)}
        </div>
      )}
      {mode === 'search' && (
        <div className="wb-search-panel">
          <div className="wb-search-kind">
            <button className={searchKind === 'text' ? 'active' : ''} onClick={() => setSearchKind('text')}>Text</button>
            <button className={searchKind === 'files' ? 'active' : ''} onClick={() => setSearchKind('files')}>Files</button>
          </div>
          <label className="wb-search-box">
            <MagnifyingGlass size={14} />
            <input autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder={searchKind === 'text' ? 'Search workspace text' : 'Find files'} />
          </label>
          <div className="wb-result-list">
            {query && results.length === 0 && textResults.length === 0 && <div className="wb-empty-copy">No matches</div>}
            {textResults.map((result, index) => (
              <button key={`${result.path}:${result.line}:${index}`} onClick={() => onOpen(result.path, result.line, result.column)} title={`${result.path}:${result.line}`}>
                <Code size={14} />
                <span>{result.preview || basename(result.path)}</span>
                <small>{result.path.replace(workspace.folderPath, '').replace(/^[\\/]/, '')}:{result.line}</small>
              </button>
            ))}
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
        <div className="wb-source-control-view">
          <div className="wb-source-section-label">Changes <span>{gitFiles.length}</span></div>
          <div className="wb-result-list wb-git-list">
            {gitFiles.length === 0 && <div className="wb-empty-copy"><Check size={15} /> Working tree is clean</div>}
            {gitFiles.map(file => {
              const untracked = file.status === '??'
              const staged = !untracked && !!file.status[0] && file.status[0] !== ' '
              const unstaged = untracked || file.status.length < 2 || (!!file.status[1] && file.status[1] !== ' ')
              const busy = gitBusy === file.file
              return (
                <div className="wb-git-row" key={`${file.status}:${file.file}`}>
                  <button className="wb-git-file" onClick={() => onOpen(joinPath(workspace.folderPath, file.file))}>
                    <span className="wb-git-status">{file.status.trim() || 'M'}</span>
                    <span>{basename(file.file)}</span>
                    <small>{file.file}</small>
                  </button>
                  <div className="wb-git-actions">
                    {unstaged && <button disabled={busy} title="Stage file" onClick={() => onGitAction('stage', file)}><Plus size={12} /></button>}
                    {staged && <button disabled={busy} title="Unstage file" onClick={() => onGitAction('unstage', file)}><Minus size={12} /></button>}
                    {!untracked && <button disabled={busy} title="Revert all changes in file" onClick={() => onGitAction('revert', file)}><ArrowClockwise size={12} /></button>}
                    <button disabled={busy} title="Ask Claude about this file" onClick={() => onAskClaude(file)}><Robot size={12} /></button>
                  </div>
                </div>
              )
            })}
          </div>
          <div className="wb-source-section-label">History <span>{gitLog.length}</span></div>
          <div className="wb-git-history">
            {gitLog.map(commit => (
              <button key={commit.hash} onClick={() => onOpenCommit(commit)} title={`${commit.hash}\n${commit.author}\n${commit.date}`}>
                <i />
                <span>{commit.message}</span>
                <small>{commit.hash.slice(0, 8)} · {commit.author} · {formatCompactDate(commit.date)}</small>
              </button>
            ))}
            {gitLog.length === 0 && <div className="wb-empty-copy">No commits found</div>}
          </div>
        </div>
      )}
      {mode === 'claude' && (
        <div className="wb-claude-config-list">
          <div className="wb-claude-config-note">Official formats are preserved. MCP values and global/managed files remain redacted or read-only.</div>
          {claudeConfig.map(entry => (
            <button key={`${entry.scope}:${entry.path}`} onClick={() => onOpenClaudeConfig(entry)} title={entry.path}>
              <span className={`kind-${entry.kind}`}>{entry.kind.slice(0, 1).toUpperCase()}</span>
              <strong>{entry.name}</strong>
              <small>{entry.scope} · {entry.summary}</small>
              {!entry.editable && <i>Read-only</i>}
            </button>
          ))}
          {claudeConfig.length === 0 && <div className="wb-empty-copy">No CLAUDE.md, project settings, rules, skills, agents, commands, or MCP configuration found.</div>}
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
  const [bottomOpen, setBottomOpen] = useState(() => localStorage.getItem('wb.panel.bottom') === 'true')
  const [explorerOpen, setExplorerOpen] = useState(() => localStorage.getItem('wb.panel.explorer') !== 'false')
  const [agentsOpen, setAgentsOpen] = useState(() => localStorage.getItem('wb.panel.agents') !== 'false')
  const [claudePanelOpen, setClaudePanelOpen] = useState(() => localStorage.getItem('wb.panel.claude') !== 'false')
  const [documents, setDocuments] = useState<EditorDocument[]>([])
  const [activePath, setActivePath] = useState<string | null>(null)
  const [gitFiles, setGitFiles] = useState<GitFile[]>([])
  const [gitLog, setGitLog] = useState<GitLogEntry[]>([])
  const [gitDiff, setGitDiff] = useState('')
  const [gitReviewTitle, setGitReviewTitle] = useState('Working tree review')
  const [gitBusy, setGitBusy] = useState<string | null>(null)
  const [problemsByPath, setProblemsByPath] = useState<Record<string, WorkbenchProblem[]>>({})
  const [workspaceProblems, setWorkspaceProblems] = useState<WorkbenchProblem[]>([])
  const [diagnosticsBusy, setDiagnosticsBusy] = useState(false)
  const [diagnosticsStatus, setDiagnosticsStatus] = useState('Monaco reports diagnostics for open files. Run workspace checks to use project-local TypeScript and ESLint.')
  const [branch, setBranch] = useState<string | null>(null)
  const [intelligence, setIntelligence] = useState<ProjectIntelligence>(EMPTY_INTELLIGENCE)
  const [intelligenceLoading, setIntelligenceLoading] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [previewState, setPreviewState] = useState<PreviewState>('idle')
  const [previewExternal, setPreviewExternal] = useState(false)
  const [previewUrl, setPreviewUrl] = useState('http://127.0.0.1:5173')
  const [loadedPreviewUrl, setLoadedPreviewUrl] = useState('http://127.0.0.1:5173')
  const [previewWidth, setPreviewWidth] = useState<number>(1024)
  const [previewReloadToken, setPreviewReloadToken] = useState(0)
  const [browserTabs, setBrowserTabs] = useState<WorkbenchBrowserTab[]>([])
  const [activeBrowserTabId, setActiveBrowserTabId] = useState<string | null>(null)
  const [browserWebviewLabels, setBrowserWebviewLabels] = useState<Record<string, string>>({})
  const [previewOutput, setPreviewOutput] = useState('')
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewCommand, setPreviewCommand] = useState('')
  const [previewCwd, setPreviewCwd] = useState('')
  const [previewSettingsOpen, setPreviewSettingsOpen] = useState(false)
  const [previewToolsOpen, setPreviewToolsOpen] = useState(false)
  const [previewStatus, setPreviewStatus] = useState('Not started')
  const [previewDetached, setPreviewDetached] = useState(false)
  const [designMode, setDesignMode] = useState(false)
  const [designModeStatus, setDesignModeStatus] = useState('Waiting for preview')
  const [previewWebviewLabel, setPreviewWebviewLabel] = useState<string | null>(null)
  const [visualPacket, setVisualPacket] = useState<VisualContextPacketV1 | null>(null)
  const [beforeVisualPacket, setBeforeVisualPacket] = useState<VisualContextPacketV1 | null>(null)
  const [afterVisualPacket, setAfterVisualPacket] = useState<VisualContextPacketV1 | null>(null)
  const [responsiveEvidence, setResponsiveEvidence] = useState<Record<number, VisualContextPacketV1>>({})
  const [responsiveCaptureBusy, setResponsiveCaptureBusy] = useState(false)
  const [beforeScreenshotUrl, setBeforeScreenshotUrl] = useState<string | null>(null)
  const [afterScreenshotUrl, setAfterScreenshotUrl] = useState<string | null>(null)
  const [visualCompareMode, setVisualCompareMode] = useState<'side-by-side' | 'overlay'>('side-by-side')
  const [visualTolerance, setVisualTolerance] = useState(0.08)
  const [visualDifference, setVisualDifference] = useState<number | null>(null)
  const [showPayload, setShowPayload] = useState(false)
  const [includeVisualContext, setIncludeVisualContext] = useState(true)
  const [claudeStarted, setClaudeStarted] = useState(false)
  const [claudePtyReady, setClaudePtyReady] = useState(false)
  const [claudeChatActivity, setClaudeChatActivity] = useState<ClaudeChatActivity>('starting')
  const [claudeView, setClaudeView] = useState<ClaudeView>(() => localStorage.getItem('workbench.claudeView') === 'cli' ? 'cli' : 'chat')
  const [claudeStreamingText, setClaudeStreamingText] = useState('')
  const [claudeStreamingThinking, setClaudeStreamingThinking] = useState('')
  const [claudeSessionTrace, setClaudeSessionTrace] = useState<ClaudeSessionTraceEntry[]>([])
  const [claudeSessionMeta, setClaudeSessionMeta] = useState<Record<string, unknown> | null>(null)
  const [lastClaudePreparationMs, setLastClaudePreparationMs] = useState<number | null>(null)
  const [composer, setComposer] = useState('')
  const [composerImages, setComposerImages] = useState<ComposerImage[]>([])
  const [composerFiles, setComposerFiles] = useState<ComposerFile[]>([])
  const [imagePreview, setImagePreview] = useState<{ src: string, label: string } | null>(null)
  const [composerStatus, setComposerStatus] = useState<string | null>(null)
  const [contextPickerOpen, setContextPickerOpen] = useState(false)
  const [contextQuery, setContextQuery] = useState('')
  const [contextResults, setContextResults] = useState<TreeEntry[]>([])
  const [stagedContextPaths, setStagedContextPaths] = useState<string[]>([])
  const [editorSelection, setEditorSelection] = useState<EditorSelectionContext | null>(null)
  const [checkpoint, setCheckpoint] = useState<CheckpointManifestV1 | null>(null)
  const [checkpointConflicts, setCheckpointConflicts] = useState<string[]>([])
  const [checkpointBusy, setCheckpointBusy] = useState(false)
  const [claudePath, setClaudePath] = useState<string | null>(null)
  const [claudeVersion, setClaudeVersion] = useState<string | null>(null)
  const [agentCapabilities, setAgentCapabilities] = useState<AgentCapabilities>(EMPTY_AGENT_CAPABILITIES)
  const [selectedModel, setSelectedModel] = useState(() => localStorage.getItem('wb.claude.model') || 'default')
  const [selectedEffort, setSelectedEffort] = useState(() => localStorage.getItem('wb.claude.effort') || 'auto')
  const [selectedPermissionMode, setSelectedPermissionMode] = useState(() => safeWorkbenchPermissionMode(localStorage.getItem('wb.claude.permissionMode') || undefined))
  const [claudeSessions, setClaudeSessions] = useState<ClaudeSessionListEntry[]>([])
  const [claudeConfig, setClaudeConfig] = useState<ClaudeConfigEntry[]>([])
  const [selectedClaudeConfig, setSelectedClaudeConfig] = useState<ClaudeConfigEntry | null>(null)
  const [observedSessionId, setObservedSessionId] = useState<string | null>(null)
  const [agentEvents, setAgentEvents] = useState<AgentEvent[]>([])
  const [liveAgentEvents, setLiveAgentEvents] = useState<AgentEvent[]>([])
  const [observedUsage, setObservedUsage] = useState<ClaudeTranscriptUsage | null>(null)
  const [observerStatus, setObserverStatus] = useState('Choose a Claude session to inspect its local transcript.')
  const [worktreeStatus, setWorktreeStatus] = useState<WorktreeStatus | null>(null)
  const [worktreeReviewOpen, setWorktreeReviewOpen] = useState(false)
  const [worktreeBusy, setWorktreeBusy] = useState(false)
  const [autosave, setAutosave] = useState(() => localStorage.getItem('workbench.autosave') === 'true')
  const [editorSplitPath, setEditorSplitPath] = useState<string | null>(null)
  const [markdownPreview, setMarkdownPreview] = useState(false)
  const [minimapEnabled, setMinimapEnabled] = useState(false)
  const [activePlainTerminalId, setActivePlainTerminalId] = useState<string | null>(null)
  const [splitPlainTerminalId, setSplitPlainTerminalId] = useState<string | null>(null)
  const [explorerWidth, setExplorerWidth] = useState(() => Number(localStorage.getItem('workbench.explorerWidth')) || 245)
  const [agentsWidth, setAgentsWidth] = useState(() => Number(localStorage.getItem('workbench.agentsWidth')) || 220)
  const [claudeWidth, setClaudeWidth] = useState(() => Number(localStorage.getItem('workbench.claudeWidth')) || 390)
  const [bottomHeight, setBottomHeight] = useState(() => Number(localStorage.getItem('workbench.bottomHeight')) || 260)
  const [visualThumbnailUrls, setVisualThumbnailUrls] = useState<Record<string, string>>({})
  const [sentVisualMessages, setSentVisualMessages] = useState<SentVisualMessage[]>([])
  const [transcriptImageUrls, setTranscriptImageUrls] = useState<Record<string, string>>({})
  const [activeAgentChatIds, setActiveAgentChatIds] = useState<Record<string, string>>(() => persistedStringMap('workbench.activeAgentChats'))
  const [agentSearch, setAgentSearch] = useState('')
  const [queuedPrompts, setQueuedPrompts] = useState<QueuedPrompt[]>([])
  const [pendingPermission, setPendingPermission] = useState<PendingPermission | null>(null)
  const [pendingQuestion, setPendingQuestion] = useState<PendingAskUser | null>(null)
  const [askAnswers, setAskAnswers] = useState<Record<string, AskAnswerValue>>({})
  const [askOtherText, setAskOtherText] = useState<Record<string, string>>({})
  const [permissionFeedback, setPermissionFeedback] = useState('')
  const [activePlanPath, setActivePlanPath] = useState<string | null>(null)
  const [activePlanContent, setActivePlanContent] = useState<string | null>(null)
  const [agentSessionReady, setAgentSessionReady] = useState(false)
  const previewProcessRef = useRef<string | null>(null)
  const previewDiscoveryRef = useRef(0)
  const detectedPreviewUrlRef = useRef('http://127.0.0.1:5173')
  const editorRef = useRef<MonacoEditor.IStandaloneCodeEditor | null>(null)
  const editorSelectionDisposableRef = useRef<{ dispose(): void } | null>(null)
  const pendingEditorLineRef = useRef<number | null>(null)
  const visualBridgeSessionRef = useRef<string | null>(null)
  const pendingVisualCaptureRef = useRef<((packet: VisualContextPacketV1 | null) => void) | null>(null)
  const pendingVisualPromptRef = useRef<string | null>(null)
  const visualPreparationSequenceRef = useRef(0)
  const sendVisualPromptRef = useRef<(prompt: string) => void>(() => {})
  const metadataHydratedWorkspaceRef = useRef<string | null>(null)
  const browserTabsHydratedWorkspaceRef = useRef<string | null>(null)
  const liveTranscriptRef = useRef('')
  const pendingClaudePromptAtRef = useRef<number | null>(null)
  const transcriptReadFailuresRef = useRef(0)
  const chatEndRef = useRef<HTMLDivElement | null>(null)
  const autosaveTimersRef = useRef<Map<string, number>>(new Map())
  const currentWorkspace = state.workspaces.find(workspace => workspace.id === state.activeWorkspaceId) || state.workspaces[0]
  const projectPreviewTabId = currentWorkspace ? `project-preview-${currentWorkspace.id}` : ''
  const activeBrowserTab = browserTabs.find(tab => tab.id === activeBrowserTabId) || browserTabs[0] || null
  const activeBrowserWebviewLabel = activeBrowserTab?.kind === 'preview'
    ? previewWebviewLabel
    : activeBrowserTab ? browserWebviewLabels[activeBrowserTab.id] || null : null
  const inspectableBrowserUrl = activeBrowserTab && isLoopbackUrl(activeBrowserTab.url) ? activeBrowserTab.url : null
  const inspectWebviewLabel = inspectableBrowserUrl ? activeBrowserWebviewLabel : null
  const inspectSurfaceReady = activeBrowserTab?.kind === 'browser' || previewState === 'running' || previewState === 'starting'
  const activeDocument = documents.find(document => document.path === activePath) || null
  const splitDocument = documents.find(document => document.path === editorSplitPath && document.kind === 'text') || null
  const agentTerminals = currentWorkspace
    ? state.terminals.filter(terminal => terminal.workspaceId === currentWorkspace.id && (terminal.agentPreset === 'claude-cli' || terminal.agentPreset === 'claude-cli-worktree'))
    : []
  const preferredAgentTerminalId = currentWorkspace ? activeAgentChatIds[currentWorkspace.id] : undefined
  const agentTerminal = agentTerminals.find(terminal => terminal.id === preferredAgentTerminalId)
    || agentTerminals.find(terminal => terminal.id === state.focusedTerminalId)
    || agentTerminals[0]
  const activeClaudeModel = agentTerminal?.model?.trim() || selectedModel
  const activeClaudeEffort = typeof agentTerminal?.agentParams?.claudeCliEffort === 'string'
    ? agentTerminal.agentParams.claudeCliEffort
    : selectedEffort
  const activeClaudePermissionMode = safeWorkbenchPermissionMode(agentTerminal?.permissionMode || selectedPermissionMode)
  const plainTerminals = currentWorkspace
    ? state.terminals.filter(terminal => terminal.workspaceId === currentWorkspace.id && !terminal.agentPreset)
    : []
  const plainTerminal = plainTerminals.find(terminal => terminal.id === activePlainTerminalId) || plainTerminals[0]
  const splitPlainTerminal = plainTerminals.find(terminal => terminal.id === splitPlainTerminalId && terminal.id !== plainTerminal?.id)
  const modelOptions = useMemo(() => {
    const advertised = agentCapabilities.models.filter(Boolean)
    return [...new Set(advertised.length ? ['default', activeClaudeModel, ...advertised] : ['default', activeClaudeModel, 'best', 'sonnet', 'opus', 'haiku', 'sonnet[1m]', 'opus[1m]', 'opusplan'])]
  }, [activeClaudeModel, agentCapabilities.models])
  const effortOptions = useMemo(() => {
    const advertised = agentCapabilities.effortLevels.filter(level => ['low', 'medium', 'high', 'xhigh', 'max'].includes(level))
    return [...new Set(['auto', activeClaudeEffort, ...(advertised.length ? advertised : ['low', 'medium', 'high', 'xhigh', 'max'])])]
  }, [activeClaudeEffort, agentCapabilities.effortLevels])
  const awaitingClaudeInput = Boolean(pendingPermission || pendingQuestion)
  const claudeActivityLabel = awaitingClaudeInput
    ? 'Needs your input'
    : agentTerminal?.runtimeError || claudeChatActivity === 'attention'
    ? 'Needs attention'
    : !claudePtyReady || claudeChatActivity === 'starting'
      ? 'Starting CLI…'
      : claudeChatActivity === 'sending'
        ? 'Sending…'
        : claudeChatActivity === 'waiting'
          ? 'Waiting for Claude…'
          : claudeChatActivity === 'working'
            ? 'Claude is working…'
            : claudeChatActivity === 'replied'
              ? 'Replied'
              : 'Ready'
  const claudeTurnActive = !awaitingClaudeInput && (claudeChatActivity === 'sending' || claudeChatActivity === 'waiting' || claudeChatActivity === 'working')

  useEffect(() => {
    localStorage.setItem('workbench.agentsWidth', String(agentsWidth))
    localStorage.setItem('workbench.explorerWidth', String(explorerWidth))
    localStorage.setItem('workbench.claudeWidth', String(claudeWidth))
    localStorage.setItem('workbench.bottomHeight', String(bottomHeight))
  }, [agentsWidth, bottomHeight, claudeWidth, explorerWidth])

  useEffect(() => {
    localStorage.setItem('wb.panel.agents', String(agentsOpen))
    localStorage.setItem('wb.panel.explorer', String(explorerOpen))
    localStorage.setItem('wb.panel.claude', String(claudePanelOpen))
    localStorage.setItem('wb.panel.bottom', String(bottomOpen))
  }, [agentsOpen, bottomOpen, claudePanelOpen, explorerOpen])

  useEffect(() => {
    localStorage.setItem('workbench.activeAgentChats', JSON.stringify(activeAgentChatIds))
  }, [activeAgentChatIds])

  useEffect(() => {
    localStorage.setItem('workbench.claudeView', claudeView)
  }, [claudeView])

  useEffect(() => {
    if (!currentWorkspace || browserTabsHydratedWorkspaceRef.current !== currentWorkspace.id) return
    const retained = browserTabs.filter(tab => tab.kind === 'browser').slice(0, MAX_BROWSER_TABS - 1)
    localStorage.setItem(`workbench.browserTabs.${currentWorkspace.id}`, JSON.stringify(retained))
  }, [browserTabs, currentWorkspace])

  useEffect(() => {
    if (!imagePreview) return
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setImagePreview(null)
    }
    window.addEventListener('keydown', close, true)
    return () => window.removeEventListener('keydown', close, true)
  }, [imagePreview])

  useEffect(() => {
    setVisualPacket(null)
    setResponsiveEvidence({})
    pendingVisualPromptRef.current = null
    if (activeBrowserTab && !isLoopbackUrl(activeBrowserTab.url)) {
      setDesignMode(false)
      setDesignModeStatus('Inspect is available on localhost project tabs')
    }
  }, [activeBrowserTab?.id, activeBrowserTab?.url])

  useEffect(() => {
    if (!currentWorkspace) return
    if (agentTerminal && activeAgentChatIds[currentWorkspace.id] !== agentTerminal.id) {
      setActiveAgentChatIds(previous => ({ ...previous, [currentWorkspace.id]: agentTerminal.id }))
    }
    setClaudeStarted(Boolean(agentTerminal))
    setClaudeChatActivity('starting')
    setQueuedPrompts([])
    setComposer('')
    setComposerImages([])
    setComposerFiles([])
    setVisualPacket(null)
    setSentVisualMessages([])
    setTranscriptImageUrls({})
    setImagePreview(null)
    setPendingPermission(null)
    setPendingQuestion(null)
    setAskAnswers({})
    setAskOtherText({})
    setPermissionFeedback('')
    setActivePlanPath(null)
    setActivePlanContent(null)
    setAgentSessionReady(false)
    setClaudeStreamingText('')
    setClaudeStreamingThinking('')
    setClaudeSessionTrace([])
    setClaudeSessionMeta(null)
    setLastClaudePreparationMs(null)
    liveTranscriptRef.current = ''
    pendingClaudePromptAtRef.current = null
    transcriptReadFailuresRef.current = 0
  }, [agentTerminal?.id, agentTerminal?.claudeCliRestartToken, currentWorkspace?.id])

  useEffect(() => {
    if (!agentTerminal) return
    if (!agentTerminal.model?.trim()) workspaceStore.updateTerminalModel(agentTerminal.id, activeClaudeModel)
    if (typeof agentTerminal.agentParams?.claudeCliEffort !== 'string') {
      workspaceStore.updateTerminalAgentParams(agentTerminal.id, { claudeCliEffort: activeClaudeEffort })
    }
    if (safeWorkbenchPermissionMode(agentTerminal.permissionMode) !== agentTerminal.permissionMode?.trim()) {
      workspaceStore.updateTerminalPermissionMode(agentTerminal.id, activeClaudePermissionMode)
      localStorage.setItem('wb.claude.permissionMode', activeClaudePermissionMode)
      setSelectedPermissionMode(activeClaudePermissionMode)
    }
  }, [activeClaudeEffort, activeClaudeModel, activeClaudePermissionMode, agentTerminal?.id])

  useEffect(() => {
    if (!agentTerminal || !claudePtyReady) {
      setClaudeChatActivity('starting')
      return
    }
    setClaudeChatActivity(previous => previous === 'starting' || previous === 'attention' ? 'ready' : previous)
  }, [agentTerminal?.id, claudePtyReady])

  useEffect(() => {
    if (!agentTerminal || !currentWorkspace) return
    let cancelled = false
    const sessionId = agentTerminal.id
    const api = host.claude

    const appendTrace = (kind: ClaudeSessionTraceEntry['kind'], detail: string) => {
      if (!detail.trim()) return
      setClaudeSessionTrace(previous => [...previous, {
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        timestamp: Date.now(),
        kind,
        detail: detail.trim().slice(0, 12_000),
      }].slice(-300))
    }

    const appendAgentEvent = (event: AgentEvent) => {
      setLiveAgentEvents(previous => [...previous, event].slice(-240))
    }

    const rememberSdkSessionId = (value: unknown) => {
      if (!value || typeof value !== 'object') return
      const record = value as Record<string, unknown>
      const sdkSessionId = record.sdkSessionId ?? record.session_id
      if (typeof sdkSessionId === 'string' && sdkSessionId) {
        workspaceStore.setTerminalSdkSessionId(sessionId, sdkSessionId)
      }
    }

    const adoptPendingState = (state: ClaudeSessionState | null | undefined) => {
      const permission = state?.pendingPermission as PendingPermission | null | undefined
      const question = state?.pendingAskUser
      if (permission?.toolUseId) setPendingPermission(permission)
      if (question) setPendingQuestion(normalizePendingAskUser(question))
      if (typeof state?.isStreaming === 'boolean') {
        setClaudeChatActivity(state.isStreaming ? 'working' : 'ready')
      }
      if (typeof state?.streamingText === 'string') setClaudeStreamingText(state.streamingText)
      if (typeof state?.streamingThinking === 'string') setClaudeStreamingThinking(state.streamingThinking)
      for (const item of state?.messages || []) {
        if ('role' in item) {
          if (item.role === 'user' || item.role === 'assistant') appendAgentEvent({
            version: '1.0.0', type: 'message', sessionId, role: item.role,
            text: item.content, timestamp: item.timestamp || Date.now(),
          })
        } else {
          appendAgentEvent({
            version: '1.0.0', type: item.status === 'running' ? 'tool.started' : 'tool.completed',
            sessionId, toolId: item.id, name: item.toolName,
            summary: item.description || item.result, timestamp: item.timestamp || Date.now(),
          })
        }
      }
    }

    const unsubs = [
      api.onMessage((sid: string, value: unknown) => {
        if (sid !== sessionId) return
        const message = value as ClaudeMessage
        appendTrace('message', `${message.role}: ${message.thinking || message.content}`)
        if ((message.role === 'user' || message.role === 'assistant') && message.content?.trim()) {
          appendAgentEvent({
            version: '1.0.0', type: 'message', sessionId, role: message.role,
            text: message.content, timestamp: message.timestamp || Date.now(),
          })
        }
        if (message.role === 'assistant' && message.content?.trim()) {
          pendingClaudePromptAtRef.current = null
          setClaudeChatActivity('replied')
          setClaudeStreamingText('')
          setClaudeStreamingThinking('')
          setComposerStatus(null)
        } else if (message.role === 'user') {
          setClaudeChatActivity('waiting')
        }
      }),
      api.onToolUse((sid: string, value: unknown) => {
        if (sid !== sessionId) return
        const tool = value as ClaudeToolCall
        appendTrace('tool', `${tool.status}: ${tool.toolName}${tool.description ? ` — ${tool.description}` : ''}`)
        appendAgentEvent({
          version: '1.0.0', type: tool.status === 'running' ? 'tool.started' : 'tool.completed',
          sessionId, toolId: tool.id, name: tool.toolName,
          summary: tool.description || tool.result, timestamp: tool.timestamp || Date.now(),
        })
        setClaudeChatActivity('working')
        if (tool.toolName === 'EnterPlanMode') {
          setActivePlanPath(null)
          setActivePlanContent(null)
        }
        const planPath = tool.toolName === 'ExitPlanMode' && typeof tool.input?.planFilePath === 'string'
          ? tool.input.planFilePath
          : null
        if (planPath) {
          setActivePlanPath(planPath)
          void host.fs.readFile(planPath).then(result => {
            if (!cancelled && result.content) setActivePlanContent(result.content)
          }).catch(() => {})
        }
      }),
      api.onToolResult((sid: string, value: unknown) => {
        if (sid !== sessionId) return
        const tool = value as ClaudeToolCall
        appendTrace('tool', `${tool.toolName || 'tool'} completed${tool.result ? ` — ${tool.result}` : ''}`)
      }),
      api.onStream((sid: string, value: unknown) => {
        if (sid !== sessionId || !value || typeof value !== 'object') return
        const stream = value as { text?: string; thinking?: string }
        if (stream.thinking) setClaudeStreamingThinking(previous => previous + stream.thinking)
        if (stream.text) setClaudeStreamingText(previous => previous + stream.text)
        if (stream.thinking || stream.text) setClaudeChatActivity('working')
      }),
      api.onStatus((sid: string, value: unknown) => {
        if (sid !== sessionId || !value || typeof value !== 'object') return
        const meta = value as Record<string, unknown>
        setClaudeSessionMeta(meta)
        rememberSdkSessionId(meta)
        const status = typeof meta.runtimeStatus === 'string' ? meta.runtimeStatus : ''
        const message = typeof meta.runtimeMessage === 'string' ? meta.runtimeMessage : ''
        if (status || message) appendTrace('status', [status, message].filter(Boolean).join(' — '))
      }),
      api.onPermissionRequest((sid: string, value: unknown) => {
        if (sid !== sessionId) return
        const permission = value as PendingPermission
        appendTrace('permission', `${permission.toolName}: ${permissionSummary(permission)}`)
        setPendingPermission(permission)
        setPermissionFeedback('')
        setClaudeChatActivity('attention')
        if (permission.toolName === 'ExitPlanMode' && typeof permission.input?.planFilePath === 'string') {
          const planPath = permission.input.planFilePath
          setActivePlanPath(planPath)
          void host.fs.readFile(planPath).then(result => {
            if (!cancelled && result.content) setActivePlanContent(result.content)
          }).catch(() => {})
        }
      }),
      api.onAskUser((sid: string, value: unknown) => {
        if (sid !== sessionId) return
        const question = normalizePendingAskUser(value)
        setPendingQuestion(question)
        appendTrace('question', question.questions.map(item => item.question).join('\n'))
        setAskAnswers({})
        setAskOtherText({})
        setClaudeChatActivity('attention')
      }),
      api.onPermissionResolved((sid: string, toolUseId: string) => {
        if (sid !== sessionId) return
        setPendingPermission(previous => previous?.toolUseId === toolUseId ? null : previous)
        setClaudeChatActivity('working')
      }),
      api.onAskUserResolved((sid: string, toolUseId: string) => {
        if (sid !== sessionId) return
        setPendingQuestion(previous => previous?.toolUseId === toolUseId ? null : previous)
        setClaudeChatActivity('working')
      }),
      api.onTurnEnd((sid: string, payload: { reason?: string }) => {
        if (sid !== sessionId) return
        pendingClaudePromptAtRef.current = null
        setPendingPermission(null)
        setPendingQuestion(null)
        appendTrace('result', `Turn ended: ${payload?.reason || 'completed'}`)
        setClaudeChatActivity(payload?.reason === 'error' ? 'attention' : 'ready')
      }),
      api.onError((sid: string, value: unknown) => {
        if (sid !== sessionId) return
        appendTrace('error', formatErrorMessage(value, 'Claude could not continue.'))
        setClaudeChatActivity('attention')
        setComposerStatus(formatErrorMessage(value, 'Claude could not continue.'))
      }),
      api.onResult((sid: string, value: unknown) => {
        if (sid !== sessionId || !value || typeof value !== 'object') return
        rememberSdkSessionId(value)
        appendTrace('result', JSON.stringify(value, null, 2))
      }),
    ]

    const start = async () => {
      setAgentSessionReady(false)
      setClaudePtyReady(false)
      setClaudeChatActivity('starting')
      let mcpConfigPath: string | undefined
      try {
        const prepared = await host.claude.prepareCliSession(
          agentTerminal.id,
          currentWorkspace.id,
          currentWorkspace.folderPath,
          agentTerminal.agentPreset || 'claude-cli',
          agentTerminal.claudeCliSessionId,
        ) as WorkbenchClaudePreparedSession
        mcpConfigPath = prepared.mcpConfigPath
        appendTrace('status', mcpConfigPath
          ? 'Workbench browser connected to Claude Chat.'
          : 'Workbench browser bridge was not available for this session.')
      } catch (error) {
        appendTrace('error', `Workbench browser bridge setup failed: ${formatErrorMessage(error, 'unknown error')}`)
      }
      const existing = await api.getSessionState(sessionId).catch(() => null) as ClaudeSessionState | null
      if (cancelled) return
      if (!existing) {
        const savedSdkSessionId = workspaceStore.getState().terminals.find(item => item.id === sessionId)?.sdkSessionId
        let resumedSuccessfully = false
        if (savedSdkSessionId) {
          try {
            const resumed = await api.resumeSession(
              sessionId,
              savedSdkSessionId,
              currentWorkspace.folderPath,
              activeClaudeModel === 'default' ? undefined : activeClaudeModel,
              'v1',
              undefined,
              undefined,
              undefined,
              'claude-code',
              undefined,
              undefined,
              activeClaudePermissionMode,
              activeClaudeEffort === 'auto' ? undefined : activeClaudeEffort,
              undefined,
              undefined,
              mcpConfigPath,
            ) as { stale?: boolean } | null
            if (resumed?.stale) workspaceStore.setTerminalSdkSessionId(sessionId, undefined)
            else resumedSuccessfully = true
          } catch {
            workspaceStore.setTerminalSdkSessionId(sessionId, undefined)
          }
        }
        if (!resumedSuccessfully) {
          const started = await api.startSession(sessionId, {
            cwd: currentWorkspace.folderPath,
            permissionMode: activeClaudePermissionMode,
            model: activeClaudeModel === 'default' ? undefined : activeClaudeModel,
            effort: activeClaudeEffort === 'auto' ? undefined : activeClaudeEffort,
            apiVersion: 'v1',
            agentPreset: 'claude-code',
            mcpConfigPath,
          })
          if (!started) throw new Error('Claude host did not acknowledge session startup.')
        }
      }
      const state = await api.getSessionState(sessionId).catch(() => null) as ClaudeSessionState | null
      if (cancelled) return
      adoptPendingState(state)
      setAgentSessionReady(true)
      setClaudePtyReady(true)
      setClaudeChatActivity(previous => previous === 'starting' ? 'ready' : previous)
      appendTrace('status', 'Structured Claude Code session connected.')
      workspaceStore.setTerminalRuntimeError(sessionId, undefined)
    }

    void start().catch(error => {
      if (cancelled) return
      setAgentSessionReady(false)
      setClaudePtyReady(false)
      setClaudeChatActivity('attention')
      workspaceStore.setTerminalRuntimeError(sessionId, formatErrorMessage(error, 'Claude Agent session could not start.'))
    })

    return () => {
      cancelled = true
      unsubs.forEach(unsubscribe => unsubscribe?.())
    }
  }, [agentTerminal?.id, agentTerminal?.claudeCliRestartToken, currentWorkspace?.id])

  useEffect(() => {
    if (!currentWorkspace) return
    localStorage.setItem(`workbench.detachedPreview.${currentWorkspace.id}`, JSON.stringify({
      workspaceId: currentWorkspace.id,
      workspaceRoot: currentWorkspace.folderPath,
      workspaceName: currentWorkspace.alias || currentWorkspace.name,
      url: loadedPreviewUrl,
      width: previewWidth,
    }))
  }, [currentWorkspace, loadedPreviewUrl, previewWidth])

  useEffect(() => {
    if (!currentWorkspace) return
    setBrowserTabs(previous => previous.map(tab => tab.kind === 'preview'
      ? { ...tab, url: loadedPreviewUrl, address: loadedPreviewUrl }
      : tab))
  }, [currentWorkspace?.id, loadedPreviewUrl])

  useEffect(() => {
    if (getHostKind() !== 'tauri') return
    let disposed = false
    const cleanups: Array<() => void> = []
    void import('@tauri-apps/api/event').then(async ({ listen }) => {
      if (disposed) return
      cleanups.push(await listen<{ workspaceId: string, packet: VisualContextPacketV1 }>('workbench:detached-visual-packet', event => {
        if (event.payload.workspaceId !== currentWorkspace?.id) return
        const cleaned = sanitizeVisualPacket(event.payload.packet)
        if (cleaned.workspace.id !== currentWorkspace.id || cleaned.workspace.rootPath !== currentWorkspace.folderPath) return
        const sequence = ++visualPreparationSequenceRef.current
        void materializeVisualEvidence(cleaned).then(prepared => {
          if (disposed || sequence !== visualPreparationSequenceRef.current) return
          setVisualThumbnailUrls(prepared.thumbnails)
          setVisualPacket(prepared.packet)
          setIncludeVisualContext(true)
          if (prepared.packet.prompt) pendingVisualPromptRef.current = prepared.packet.prompt
          setDesignModeStatus(`${prepared.packet.elements.length} element${prepared.packet.elements.length === 1 ? '' : 's'} selected in detached preview`)
        })
      }))
      cleanups.push(await listen<{ workspaceId: string }>('workbench:detached-preview-closed', event => {
        if (event.payload.workspaceId === currentWorkspace?.id) setPreviewDetached(false)
      }))
    })
    return () => { disposed = true; cleanups.forEach(cleanup => cleanup()) }
  }, [currentWorkspace?.folderPath, currentWorkspace?.id])

  useEffect(() => {
    const sessionId = agentTerminal?.sdkSessionId || agentTerminal?.claudeCliSessionId
    if (!sessionId || !currentWorkspace) {
      liveTranscriptRef.current = ''
      setLiveAgentEvents([])
      return
    }
    let cancelled = false
    const refresh = async () => {
      try {
        const transcript = await host.claude.readWorkbenchSession(currentWorkspace.folderPath, sessionId) as string
        if (cancelled) return
        transcriptReadFailuresRef.current = 0
        if (transcript === liveTranscriptRef.current) return
        liveTranscriptRef.current = transcript
        const events = parseClaudeTranscript(transcript, sessionId).slice(-240)
        setLiveAgentEvents(events)
        const pendingAt = pendingClaudePromptAtRef.current
        if (pendingAt) {
          const turnEvents = events.filter(event => Number(event.timestamp || 0) >= pendingAt - 1_000)
          if (turnEvents.some(event => event.type === 'message' && event.role === 'assistant')) {
            pendingClaudePromptAtRef.current = null
            setClaudeChatActivity('replied')
            setComposerStatus(null)
          } else if (turnEvents.some(event => event.type === 'tool.started' || event.type === 'tool.completed')) {
            setClaudeChatActivity('working')
          } else {
            setClaudeChatActivity('waiting')
          }
        }
      } catch (error) {
        // Claude creates a new transcript lazily. Repeated failures after a prompt are actionable.
        transcriptReadFailuresRef.current += 1
        if (pendingClaudePromptAtRef.current && transcriptReadFailuresRef.current >= 3) {
          setClaudeChatActivity('attention')
          setComposerStatus(`Claude's session started, but Workbench cannot read its conversation: ${formatErrorMessage(error, 'transcript unavailable')}`)
        }
      }
    }
    void refresh()
    const timer = window.setInterval(() => { void refresh() }, 1400)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [agentTerminal?.claudeCliSessionId, agentTerminal?.sdkSessionId, currentWorkspace?.folderPath])

  useEffect(() => {
    let cancelled = false
    const imagePaths = [...new Set(liveAgentEvents.flatMap(event => event.type === 'message' && event.role === 'user'
      ? event.attachments?.images || []
      : []))]
    for (const path of imagePaths) {
      void host.image.readAsDataUrl(path).then(dataUrl => {
        if (cancelled || !dataUrl) return
        setTranscriptImageUrls(previous => previous[path] ? previous : { ...previous, [path]: dataUrl })
      }).catch(() => {})
    }
    return () => { cancelled = true }
  }, [liveAgentEvents])

  useEffect(() => {
    let cancelled = false
    const imagePaths = [...new Set(sentVisualMessages.flatMap(message => message.packet?.elements
      .map(element => element.elementScreenshotPath)
      .filter((path): path is string => !!path) || []))]
    for (const path of imagePaths) {
      void host.image.readAsDataUrl(path).then(dataUrl => {
        if (cancelled || !dataUrl) return
        setTranscriptImageUrls(previous => previous[path] ? previous : { ...previous, [path]: dataUrl })
      }).catch(() => {})
    }
    return () => { cancelled = true }
  }, [sentVisualMessages])

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ block: 'end' })
  }, [liveAgentEvents.length])

  useEffect(() => {
    if (!visualPacket?.packetId || !pendingVisualPromptRef.current) return
    const prompt = pendingVisualPromptRef.current
    pendingVisualPromptRef.current = null
    const timer = window.setTimeout(() => sendVisualPromptRef.current(prompt), 0)
    return () => window.clearTimeout(timer)
  }, [visualPacket?.packetId])

  useEffect(() => {
    const packet = visualPacket
    if (!packet?.elements.length) {
      setVisualThumbnailUrls({})
      return
    }
    let cancelled = false
    const pageSourcePromise = packet.page.screenshotPath
      ? host.image.readAsDataUrl(packet.page.screenshotPath).catch(() => null)
      : Promise.resolve(null)
    void Promise.all(packet.elements.slice(0, 12).map(async element => {
      if (element.elementScreenshotPath) {
        try { return [element.id, await host.image.readAsDataUrl(element.elementScreenshotPath)] as const } catch { /* crop from the page capture below */ }
      }
      const pageSource = await pageSourcePromise
      if (!pageSource) return null
      try {
        const dataUrl = await cropElementThumbnail(pageSource, element, packet.page.viewport)
        const savedPath = await host.image.saveTempDataUrl(dataUrl, `selected-${element.componentName || element.tagName}-${element.id}.jpg`).catch(() => null)
        if (savedPath && !cancelled) {
          setVisualPacket(previous => previous?.packetId === packet.packetId
            ? { ...previous, elements: previous.elements.map(item => item.id === element.id ? { ...item, elementScreenshotPath: savedPath } : item) }
            : previous)
        }
        return [element.id, dataUrl] as const
      } catch {
        return null
      }
    }))
      .then(entries => { if (!cancelled) setVisualThumbnailUrls(Object.fromEntries(entries.filter((entry): entry is readonly [string, string] => !!entry))) })
      .catch(() => { if (!cancelled) setVisualThumbnailUrls({}) })
    return () => { cancelled = true }
  }, [visualPacket?.packetId])

  const ensureTerminal = useCallback((preset?: 'claude-cli' | 'claude-cli-worktree'): TerminalInstance | null => {
    const workspace = workspaceStore.getState().workspaces.find(item => item.id === workspaceStore.getState().activeWorkspaceId)
    if (!workspace) return null
    const existing = workspaceStore.getState().terminals.find(terminal => (
      terminal.workspaceId === workspace.id && (preset ? terminal.agentPreset === preset : !terminal.agentPreset)
    ))
    if (existing) {
      if (!preset) setActivePlainTerminalId(existing.id)
      return existing
    }
    const terminal = workspaceStore.addTerminal(workspace.id, preset)
    if (!preset) setActivePlainTerminalId(terminal.id)
    void workspaceStore.save()
    return terminal
  }, [])

  const activateAgentChat = useCallback((terminal: TerminalInstance) => {
    setActiveAgentChatIds(previous => ({ ...previous, [terminal.workspaceId]: terminal.id }))
    workspaceStore.setActiveWorkspace(terminal.workspaceId)
    workspaceStore.setFocusedTerminal(terminal.id)
    setClaudeStarted(true)
    setClaudePanelOpen(true)
  }, [])

  const createClaudeChat = useCallback((isolated = false): TerminalInstance | null => {
    const storeState = workspaceStore.getState()
    const workspace = storeState.workspaces.find(item => item.id === storeState.activeWorkspaceId)
    if (!workspace) return null
    const count = storeState.terminals.filter(item => item.workspaceId === workspace.id && (item.agentPreset === 'claude-cli' || item.agentPreset === 'claude-cli-worktree')).length + 1
    const terminal = workspaceStore.addTerminal(workspace.id, isolated ? 'claude-cli-worktree' : 'claude-cli')
    workspaceStore.renameTerminal(terminal.id, isolated ? `Isolated chat ${count}` : `New chat ${count}`)
    workspaceStore.updateTerminalModel(terminal.id, selectedModel)
    workspaceStore.updateTerminalAgentParams(terminal.id, { claudeCliEffort: selectedEffort })
    workspaceStore.updateTerminalPermissionMode(terminal.id, selectedPermissionMode)
    const configuredTerminal: TerminalInstance = {
      ...terminal,
      model: selectedModel,
      permissionMode: selectedPermissionMode,
      agentParams: { ...(terminal.agentParams || {}), claudeCliEffort: selectedEffort },
    }
    activateAgentChat(configuredTerminal)
    void workspaceStore.save()
    return configuredTerminal
  }, [activateAgentChat, selectedEffort, selectedModel, selectedPermissionMode])

  const closeAgentChat = useCallback(async (terminal: TerminalInstance) => {
    const chatName = terminal.alias || terminal.title || 'this chat'
    const confirmed = await host.dialog.confirm(
      `Delete “${chatName}” from Claude Workbench? Its Claude transcript stays on this computer and can be resumed later by session ID.`,
      'Delete chat',
    )
    if (!confirmed) return
    void host.pty.kill(terminal.id).catch(() => {})
    void host.claude.stopSession(terminal.id).catch(() => {})
    if (terminal.claudeCliSessionId) void host.claude.cleanupWorkbenchContext(terminal.claudeCliSessionId).catch(() => {})
    const siblings = workspaceStore.getState().terminals.filter(item => item.id !== terminal.id && item.workspaceId === terminal.workspaceId && (item.agentPreset === 'claude-cli' || item.agentPreset === 'claude-cli-worktree'))
    workspaceStore.removeTerminal(terminal.id)
    setActiveAgentChatIds(previous => {
      const next = { ...previous }
      if (next[terminal.workspaceId] === terminal.id) {
        if (siblings[0]) next[terminal.workspaceId] = siblings[0].id
        else delete next[terminal.workspaceId]
      }
      return next
    })
    setClaudePtyReady(false)
    void workspaceStore.save()
  }, [])

  const createPlainTerminal = useCallback((asSplit = false): TerminalInstance | null => {
    const storeState = workspaceStore.getState()
    const workspace = storeState.workspaces.find(item => item.id === storeState.activeWorkspaceId)
    if (!workspace) return null
    const terminalNumber = storeState.terminals.filter(item => item.workspaceId === workspace.id && !item.agentPreset).length + 1
    const terminal = workspaceStore.addTerminal(workspace.id)
    workspaceStore.renameTerminal(terminal.id, `Terminal ${terminalNumber}`)
    if (asSplit) setSplitPlainTerminalId(terminal.id)
    else setActivePlainTerminalId(terminal.id)
    workspaceStore.setFocusedTerminal(terminal.id)
    void workspaceStore.save()
    return terminal
  }, [])

  const closePlainTerminal = useCallback((id: string) => {
    void host.pty.kill(id).catch(() => {})
    const remaining = workspaceStore.getState().terminals.filter(item => item.id !== id && item.workspaceId === currentWorkspace?.id && !item.agentPreset)
    workspaceStore.removeTerminal(id)
    setActivePlainTerminalId(previous => previous === id ? remaining[0]?.id || null : previous)
    setSplitPlainTerminalId(previous => previous === id ? null : previous)
    void workspaceStore.save()
  }, [currentWorkspace?.id])

  const toggleTerminalSplit = useCallback(() => {
    if (splitPlainTerminalId) {
      setSplitPlainTerminalId(null)
      return
    }
    const candidate = plainTerminals.find(terminal => terminal.id !== plainTerminal?.id)
    if (candidate) {
      setSplitPlainTerminalId(candidate.id)
      return
    }
    createPlainTerminal(true)
  }, [createPlainTerminal, plainTerminal?.id, plainTerminals, splitPlainTerminalId])

  useEffect(() => {
    const focused = plainTerminals.find(terminal => terminal.id === state.focusedTerminalId)
    setActivePlainTerminalId(previous => (
      plainTerminals.some(terminal => terminal.id === previous)
        ? previous
        : focused?.id || plainTerminals[0]?.id || null
    ))
    setSplitPlainTerminalId(previous => plainTerminals.some(terminal => terminal.id === previous) ? previous : null)
  }, [currentWorkspace?.id, plainTerminals.length, state.focusedTerminalId])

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

  useEffect(() => () => editorSelectionDisposableRef.current?.dispose(), [])

  useEffect(() => {
    setStagedContextPaths([])
    setContextPickerOpen(false)
    setEditorSelection(null)
  }, [currentWorkspace?.id])

  useEffect(() => {
    if (editorSelection?.path !== activePath) setEditorSelection(null)
  }, [activePath, editorSelection?.path])

  useEffect(() => {
    if (!contextPickerOpen || !currentWorkspace || !contextQuery.trim()) {
      setContextResults([])
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void host.fs.search(currentWorkspace.folderPath, contextQuery.trim(), true)
        .then((results: TreeEntry[]) => { if (!cancelled) setContextResults(results.slice(0, 30)) })
        .catch(() => { if (!cancelled) setContextResults([]) })
    }, 120)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [contextPickerOpen, contextQuery, currentWorkspace])

  useEffect(() => {
    let cancelled = false
    const beforePath = beforeVisualPacket?.page.screenshotPath
    const afterPath = afterVisualPacket?.page.screenshotPath
    setBeforeScreenshotUrl(null)
    setAfterScreenshotUrl(null)
    if (beforePath) void host.image.readAsDataUrl(beforePath).then((value: string) => { if (!cancelled) setBeforeScreenshotUrl(value) }).catch(() => {})
    if (afterPath) void host.image.readAsDataUrl(afterPath).then((value: string) => { if (!cancelled) setAfterScreenshotUrl(value) }).catch(() => {})
    return () => { cancelled = true }
  }, [afterVisualPacket?.page.screenshotPath, beforeVisualPacket?.page.screenshotPath])

  useEffect(() => {
    if (!beforeScreenshotUrl || !afterScreenshotUrl) {
      setVisualDifference(null)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void compareScreenshots(beforeScreenshotUrl, afterScreenshotUrl, visualTolerance)
        .then(difference => { if (!cancelled) setVisualDifference(difference) })
        .catch(() => { if (!cancelled) setVisualDifference(null) })
    }, 120)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [afterScreenshotUrl, beforeScreenshotUrl, visualTolerance])

  const refreshGit = useCallback(async () => {
    if (!currentWorkspace) return
    const [status, diff, currentBranch, log] = await Promise.all([
      host.git.getStatus(currentWorkspace.folderPath).catch(() => []),
      host.git.getDiff(currentWorkspace.folderPath).catch(() => ''),
      host.git.getBranch(currentWorkspace.folderPath).catch(() => null),
      host.git.getLog(currentWorkspace.folderPath, 50).catch(() => []),
    ])
    setGitFiles(status)
    setGitDiff(diff)
    setBranch(currentBranch)
    setGitLog(log)
    setGitReviewTitle('Working tree review')
  }, [currentWorkspace])

  const refreshClaudeConfiguration = useCallback(async () => {
    if (!currentWorkspace) return
    const entries = await host.claude.inspectWorkbenchConfiguration(currentWorkspace.folderPath).catch(() => []) as ClaudeConfigEntry[]
    setClaudeConfig(entries)
  }, [currentWorkspace])

  const openGitCommit = useCallback(async (commit: GitLogEntry) => {
    if (!currentWorkspace) return
    const diff = await host.git.getDiff(currentWorkspace.folderPath, commit.hash).catch(() => '')
    setGitDiff(diff)
    setGitReviewTitle(`${commit.hash.slice(0, 8)} · ${commit.message}`)
    setCenterMode('diff')
  }, [currentWorkspace])

  const runGitAction = useCallback(async (action: 'stage' | 'unstage' | 'revert', file: GitFile) => {
    if (!currentWorkspace || gitBusy) return
    if (action === 'revert') {
      const confirmed = await host.dialog.confirm(
        `Discard every staged and unstaged change to ${file.file}? This restores the file from HEAD.`,
        'Revert file changes',
      )
      if (!confirmed) return
    }
    setGitBusy(file.file)
    setComposerStatus(`${action === 'stage' ? 'Staging' : action === 'unstage' ? 'Unstaging' : 'Reverting'} ${file.file}…`)
    try {
      const result = action === 'stage'
        ? await host.git.stage(currentWorkspace.folderPath, file.file)
        : action === 'unstage'
          ? await host.git.unstage(currentWorkspace.folderPath, file.file)
          : await host.git.revertFile(currentWorkspace.folderPath, file.file)
      if (!result.ok) throw new Error(result.error || `Unable to ${action} file.`)
      setComposerStatus(`${file.file} ${action === 'stage' ? 'staged' : action === 'unstage' ? 'unstaged' : 'restored from HEAD'}.`)
      await refreshGit()
    } catch (error) {
      setComposerStatus(String(error instanceof Error ? error.message : error))
    } finally {
      setGitBusy(null)
    }
  }, [currentWorkspace, gitBusy, refreshGit])

  const askClaudeAboutGitFile = useCallback((file: GitFile) => {
    setComposer(previous => {
      const next = `Review the current Git changes in @${file.file} and help me improve or fix them.`
      return previous.trim() ? `${previous.trim()}\n\n${next}` : next
    })
    setComposerStatus(`${file.file} added to the Claude request.`)
  }, [])

  const refreshClaudeSessions = useCallback(async () => {
    if (!currentWorkspace) return
    try {
      const result = await host.claude.listSessions(currentWorkspace.folderPath) as ClaudeSessionListEntry[]
      const sessions = Array.isArray(result) ? result : []
      setClaudeSessions(sessions)
      void host.workbenchIndex.replaceClaudeSessions(
        currentWorkspace.id,
        sessions.map(session => ({ sessionId: session.sdkSessionId })),
      ).catch(() => {})
      setObserverStatus(sessions.length ? `${sessions.length} local Claude session${sessions.length === 1 ? '' : 's'} indexed read-only.` : 'No Claude session files were found for this workspace.')
    } catch (error) {
      setClaudeSessions([])
      setObserverStatus(error instanceof Error ? error.message : String(error))
    }
  }, [currentWorkspace])

  const refreshWorktree = useCallback(async () => {
    if (!agentTerminal?.worktreePath) {
      setWorktreeStatus(null)
      return null
    }
    const status = await host.worktree.status(agentTerminal.id).catch(() => null) as WorktreeStatus | null
    setWorktreeStatus(status)
    if (status?.mergedKind) workspaceStore.setTerminalWorktreeMergedKind(agentTerminal.id, status.mergedKind)
    return status
  }, [agentTerminal?.id, agentTerminal?.worktreePath])

  useEffect(() => {
    void refreshWorktree()
  }, [refreshWorktree])

  useEffect(() => {
    if (!currentWorkspace || !checkpoint) return
    void host.workbenchIndex.upsertCheckpoint(
      currentWorkspace.id,
      checkpoint.checkpointId,
      checkpoint.status,
      checkpoint,
    ).catch(() => {})
  }, [checkpoint, currentWorkspace])

  useEffect(() => {
    if (!currentWorkspace || !agentTerminal?.worktreePath || !worktreeStatus) return
    void host.workbenchIndex.upsertWorktree(
      currentWorkspace.id,
      agentTerminal.id,
      worktreeStatus.branchName,
      worktreeStatus.worktreePath,
      worktreeStatus.merged ? 'merged' : worktreeStatus.dirty ? 'dirty' : 'clean',
    ).catch(() => {})
  }, [agentTerminal?.id, agentTerminal?.worktreePath, currentWorkspace, worktreeStatus])

  const observeClaudeSession = useCallback(async (sessionId: string) => {
    if (!currentWorkspace || !sessionId) return
    setObservedSessionId(sessionId)
    setObserverStatus('Reading Claude session metadata…')
    try {
      const transcript = await host.claude.readWorkbenchSession(currentWorkspace.folderPath, sessionId) as string
      const events = parseClaudeTranscript(transcript, sessionId)
      setAgentEvents(events)
      setObservedUsage(calculateClaudeTranscriptUsage(transcript))
      setObserverStatus(`${events.length} normalized events. Values are authoritative only when present in Claude's own session file.`)
    } catch (error) {
      setAgentEvents([])
      setObservedUsage(null)
      setObserverStatus(error instanceof Error ? error.message : String(error))
    }
  }, [currentWorkspace])

  const resumeClaudeSession = useCallback(async (sessionId: string) => {
    const terminal = ensureTerminal('claude-cli')
    if (!terminal) return
    await host.pty.kill(terminal.id).catch(() => {})
    workspaceStore.setTerminalClaudeCliSessionId(terminal.id, sessionId)
    workspaceStore.bumpTerminalClaudeCliRestart(terminal.id)
    await workspaceStore.save()
    setClaudeStarted(true)
    setComposerStatus(`Resuming Claude session ${sessionId.slice(0, 8)} in the official CLI.`)
  }, [ensureTerminal])

  useEffect(() => {
    if (!currentWorkspace) return
    let cancelled = false
    setIntelligenceLoading(true)
    setDocuments([])
    setEditorSplitPath(null)
    setMarkdownPreview(false)
    setProblemsByPath({})
    setWorkspaceProblems([])
    setDiagnosticsStatus('Monaco reports diagnostics for open files. Run workspace checks to use project-local TypeScript and ESLint.')
    setActivePath(null)
    setPreviewCommand('')
    setPreviewCwd(currentWorkspace.folderPath)
    setPreviewDetached(false)
    setVisualPacket(null)
    setSentVisualMessages([])
    setTranscriptImageUrls({})
    setBeforeVisualPacket(null)
    setAfterVisualPacket(null)
    setResponsiveEvidence({})
    setDesignMode(false)
    setDesignModeStatus('Waiting for preview')
    setPreviewWebviewLabel(null)
    setBrowserWebviewLabels({})
    const defaultPreviewUrl = 'http://127.0.0.1:5173'
    let restoredBrowserTabs: WorkbenchBrowserTab[] = []
    try {
      const parsed = JSON.parse(localStorage.getItem(`workbench.browserTabs.${currentWorkspace.id}`) || '[]') as unknown
      if (Array.isArray(parsed)) {
        restoredBrowserTabs = parsed.filter((item): item is WorkbenchBrowserTab => {
          if (!item || typeof item !== 'object') return false
          const tab = item as Partial<WorkbenchBrowserTab>
          return tab.kind === 'browser' && typeof tab.id === 'string' && typeof tab.url === 'string' && /^https?:\/\//i.test(tab.url)
        }).slice(0, MAX_BROWSER_TABS - 1).map(tab => ({ ...tab, reloadToken: 0, address: tab.url }))
      }
    } catch {
      restoredBrowserTabs = []
    }
    setBrowserTabs([{ id: `project-preview-${currentWorkspace.id}`, kind: 'preview', title: 'Project preview', url: defaultPreviewUrl, address: defaultPreviewUrl, reloadToken: 0 }, ...restoredBrowserTabs])
    setActiveBrowserTabId(`project-preview-${currentWorkspace.id}`)
    browserTabsHydratedWorkspaceRef.current = currentWorkspace.id
    setCheckpoint(null)
    setCheckpointConflicts([])
    setClaudeStarted(workspaceStore.getState().terminals.some(terminal => terminal.workspaceId === currentWorkspace.id && (terminal.agentPreset === 'claude-cli' || terminal.agentPreset === 'claude-cli-worktree')))
    setClaudeSessions([])
    setClaudeConfig([])
    setSelectedClaudeConfig(null)
    setAgentCapabilities(EMPTY_AGENT_CAPABILITIES)
    setObservedSessionId(null)
    setAgentEvents([])
    setObservedUsage(null)
    void Promise.all([
      detectProject(host.fs, currentWorkspace.folderPath),
      host.claude.probeWorkbenchCli().catch(() => ({ ok: false })),
      host.workbenchMetadata.get(currentWorkspace.id, 'preview.config').catch(() => null),
      host.claude.probeWorkbenchCapabilities().catch(() => EMPTY_AGENT_CAPABILITIES),
    ]).then(([project, runtime, stored, capabilities]: [ProjectIntelligence, ClaudeRuntimeResult, unknown, AgentCapabilities]) => {
      if (cancelled) return
      const preview = stored && typeof stored === 'object' ? stored as StoredPreviewConfig : {}
      setIntelligence(project)
      setPreviewUrl(preview.url || project.defaultUrl)
      setLoadedPreviewUrl(preview.url || project.defaultUrl)
      setBrowserTabs(previous => previous.map(tab => tab.kind === 'preview' ? { ...tab, url: preview.url || project.defaultUrl, address: preview.url || project.defaultUrl } : tab))
      setPreviewCommand(preview.command || project.devCommand?.display || '')
      setPreviewCwd(preview.cwd || currentWorkspace.folderPath)
      if (preview.width && preview.width >= 240 && preview.width <= 2400) setPreviewWidth(preview.width)
      setClaudePath(runtime.ok && runtime.path ? runtime.path : null)
      setClaudeVersion(runtime.ok && runtime.version ? runtime.version : null)
      setAgentCapabilities(capabilities)
      metadataHydratedWorkspaceRef.current = currentWorkspace.id
      void host.workbenchMetadata.set(currentWorkspace.id, 'project.intelligence', project).catch(() => {})
    }).catch(error => {
      void host.debug.log(`[Workbench] project detection failed: ${String(error)}`).catch(() => {})
      if (!cancelled) setIntelligence(EMPTY_INTELLIGENCE)
    }).finally(() => { if (!cancelled) setIntelligenceLoading(false) })
    void refreshGit()
    void refreshClaudeSessions()
    void refreshClaudeConfiguration()
    return () => { cancelled = true }
  }, [currentWorkspace?.id, currentWorkspace?.folderPath, refreshGit, refreshClaudeSessions, refreshClaudeConfiguration])

  useEffect(() => {
    if (!currentWorkspace || metadataHydratedWorkspaceRef.current !== currentWorkspace.id) return
    const timer = window.setTimeout(() => {
      void host.workbenchMetadata.set(currentWorkspace.id, 'preview.config', {
        command: previewCommand,
        url: previewUrl,
        width: previewWidth,
        cwd: previewCwd || currentWorkspace.folderPath,
      }).catch(() => {})
    }, 350)
    return () => window.clearTimeout(timer)
  }, [currentWorkspace?.folderPath, currentWorkspace?.id, previewCommand, previewCwd, previewUrl, previewWidth])

  useEffect(() => {
    const onOutput = host.pty.onOutput((id: string, data: string) => {
      if (id !== previewProcessRef.current) return
      const cleaned = stripAnsi(data)
      setPreviewOutput(previous => `${previous}${cleaned}`.slice(-50_000))
      const urls = cleaned.match(/https?:\/\/[^\s\])}"']+/g) || []
      const localUrl = urls.find(isLoopbackUrl)
      if (localUrl) {
        const normalized = localUrl.replace(/[.,;]$/, '')
        detectedPreviewUrlRef.current = normalized
        setPreviewUrl(normalized)
        setPreviewStatus(`Detected ${normalized}; waiting for a response`)
      }
    })
    const onExit = host.pty.onExit((id: string, exitCode: number) => {
      if (id !== previewProcessRef.current) return
      previewProcessRef.current = null
      setPreviewExternal(false)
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
    let cancelled = false
    const handler = (event: MessageEvent) => {
      if (!event.data || event.data.source !== 'claude-workbench-picker' || !event.data.packet) return
      let expectedOrigin = ''
      try {
        expectedOrigin = new URL(inspectableBrowserUrl || '').origin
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
      const sequence = ++visualPreparationSequenceRef.current
      void materializeVisualEvidence(cleaned).then(prepared => {
        if (cancelled || sequence !== visualPreparationSequenceRef.current) return
        setVisualThumbnailUrls(prepared.thumbnails)
        setVisualPacket(prepared.packet)
        setIncludeVisualContext(true)
        if (prepared.packet.prompt) pendingVisualPromptRef.current = prepared.packet.prompt
        setPreviewError(null)
      })
    }
    window.addEventListener('message', handler)
    return () => { cancelled = true; window.removeEventListener('message', handler) }
  }, [currentWorkspace, inspectableBrowserUrl])

  useEffect(() => {
    if (!currentWorkspace || getHostKind() !== 'tauri') return
    let cancelled = false
    const unlisten = host.preview.onVisualPacket(({ sessionId, packet: rawPacket }: { sessionId: string; packet: unknown }) => {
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
      const backgroundCapture = !!pendingVisualCaptureRef.current
      const sequence = ++visualPreparationSequenceRef.current
      const renderedPage = inspectWebviewLabel ? captureRenderedPreview(inspectWebviewLabel) : Promise.resolve(null)
      void renderedPage.then(source => materializeVisualEvidence(cleaned, source)).then(prepared => {
        if (cancelled || sequence !== visualPreparationSequenceRef.current) return
        setVisualThumbnailUrls(prepared.thumbnails)
        setVisualPacket(prepared.packet)
        setIncludeVisualContext(true)
        if (!backgroundCapture && prepared.packet.prompt) pendingVisualPromptRef.current = prepared.packet.prompt
        pendingVisualCaptureRef.current?.(prepared.packet)
        pendingVisualCaptureRef.current = null
        setDesignModeStatus(`${prepared.packet.elements.length} element${prepared.packet.elements.length === 1 ? '' : 's'} selected`)
        setPreviewError(null)
      })
    })
    return () => { cancelled = true; unlisten() }
  }, [currentWorkspace?.id, currentWorkspace?.folderPath, inspectWebviewLabel])

  const captureCurrentVisualEvidence = useCallback(async (): Promise<VisualContextPacketV1 | null> => {
    if (!inspectWebviewLabel || !visualBridgeSessionRef.current || !designMode) return null
    return new Promise(resolve => {
      const timer = window.setTimeout(() => {
        pendingVisualCaptureRef.current = null
        resolve(null)
      }, 6000)
      pendingVisualCaptureRef.current = packet => {
        window.clearTimeout(timer)
        resolve(packet)
      }
      void host.preview.evalPicker(inspectWebviewLabel, buildVisualPickerCaptureScript()).catch(() => {
        window.clearTimeout(timer)
        pendingVisualCaptureRef.current = null
        resolve(null)
      })
    })
  }, [designMode, inspectWebviewLabel])

  const captureResponsiveEvidence = useCallback(async () => {
    if (responsiveCaptureBusy || !visualPacket || !designMode) return
    const originalWidth = previewWidth
    const collected: Record<number, VisualContextPacketV1> = {}
    setResponsiveCaptureBusy(true)
    try {
      for (const width of PREVIEW_VIEWPORTS) {
        setPreviewWidth(width)
        setDesignModeStatus(`Capturing ${width}px responsive evidence…`)
        await new Promise(resolve => window.setTimeout(resolve, 650))
        const packet = await captureCurrentVisualEvidence()
        if (packet) collected[width] = packet
      }
      setResponsiveEvidence(collected)
      setDesignModeStatus(`${Object.keys(collected).length} responsive viewports captured`)
    } finally {
      setPreviewWidth(originalWidth)
      setResponsiveCaptureBusy(false)
    }
  }, [captureCurrentVisualEvidence, designMode, previewWidth, responsiveCaptureBusy, visualPacket])

  useEffect(() => {
    if (!designMode || !inspectSurfaceReady || !inspectWebviewLabel || !inspectableBrowserUrl || !currentWorkspace || getHostKind() !== 'tauri') {
      return
    }
    let cancelled = false
    let bridge: PreviewBridgeInfo | null = null
    let pickerHeartbeat = 0
    const label = inspectWebviewLabel
    const activate = async () => {
      let origin: string
      try {
        origin = new URL(inspectableBrowserUrl).origin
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
        pickerHeartbeat = window.setInterval(() => {
          void host.preview.evalPicker(label, `if (!window.__claudeWorkbenchPicker) { ${script} }`).catch(() => {})
        }, 1600)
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
      if (pickerHeartbeat) window.clearInterval(pickerHeartbeat)
      void host.preview.evalPicker(label, buildVisualPickerStopScript()).catch(() => {})
      if (bridge) void host.preview.stopBridge(bridge.sessionId).catch(() => {})
      if (visualBridgeSessionRef.current === bridge?.sessionId) visualBridgeSessionRef.current = null
    }
  }, [currentWorkspace?.folderPath, currentWorkspace?.id, designMode, inspectSurfaceReady, inspectWebviewLabel, inspectableBrowserUrl])

  const openRepository = async () => {
    const selected = await host.dialog.selectFolder()
    const folderPath = selected?.[0]
    if (!folderPath) return
    const existing = workspaceStore.getState().workspaces.find(workspace => workspace.folderPath === folderPath)
    if (existing) workspaceStore.setActiveWorkspace(existing.id)
    else workspaceStore.addWorkspace(basename(folderPath), folderPath)
    setAgentsOpen(true)
    await workspaceStore.save()
  }

  const switchWorkspace = (workspaceId: string) => {
    workspaceStore.setActiveWorkspace(workspaceId)
    setAgentsOpen(true)
    void workspaceStore.save()
  }

  const createChatForWorkspace = (workspaceId: string) => {
    workspaceStore.setActiveWorkspace(workspaceId)
    createClaudeChat(false)
  }

  const openFile = useCallback(async (path: string, line?: number, column = 1) => {
    if (line) pendingEditorLineRef.current = line
    const existing = documents.find(document => document.path === path)
    if (existing) {
      setActivePath(path)
      setCenterMode('editor')
      if (line) window.setTimeout(() => {
        editorRef.current?.revealLineInCenter(line)
        editorRef.current?.setPosition({ lineNumber: line, column })
        editorRef.current?.focus()
        pendingEditorLineRef.current = null
      }, 0)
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

  const openClaudeConfiguration = useCallback((entry: ClaudeConfigEntry) => {
    if (entry.editable) {
      void openFile(entry.path)
      return
    }
    setSelectedClaudeConfig(entry)
  }, [openFile])

  const problems = useMemo(
    () => [...Object.values(problemsByPath).flat(), ...workspaceProblems].sort((a, b) => b.severity - a.severity || a.path.localeCompare(b.path) || a.startLineNumber - b.startLineNumber),
    [problemsByPath, workspaceProblems],
  )

  const runWorkspaceDiagnostics = useCallback(async () => {
    if (!currentWorkspace || diagnosticsBusy) return
    setDiagnosticsBusy(true)
    setBottomOpen(true)
    setBottomMode('problems')
    setDiagnosticsStatus('Running project-local TypeScript and ESLint checks…')
    try {
      const result = await host.diagnostics.runWorkspace(currentWorkspace.folderPath) as WorkspaceDiagnosticsResult
      setWorkspaceProblems(result.diagnostics || [])
      const ran = result.toolsRun?.length ? result.toolsRun.join(' + ') : 'No project-local checker'
      const unavailable = result.unavailable?.length ? ` · unavailable: ${result.unavailable.join(', ')}` : ''
      setDiagnosticsStatus(`${ran}: ${result.diagnostics?.length || 0} workspace issue${result.diagnostics?.length === 1 ? '' : 's'}${unavailable}`)
    } catch (error) {
      setDiagnosticsStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setDiagnosticsBusy(false)
    }
  }, [currentWorkspace, diagnosticsBusy])

  const openProblem = useCallback((problem: WorkbenchProblem) => {
    pendingEditorLineRef.current = problem.startLineNumber
    setCenterMode('editor')
    void openFile(problem.path).then(() => {
      window.setTimeout(() => {
        const line = pendingEditorLineRef.current
        if (!line || !editorRef.current) return
        editorRef.current.revealLineInCenter(line)
        editorRef.current.setPosition({ lineNumber: line, column: problem.startColumn })
        editorRef.current.focus()
        pendingEditorLineRef.current = null
      }, 0)
    })
  }, [openFile])

  const closeDocument = (path: string) => {
    const document = documents.find(item => item.path === path)
    if (document?.dirty && !window.confirm(`Close ${document.name} without saving?`)) return
    const index = documents.findIndex(item => item.path === path)
    const remaining = documents.filter(item => item.path !== path)
    setDocuments(remaining)
    if (editorSplitPath === path) setEditorSplitPath(null)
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
    const timers = autosaveTimersRef.current
    if (!autosave) {
      timers.forEach(timer => window.clearTimeout(timer))
      timers.clear()
      return
    }
    const dirtyPaths = new Set(documents.filter(document => document.kind === 'text' && document.dirty).map(document => document.path))
    timers.forEach((timer, path) => {
      if (!dirtyPaths.has(path)) {
        window.clearTimeout(timer)
        timers.delete(path)
      }
    })
    for (const path of dirtyPaths) {
      const existing = timers.get(path)
      if (existing) window.clearTimeout(existing)
      timers.set(path, window.setTimeout(() => {
        timers.delete(path)
        void saveDocument(path)
      }, 850))
    }
  }, [autosave, documents, saveDocument])

  useEffect(() => () => {
    autosaveTimersRef.current.forEach(timer => window.clearTimeout(timer))
    autosaveTimersRef.current.clear()
  }, [])

  const previewConfiguration = useMemo<PreviewConfiguration | null>(() => {
    if (!currentWorkspace || !previewCommand.trim()) return null
    try {
      const [command, ...args] = splitPreviewCommandLine(previewCommand)
      if (!command) return null
      return { command, args, display: previewCommand.trim(), cwd: previewCwd || currentWorkspace.folderPath, url: previewUrl }
    } catch {
      return null
    }
  }, [currentWorkspace, previewCommand, previewCwd, previewUrl])

  const stopPreview = useCallback(async () => {
    previewDiscoveryRef.current += 1
    const processId = previewProcessRef.current
    if (!processId) {
      if (previewExternal) {
        setPreviewExternal(false)
        setPreviewState('stopped')
        setPreviewStatus('Detached from external server')
      } else if (previewState === 'starting') {
        setPreviewState('stopped')
        setPreviewStatus('Preview discovery cancelled')
      }
      return
    }
    previewProcessRef.current = null
    await host.pty.kill(processId).catch(() => {})
    setPreviewExternal(false)
    setPreviewState('stopped')
    setPreviewStatus('Server stopped')
  }, [previewExternal, previewState])

  const startPreview = async () => {
    if (!currentWorkspace) return
    setActiveBrowserTabId(projectPreviewTabId)
    await stopPreview()
    try {
      await host.preview.healthCheck(previewUrl)
      detectedPreviewUrlRef.current = previewUrl
      setLoadedPreviewUrl(previewUrl)
      setPreviewError(null)
      setPreviewExternal(true)
      setPreviewState('running')
      setPreviewStatus('Connected to external server; Workbench will not stop it')
      setCenterMode('preview')
      return
    } catch {
      // Nothing is listening yet; launch the configured workspace command below.
    }
    if (!previewConfiguration) {
      setPreviewError('No server is responding at this localhost URL. Set a valid preview command to let Workbench start one; commands run as an executable plus arguments without shell expansion.')
      setPreviewSettingsOpen(true)
      return
    }
    const id = `workbench-preview-${currentWorkspace.id}`
    previewProcessRef.current = id
    detectedPreviewUrlRef.current = previewConfiguration.url
    setPreviewError(null)
    setPreviewOutput('')
    setPreviewState('starting')
    setPreviewExternal(false)
    setPreviewStatus('Waiting for server')
    setCenterMode('preview')
    try {
      const validatedCwd = await host.preview.validateCwd(currentWorkspace.folderPath, previewConfiguration.cwd)
      const launch = normalizePreviewLaunchCommand(
        previewConfiguration.command,
        previewConfiguration.args,
        navigator.userAgent.includes('Windows'),
      )
      const launchCwd = normalizePreviewLaunchCwd(validatedCwd, launch, navigator.userAgent.includes('Windows'))
      await host.pty.create({
        id,
        cwd: launchCwd,
        type: 'terminal',
        command: launch.command,
        args: launch.args,
        cols: 120,
        rows: 30,
        customEnv: { CLAUDE_WORKBENCH_PREVIEW: '1' },
      })
      let readyUrl: string | null = null
      let lastHealthError = ''
      const deadline = Date.now() + 30_000
      while (Date.now() < deadline && previewProcessRef.current === id) {
        const candidate = detectedPreviewUrlRef.current
        try {
          await host.preview.healthCheck(candidate)
          readyUrl = candidate
          break
        } catch (error) {
          lastHealthError = formatErrorMessage(error, 'Preview did not respond.')
          await new Promise(resolve => window.setTimeout(resolve, 350))
        }
      }
      if (previewProcessRef.current !== id) return
      if (!readyUrl) {
        await host.pty.kill(id).catch(() => {})
        previewProcessRef.current = null
        setPreviewState('failed')
        setPreviewStatus('Server did not become ready')
        setPreviewError(`No localhost response within 30 seconds.${lastHealthError ? ` Last check: ${lastHealthError}` : ''}`)
        return
      }
      setPreviewUrl(readyUrl)
      setLoadedPreviewUrl(readyUrl)
      setPreviewState('running')
      setPreviewStatus('Server ready')
    } catch (error) {
      previewProcessRef.current = null
      setPreviewState('failed')
      setPreviewStatus('Failed to start')
      setPreviewError(formatErrorMessage(error, 'The preview command could not start.'))
    }
  }

  const startClaude = (isolated: boolean) => {
    const terminal = agentTerminal || createClaudeChat(isolated)
    if (!terminal) return
    activateAgentChat(terminal)
    setClaudeStarted(true)
  }

  const restartClaudeForOptions = async (message: string) => {
    if (!agentTerminal) {
      setComposerStatus(`${message} It will be used for the next Claude chat.`)
      return
    }
    if (checkpoint?.status === 'open' || claudeTurnActive) {
      setComposerStatus('Interrupt or finish the active Claude turn before changing model, effort, or access mode.')
      return
    }
    setComposerStatus(message)
    await workspaceStore.save()
  }

  const changeClaudeModel = (model: string) => {
    if (checkpoint?.status === 'open' || claudeTurnActive) {
      setComposerStatus('Finish, stop, or review the active Claude turn before changing model.')
      return
    }
    setSelectedModel(model)
    localStorage.setItem('wb.claude.model', model)
    if (agentTerminal) workspaceStore.updateTerminalModel(agentTerminal.id, model)
    if (agentTerminal && agentSessionReady) void host.claude.setModel(agentTerminal.id, model === 'default' ? '' : model)
    void restartClaudeForOptions(`Model set to ${model}.`)
  }

  const changeClaudeEffort = (effort: string) => {
    if (checkpoint?.status === 'open' || claudeTurnActive) {
      setComposerStatus('Finish, stop, or review the active Claude turn before changing effort.')
      return
    }
    setSelectedEffort(effort)
    localStorage.setItem('wb.claude.effort', effort)
    if (agentTerminal) workspaceStore.updateTerminalAgentParams(agentTerminal.id, { claudeCliEffort: effort })
    if (agentTerminal && agentSessionReady && effort !== 'auto') void host.claude.setEffort(agentTerminal.id, effort)
    void restartClaudeForOptions(`Effort set to ${effort}.`)
  }

  const changeClaudePermissionMode = (permissionMode: string) => {
    if (checkpoint?.status === 'open' || claudeTurnActive) {
      setComposerStatus('Finish, stop, or review the active Claude turn before changing access mode.')
      return
    }
    setSelectedPermissionMode(permissionMode)
    localStorage.setItem('wb.claude.permissionMode', permissionMode)
    if (agentTerminal) workspaceStore.updateTerminalPermissionMode(agentTerminal.id, permissionMode)
    if (agentTerminal && agentSessionReady) void host.claude.setPermissionMode(agentTerminal.id, permissionMode)
    void restartClaudeForOptions(`Access mode set to ${permissionMode}.`)
  }

  const detachPreview = async () => {
    if (!currentWorkspace) return
    try {
      localStorage.setItem(`workbench.detachedPreview.${currentWorkspace.id}`, JSON.stringify({
        workspaceId: currentWorkspace.id,
        workspaceRoot: currentWorkspace.folderPath,
        workspaceName: currentWorkspace.alias || currentWorkspace.name,
        url: loadedPreviewUrl,
        width: previewWidth,
      }))
      await host.app.openDetachedPreview(currentWorkspace.id)
      setPreviewDetached(true)
      setPreviewStatus('Preview and Inspect mode opened in a separate Workbench window')
    } catch (error) {
      setPreviewError(`Could not detach preview: ${formatErrorMessage(error, 'The preview window could not be created.')}`)
    }
  }

  const reattachPreview = () => {
    if (currentWorkspace) void host.app.closeDetachedPreview(currentWorkspace.id).catch(() => {})
    setPreviewDetached(false)
    setPreviewReloadToken(value => value + 1)
    setPreviewStatus(`Preview attached at ${previewUrl}`)
  }

  const reviewWorktree = async () => {
    const status = await refreshWorktree()
    if (!status) {
      setComposerStatus('The isolated worktree is still being created. Try again when Claude has opened.')
      return
    }
    setWorktreeReviewOpen(true)
  }

  const commitAndMergeWorktree = async () => {
    if (!agentTerminal?.worktreePath || worktreeBusy) return
    const confirmed = await host.dialog.confirm(
      `Commit every current worktree change and merge ${agentTerminal.worktreeBranch || 'the isolated branch'} into the original branch? The main workspace must be clean.`,
      'Commit and merge isolated work',
    )
    if (!confirmed) return
    setWorktreeBusy(true)
    try {
      const commit = await host.worktree.commit(agentTerminal.id, 'Apply Claude Workbench changes') as { success?: boolean; error?: string }
      if (!commit.success) throw new Error(commit.error || 'Unable to commit the isolated changes.')
      const merged = await host.worktree.merge(agentTerminal.id, 'merge') as { success?: boolean; error?: string }
      if (!merged.success) throw new Error(merged.error || 'Unable to merge the isolated branch.')
      await refreshWorktree()
      await refreshGit()
      setComposerStatus('The isolated changes were committed and merged. The worktree is retained until you permanently clean it up.')
    } catch (error) {
      setComposerStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setWorktreeBusy(false)
    }
  }

  const permanentlyDeleteWorktree = async () => {
    if (!agentTerminal?.worktreePath || worktreeBusy) return
    const confirmed = await host.dialog.confirm(
      `Permanently delete ${agentTerminal.worktreeBranch || 'this branch'} and its worktree? Unmerged changes will be lost. Review the diff first.`,
      'Permanently delete worktree',
    )
    if (!confirmed) return
    setWorktreeBusy(true)
    try {
      await host.pty.kill(agentTerminal.id).catch(() => {})
      if (agentTerminal.claudeCliSessionId) await host.claude.cleanupWorkbenchContext(agentTerminal.claudeCliSessionId).catch(() => {})
      const removed = await host.worktree.remove(agentTerminal.id, true) as { success?: boolean; error?: string }
      if (!removed.success) throw new Error(removed.error || 'Unable to delete the worktree.')
      workspaceStore.removeTerminal(agentTerminal.id)
      await workspaceStore.save()
      setClaudeStarted(false)
      setWorktreeStatus(null)
      setWorktreeReviewOpen(false)
      setComposerStatus('The isolated worktree and branch were permanently deleted.')
    } catch (error) {
      setComposerStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setWorktreeBusy(false)
    }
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

  const addComposerImageData = useCallback(async (name: string, dataUrl: string, existingPath?: string) => {
    if (composerImages.length >= MAX_COMPOSER_IMAGES) {
      setComposerStatus(`You can attach up to ${MAX_COMPOSER_IMAGES} images per prompt.`)
      return
    }
    try {
      const resized = await maybeResizeImageDataUrl(dataUrl)
      const path = existingPath || await host.image.saveTempDataUrl(resized, name)
      if (!path) throw new Error('The image could not be saved for Claude.')
      setComposerImages(previous => previous.length >= MAX_COMPOSER_IMAGES || previous.some(image => image.path === path)
        ? previous
        : [...previous, { id: `${Date.now()}-${Math.random().toString(16).slice(2)}`, name, path, dataUrl: resized }])
      setComposerStatus(null)
    } catch (error) {
      setComposerStatus(error instanceof Error ? error.message : String(error))
    }
  }, [composerImages.length])

  const addComposerFilePath = useCallback((path: string, kind: ComposerFile['kind'] = 'file', size?: number) => {
    setComposerFiles(previous => previous.length >= MAX_COMPOSER_FILES || previous.some(file => file.path === path)
      ? previous
      : [...previous, { id: `${Date.now()}-${Math.random().toString(16).slice(2)}`, name: basename(path), path, kind, size }])
  }, [])

  const selectComposerAttachments = useCallback(async () => {
    try {
      setComposerStatus('Opening Windows file picker…')
      const paths = await host.dialog.selectFiles()
      let imagesAdded = 0
      let filesAdded = 0
      for (const path of paths) {
        if (/\.(?:png|jpe?g|gif|webp)$/i.test(path) && composerImages.length + imagesAdded < MAX_COMPOSER_IMAGES) {
          await addComposerImageData(basename(path), await host.image.readAsDataUrl(path), path)
          imagesAdded += 1
        } else if (composerFiles.length + filesAdded < MAX_COMPOSER_FILES) {
          addComposerFilePath(path)
          filesAdded += 1
        }
      }
      setComposerStatus(paths.length ? `Attached ${imagesAdded + filesAdded} file${imagesAdded + filesAdded === 1 ? '' : 's'}.` : null)
    } catch (error) {
      setComposerStatus(`Could not open or attach the selected file: ${formatErrorMessage(error, 'file picker unavailable')}`)
    }
  }, [addComposerFilePath, addComposerImageData, composerFiles.length, composerImages.length])

  const handleComposerPaste = useCallback(async (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.files || []).filter(file => file.type.startsWith('image/'))
    const itemFiles = files.length ? [] : Array.from(event.clipboardData.items || [])
      .filter(item => item.type.startsWith('image/'))
      .map(item => item.getAsFile())
      .filter((file): file is File => !!file)
    const images = [...files, ...itemFiles]
    if (images.length) {
      event.preventDefault()
      event.stopPropagation()
      for (const file of images.slice(0, Math.max(0, MAX_COMPOSER_IMAGES - composerImages.length))) {
        await addComposerImageData(filenameForPastedImage(file), await readFileAsDataUrl(file))
      }
      return
    }
    const pastedText = event.clipboardData.getData('text/plain')
    if (pastedText.length >= LARGE_PASTE_THRESHOLD) {
      event.preventDefault()
      event.stopPropagation()
      try {
        const path = await host.fs.saveTempText(pastedText, `pasted-text-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`)
        addComposerFilePath(path, 'text', pastedText.length)
        setComposerStatus(`Large paste attached as ${basename(path)} (${pastedText.length.toLocaleString()} characters).`)
      } catch (error) {
        setComposerStatus(`Could not attach the large paste: ${formatErrorMessage(error, 'temporary file unavailable')}`)
      }
      return
    }
    if (!pastedText) {
      event.preventDefault()
      event.stopPropagation()
      setComposerStatus('Pasting screenshot…')
      try {
        const path = await host.clipboard.saveImage()
        if (path) {
          await addComposerImageData(basename(path), await host.image.readAsDataUrl(path), path)
        } else {
          setComposerStatus('The clipboard does not contain a readable screenshot or image.')
        }
      } catch (error) {
        setComposerStatus(`Could not paste the screenshot: ${formatErrorMessage(error, 'clipboard image unavailable')}`)
      }
    }
  }, [addComposerFilePath, addComposerImageData, composerImages.length])

  const openAttachmentPreview = useCallback(async (source: string | undefined, label: string, path?: string) => {
    try {
      const src = source || (path ? await host.image.readAsDataUrl(path) : '')
      if (!src) throw new Error('No screenshot was retained for this attachment.')
      setImagePreview({ src, label })
    } catch (error) {
      setComposerStatus(`Could not open ${label}: ${formatErrorMessage(error, 'image unavailable')}`)
    }
  }, [])

  const addContextPath = (path: string) => {
    setStagedContextPaths(previous => previous.includes(path) ? previous : [...previous, path])
    setComposer(previous => previous.replace(/@[^\s@]*$/, '').trimEnd())
    setContextPickerOpen(false)
    setContextQuery('')
    setContextResults([])
  }

  const updateComposer = (value: string) => {
    setComposer(value)
    const mention = value.match(/(?:^|\s)@([^\s@]*)$/)
    if (mention) {
      setContextQuery(mention[1])
      setContextPickerOpen(true)
    } else if (contextPickerOpen) {
      setContextPickerOpen(false)
      setContextQuery('')
    }
  }

  const submitClaudePrompt = async (sessionId: string, prompt: string, images: ComposerImage[] = []) => {
    const result = await host.claude.sendMessage(
      sessionId,
      prompt,
      images.length ? images.map(image => image.dataUrl) : undefined,
    ) as { error?: string } | null
    if (!result) throw new Error('Claude did not acknowledge the message.')
    if (result?.error) throw new Error(result.error)
  }

  const sendToClaude = async (promptOverride?: string, options?: { immediate?: boolean, images?: ComposerImage[], files?: ComposerFile[], fromQueue?: boolean }): Promise<boolean> => {
    const preparationStartedAt = performance.now()
    const message = (promptOverride ?? composer).trim()
    const promptImages = options?.images ?? composerImages
    const promptFiles = options?.files ?? composerFiles
    const sendTraceId = `${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`
    const logSendPhase = (phase: string, details: Record<string, unknown> = {}) => {
      void host.debug.log('[WorkbenchClaude]', {
        traceId: sendTraceId,
        phase,
        elapsedMs: Math.max(0, Math.round(performance.now() - preparationStartedAt)),
        messageChars: message.length,
        imageCount: promptImages.length,
        fileCount: promptFiles.length,
        visualElementCount: visualPacket && includeVisualContext ? visualPacket.elements.length : 0,
        ...details,
      }).catch(() => {})
    }
    logSendPhase('composer.submit')
    if ((!message && promptImages.length === 0 && promptFiles.length === 0) || !currentWorkspace) return false
    if (!claudeStarted || !agentTerminal) {
      logSendPhase('composer.blocked', { reason: 'session-not-started' })
      setComposerStatus('Start Claude Chat before sending this message.')
      return false
    }
    if (!agentSessionReady || !claudePtyReady) {
      logSendPhase('composer.blocked', { reason: 'session-not-ready' })
      setComposerStatus('Claude is connecting. Your message and attachments are still here; retry once the header says Ready.')
      return false
    }
    const rememberSentAttachments = () => {
      if ((visualPacket && includeVisualContext) || promptImages.length || promptFiles.length) {
        const visualMessage: SentVisualMessage = {
          id: `${visualPacket?.packetId || 'images'}:${Date.now()}`,
          prompt: message,
          packet: visualPacket && includeVisualContext ? visualPacket : undefined,
          thumbnails: Object.fromEntries((visualPacket && includeVisualContext ? visualPacket.elements : []).flatMap(element => visualThumbnailUrls[element.id] ? [[element.id, visualThumbnailUrls[element.id]] as const] : [])),
          images: promptImages.map(image => ({ name: image.name, dataUrl: image.dataUrl })),
          files: promptFiles.map(file => ({ name: file.name, path: file.path, kind: file.kind })),
        }
        setSentVisualMessages(previous => [...previous.slice(-19), visualMessage])
      }
      if (visualPacket && includeVisualContext) {
        if (inspectWebviewLabel && designMode) void host.preview.evalPicker(inspectWebviewLabel, buildVisualPickerClearScript()).catch(() => {})
        setVisualPacket(null)
        setResponsiveEvidence({})
        pendingVisualPromptRef.current = null
      }
    }
    if (checkpoint?.status === 'open' && !options?.immediate) {
      if (!options?.fromQueue) {
        setQueuedPrompts(previous => [...previous, { id: `${Date.now()}-${Math.random().toString(16).slice(2)}`, prompt: message, images: promptImages, files: promptFiles, createdAt: Date.now() }])
        setComposer('')
        setComposerImages([])
        setComposerFiles([])
        setComposerStatus(checkpoint.completedAt ? 'Message queued until you accept or undo the reviewed turn.' : 'Message queued. It will run after this turn is reviewed.')
        return true
      }
      return false
    }
    if (checkpoint?.status === 'open' && options?.immediate) {
      try {
        const contextPacketPaths: string[] = []
        if (visualPacket && includeVisualContext) {
          const staged = await host.claude.stageWorkbenchContext(agentTerminal.id, JSON.stringify({
            ...reviewedContextPayload,
            createdAt: Date.now(),
          })) as { path?: string }
          if (staged.path) contextPacketPaths.push(staged.path)
        }
        const steeringPrompt = prepareNativePrompt({
          text: message,
          contextPacketPaths,
          filePaths: promptFiles.map(file => file.path),
          imagePaths: [
            ...promptImages.map(image => image.path),
            ...(visualPacket && includeVisualContext ? [
              visualPacket.page.screenshotPath,
              ...visualPacket.elements.map(element => element.elementScreenshotPath),
            ] : []),
          ].filter((path): path is string => !!path),
        })
        pendingClaudePromptAtRef.current = Date.now()
        setLastClaudePreparationMs(Math.max(0, Math.round(performance.now() - preparationStartedAt)))
        setClaudeChatActivity('sending')
        logSendPhase('transport.dispatch', { mode: 'steer' })
        void submitClaudePrompt(agentTerminal.id, steeringPrompt, promptImages)
          .then(() => {
            logSendPhase('transport.acknowledged', { mode: 'steer' })
            setClaudeChatActivity('waiting')
          })
          .catch(error => {
            logSendPhase('transport.failed', { mode: 'steer', error: formatErrorMessage(error, 'agent unavailable') })
            pendingClaudePromptAtRef.current = null
            setClaudeChatActivity('attention')
            setComposerStatus(`Could not send to Claude: ${formatErrorMessage(error, 'agent unavailable')}`)
          })
        rememberSentAttachments()
        setComposer('')
        setComposerImages([])
        setComposerFiles([])
        setComposerStatus(null)
        return true
      } catch (error) {
        logSendPhase('preparation.failed', { mode: 'steer', error: formatErrorMessage(error, 'Claude terminal unavailable') })
        pendingClaudePromptAtRef.current = null
        setClaudeChatActivity('attention')
        setComposerStatus(`Could not steer the active turn: ${formatErrorMessage(error, 'Claude terminal unavailable')}`)
        return false
      }
    }
    const terminal = agentTerminal
    setCheckpointBusy(true)
    logSendPhase('checkpoint.start')
    setComposerStatus('Creating a safe pre-turn checkpoint outside the repository…')
    const created = await host.checkpoint.create(currentWorkspace.id, currentWorkspace.folderPath) as CheckpointHostResult
    logSendPhase('checkpoint.complete', { ok: created.ok })
    setCheckpointBusy(false)
    const checkpointUnavailableForFolder = !created.ok && /git repository/i.test(created.error || '')
    if ((!created.ok || !created.manifest) && !checkpointUnavailableForFolder) {
      const skipped = created.skipped?.length ? ` Files requiring approval: ${created.skipped.join(', ')}` : ''
      setComposerStatus(`${created.error || 'Unable to create a safe checkpoint.'}${skipped}`)
      return false
    }
    const createdManifest = created.ok ? created.manifest : undefined
    setCheckpoint(createdManifest || null)
    setCheckpointConflicts([])
    setBeforeVisualPacket(visualPacket && includeVisualContext ? visualPacket : null)
    setAfterVisualPacket(null)
    setComposerStatus(createdManifest
      ? 'Checkpoint ready. Preparing visible context…'
      : 'This folder is not a Git repository, so undo checkpoints are unavailable. Preparing visible context…')
    const contextLines: string[] = []
    if (activeDocument) contextLines.push(`Active file: ${activeDocument.path}`)
    if (editorSelection && editorSelection.path === activeDocument?.path && editorSelection.text) {
      contextLines.push(`Selected range: ${editorSelection.path}:${editorSelection.startLine}-${editorSelection.endLine}`)
    }
    if (stagedContextPaths.length) contextLines.push(`Explicit context: ${stagedContextPaths.join(', ')}`)
    if (gitFiles.length) contextLines.push(`Current workspace changes: ${gitFiles.map(file => `${file.status} ${file.file}`).join(', ')}`)
    const contextPacketPaths: string[] = []
    if (visualPacket && includeVisualContext) contextLines.push(`${visualPacket.elements.length} rendered element${visualPacket.elements.length === 1 ? '' : 's'} attached in a redacted Workbench context packet.`)
    if (agentSessionReady) {
      try {
        const staged = await host.claude.stageWorkbenchContext(terminal.id, JSON.stringify({
          ...reviewedContextPayload,
          createdAt: Date.now(),
        })) as { path?: string }
        if (staged.path) contextPacketPaths.push(staged.path)
      } catch (error) {
        if (createdManifest) {
          const finalized = await host.checkpoint.finalize(createdManifest.checkpointId) as CheckpointHostResult
          if (finalized.ok) await host.checkpoint.accept(createdManifest.checkpointId)
        }
        setCheckpoint(null)
        setComposerStatus(`Unable to stage the reviewed context packet: ${error instanceof Error ? error.message : String(error)}`)
        return false
      }
    }
    const prompt = prepareNativePrompt({
      text: [contextLines.join('\n'), message].filter(Boolean).join('\n\n'),
      contextPacketPaths,
      filePaths: promptFiles.map(file => file.path),
      imagePaths: [
        ...promptImages.map(image => image.path),
        ...(visualPacket && includeVisualContext ? [
            visualPacket.page.screenshotPath,
            ...visualPacket.elements.map(element => element.elementScreenshotPath),
            ...Object.values(responsiveEvidence).map(packet => packet.page.screenshotPath),
          ] : []),
      ].filter((path): path is string => !!path),
    })
    pendingClaudePromptAtRef.current = Date.now()
    setLastClaudePreparationMs(Math.max(0, Math.round(performance.now() - preparationStartedAt)))
    setClaudeChatActivity('sending')
    logSendPhase('transport.dispatch', { mode: 'new-turn', promptChars: prompt.length })
    void submitClaudePrompt(terminal.id, prompt, promptImages)
      .then(() => {
        logSendPhase('transport.acknowledged', { mode: 'new-turn' })
        setClaudeChatActivity('waiting')
      })
      .catch(async error => {
        logSendPhase('transport.failed', { mode: 'new-turn', error: formatErrorMessage(error, 'agent unavailable') })
        if (createdManifest) {
          const finalized = await host.checkpoint.finalize(createdManifest.checkpointId) as CheckpointHostResult
          if (finalized.ok) await host.checkpoint.accept(createdManifest.checkpointId)
        }
        setCheckpoint(null)
        pendingClaudePromptAtRef.current = null
        setClaudeChatActivity('attention')
        setComposerStatus(`Could not send to Claude: ${formatErrorMessage(error, 'agent unavailable')}`)
      })
    rememberSentAttachments()
    if (!options?.fromQueue) {
      setComposer('')
      setComposerImages([])
      setComposerFiles([])
    }
    if (!agentTerminal.alias || /^New chat \d+$/.test(agentTerminal.alias)) {
      workspaceStore.renameTerminal(agentTerminal.id, message.slice(0, 42) || 'Attachment request')
    }
    setComposerStatus(null)
    return true
  }

  const queueSendRef = useRef<string | null>(null)
  useEffect(() => {
    const next = queuedPrompts[0]
    if (!next || queueSendRef.current || checkpointBusy || checkpoint?.status === 'open' || !claudePtyReady) return
    queueSendRef.current = next.id
    void sendToClaude(next.prompt, { images: next.images, files: next.files, fromQueue: true }).then(sent => {
      if (sent) setQueuedPrompts(previous => previous.filter(item => item.id !== next.id))
      queueSendRef.current = null
    })
  }, [checkpoint?.status, checkpointBusy, claudePtyReady, queuedPrompts])

  const interruptClaude = async () => {
    if (!agentTerminal || !agentSessionReady) return
    try {
      await host.claude.abortSession(agentTerminal.id)
      pendingClaudePromptAtRef.current = null
      setPendingPermission(null)
      setPendingQuestion(null)
      setClaudeChatActivity('ready')
      setComposerStatus(null)
      if (checkpoint?.status === 'open') {
        const finalized = await host.checkpoint.finalize(checkpoint.checkpointId) as CheckpointHostResult
        if (finalized.ok) await host.checkpoint.accept(checkpoint.checkpointId)
        setCheckpoint(null)
      }
    } catch (error) {
      setComposerStatus(`Could not stop Claude: ${formatErrorMessage(error, 'agent unavailable')}`)
    }
  }

  const resolveClaudePermission = async (behavior: 'allow' | 'deny', message?: string, remember = false) => {
    if (!agentTerminal || !pendingPermission) return
    const permission = pendingPermission
    setPendingPermission(null)
    setPermissionFeedback('')
    setClaudeChatActivity('working')
    try {
      await host.claude.resolvePermission(agentTerminal.id, permission.toolUseId, behavior === 'allow'
        ? {
            behavior: 'allow',
            updatedInput: permission.input,
            ...(remember ? (permission.suggestions?.length
              ? { updatedPermissions: permission.suggestions }
              : { dontAskAgain: true }) : {}),
          }
        : {
            behavior: 'deny',
            message: message?.trim() || 'The user declined this action. Stop and wait for further direction.',
          })
    } catch (error) {
      setPendingPermission(permission)
      setClaudeChatActivity('attention')
      setComposerStatus(`Could not answer Claude's permission request: ${formatErrorMessage(error, 'request failed')}`)
    }
  }

  const submitClaudeAnswers = async () => {
    if (!agentTerminal || !pendingQuestion) return
    const answers: Record<string, string> = {}
    for (const question of pendingQuestion.questions) {
      const key = question.question
      const selected = askAnswers[key]
      const selectedText = Array.isArray(selected) ? selected.join(', ') : selected || ''
      const other = askOtherText[key]?.trim() || ''
      const answer = [selectedText, other].filter(Boolean).join(', ')
      if (answer) answers[key] = answer
    }
    if (Object.keys(answers).length === 0) {
      setComposerStatus('Choose an option or type an answer before continuing.')
      return
    }
    const question = pendingQuestion
    setPendingQuestion(null)
    setClaudeChatActivity('working')
    setComposerStatus(null)
    try {
      await host.claude.resolveAskUser(agentTerminal.id, question.toolUseId, answers)
      setAskAnswers({})
      setAskOtherText({})
    } catch (error) {
      setPendingQuestion(question)
      setClaudeChatActivity('attention')
      setComposerStatus(`Could not send your answer to Claude: ${formatErrorMessage(error, 'request failed')}`)
    }
  }

  const openActivePlan = async () => {
    if (!activePlanPath) return
    await openFile(activePlanPath)
    setCenterMode('editor')
    setMarkdownPreview(true)
  }

  sendVisualPromptRef.current = prompt => {
    setComposerStatus('Sending selected element and screenshot to Claude…')
    void sendToClaude(prompt, { immediate: true })
  }

  const askClaudeToStartPreview = async () => {
    if (!currentWorkspace) return
    setActiveBrowserTabId(projectPreviewTabId)
    const prompt = `Start a local development preview for the current project in ${currentWorkspace.folderPath}. Inspect the project to choose the correct package manager and command; do not ask me to type terminal commands. Keep the server running, use a localhost URL, and clearly report the final URL. If setup fails, diagnose and fix only what is necessary to run the preview.`
    const sent = await sendToClaude(prompt)
    if (!sent) return
    const discoveryId = ++previewDiscoveryRef.current
    setCenterMode('preview')
    setPreviewError(null)
    setPreviewState('starting')
    setPreviewStatus('Claude is starting the project; looking for a local preview…')
    const candidates = [...new Set([previewUrl, intelligence.defaultUrl, 'http://127.0.0.1:3000', 'http://127.0.0.1:4173', 'http://127.0.0.1:5173', 'http://127.0.0.1:8080'])]
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline && previewDiscoveryRef.current === discoveryId) {
      for (const candidate of candidates) {
        if (previewDiscoveryRef.current !== discoveryId) return
        try {
          await host.preview.healthCheck(candidate)
          setPreviewUrl(candidate)
          setLoadedPreviewUrl(candidate)
          setPreviewExternal(true)
          setPreviewState('running')
          setPreviewStatus(`Connected to ${candidate}`)
          return
        } catch {
          // Keep looking while Claude configures or starts the project.
        }
      }
      await new Promise(resolve => window.setTimeout(resolve, 800))
    }
    if (previewDiscoveryRef.current !== discoveryId) return
    setPreviewState('failed')
    setPreviewStatus('Claude did not expose a preview within 60 seconds')
    setPreviewError('Open Chat for Claude’s diagnosis, or use Preview settings to enter a known command and URL.')
  }

  const reviewTurn = async () => {
    if (!checkpoint || checkpoint.completedAt || checkpointBusy) return
    setCheckpointBusy(true)
    setComposerStatus('Capturing after-change visual and runtime evidence…')
    if (beforeVisualPacket) {
      const captured = await captureCurrentVisualEvidence()
      if (captured) setAfterVisualPacket(captured)
    }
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
    setEditorSplitPath(null)
    setActivePath(null)
    await refreshGit()
    setCenterMode('diff')
  }

  const handlePreviewStatus = useCallback((status: 'loading' | 'ready' | 'fallback' | 'error', message?: string) => {
    setPreviewStatus(message || (status === 'ready' ? 'Preview ready' : status))
  }, [])

  const navigatePreviewHistory = useCallback(async (direction: 'back' | 'forward') => {
    if (!activeBrowserWebviewLabel) return
    await host.preview.evalPicker(activeBrowserWebviewLabel, direction === 'back' ? 'history.back()' : 'history.forward()').catch(error => {
      setPreviewStatus(error instanceof Error ? error.message : String(error))
    })
  }, [activeBrowserWebviewLabel])

  const createBrowserTab = useCallback((initialAddress = 'https://www.google.com/') => {
    const url = normalizeBrowserAddress(initialAddress)
    const id = `browser-${Date.now()}-${Math.random().toString(16).slice(2)}`
    setBrowserTabs(previous => previous.length >= MAX_BROWSER_TABS
      ? previous
      : [...previous, { id, kind: 'browser', title: browserTabTitle(url), url, address: url, reloadToken: 0 }])
    setActiveBrowserTabId(id)
    setCenterMode('preview')
    setPreviewStatus(`Opened ${browserTabTitle(url)}`)
  }, [])

  const closeBrowserTab = useCallback((tabId: string) => {
    const index = browserTabs.findIndex(tab => tab.id === tabId)
    const next = browserTabs.filter(tab => tab.id !== tabId || tab.kind === 'preview')
    if (next.length === browserTabs.length) return
    if (activeBrowserTabId === tabId) {
      const replacement = next[Math.min(Math.max(0, index - 1), Math.max(0, next.length - 1))]
      setActiveBrowserTabId(replacement?.id || projectPreviewTabId)
    }
    setBrowserTabs(next)
    setBrowserWebviewLabels(previous => {
      const next = { ...previous }
      delete next[tabId]
      return next
    })
  }, [activeBrowserTabId, browserTabs, projectPreviewTabId])

  const updateActiveBrowserAddress = useCallback((address: string) => {
    if (!activeBrowserTab) return
    if (activeBrowserTab.kind === 'preview') {
      setPreviewUrl(address)
      return
    }
    setBrowserTabs(previous => previous.map(tab => tab.id === activeBrowserTab.id ? { ...tab, address } : tab))
  }, [activeBrowserTab])

  const navigatePreviewUrl = useCallback(() => {
    if (!activeBrowserTab) return
    const rawAddress = activeBrowserTab.kind === 'preview' ? previewUrl : activeBrowserTab.address
    const value = normalizeBrowserAddress(rawAddress)
    if (activeBrowserTab.kind === 'preview' && !isLoopbackUrl(value)) {
      setPreviewStatus('Project preview tabs stay on localhost so Inspect context cannot leak to another website. Open a Browser tab for web search.')
      return
    }
    if (activeBrowserTab.kind === 'preview') {
      setPreviewUrl(value)
      setLoadedPreviewUrl(value)
      setPreviewReloadToken(token => token + 1)
    } else {
      setBrowserTabs(previous => previous.map(tab => tab.id === activeBrowserTab.id
        ? { ...tab, url: value, address: value, title: browserTabTitle(value), reloadToken: tab.reloadToken + 1 }
        : tab))
    }
    setPreviewStatus(`Navigated to ${browserTabTitle(value)}`)
  }, [activeBrowserTab, previewUrl])

  const reloadActiveBrowserTab = useCallback(() => {
    if (!activeBrowserTab) return
    if (activeBrowserTab.kind === 'preview') {
      setPreviewReloadToken(value => value + 1)
    } else {
      setBrowserTabs(previous => previous.map(tab => tab.id === activeBrowserTab.id ? { ...tab, reloadToken: tab.reloadToken + 1 } : tab))
    }
  }, [activeBrowserTab])

  const clearPreviewSiteData = useCallback(async () => {
    if (!activeBrowserWebviewLabel) return
    const confirmed = await host.dialog.confirm(
      'Clear cookies, local storage, cache, and other browsing data for this Workbench preview profile?',
      'Clear preview site data',
    )
    if (!confirmed) return
    try {
      await host.preview.clearSiteData(activeBrowserWebviewLabel)
      reloadActiveBrowserTab()
      setPreviewStatus('Browser data for this workspace profile was cleared')
    } catch (error) {
      setPreviewStatus(error instanceof Error ? error.message : String(error))
    }
  }, [activeBrowserWebviewLabel, reloadActiveBrowserTab])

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
      if (modifier && !event.shiftKey && event.key.toLowerCase() === 'n') {
        event.preventDefault()
        createClaudeChat(false)
      }
      if (modifier && event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setExplorerMode('search')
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
  }, [createClaudeChat, ensureTerminal, saveDocument])

  if (!loaded) return <div className="wb-loading-root"><span className="wb-inline-loader" /> Loading Workbench</div>
  if (!currentWorkspace) return <EmptyWorkbench onOpen={() => { void openRepository() }} />

  const commands = [
    { label: 'Open repository', detail: 'Choose a local folder', run: () => { void openRepository() } },
    { label: 'Show editor', detail: 'Center workspace', run: () => setCenterMode('editor') },
    { label: 'Show preview', detail: 'Embedded application', run: () => setCenterMode('preview') },
    { label: previewState === 'running' || previewState === 'starting' ? 'Stop preview' : 'Start preview', detail: previewCommand || 'Configure command', run: () => { void (previewState === 'running' || previewState === 'starting' ? stopPreview() : startPreview()) } },
    { label: 'Toggle Design Mode', detail: 'Ctrl/Cmd+Shift+S', run: () => { setCenterMode('preview'); setDesignMode(value => !value) } },
    { label: 'Show Git changes', detail: `${gitFiles.length} changed files`, run: () => { setExplorerMode('git'); setCenterMode('diff') } },
    { label: explorerOpen ? 'Hide Explorer panel' : 'Show Explorer panel', detail: 'Files, search, source control, and Claude configuration', run: () => setExplorerOpen(value => !value) },
    { label: claudePanelOpen ? 'Hide Claude Chat panel' : 'Show Claude Chat panel', detail: 'App conversation and official CLI terminal', run: () => setClaudePanelOpen(value => !value) },
    { label: agentsOpen ? 'Hide Projects & Chats' : 'Show Projects & Chats', detail: 'Switch repositories and Claude sessions', run: () => setAgentsOpen(value => !value) },
    { label: 'Toggle terminal panel', detail: 'Ctrl/Cmd+`', run: () => { ensureTerminal(); setBottomOpen(value => !value); setBottomMode('terminal') } },
  ]

  const reviewedContextPayload = {
    version: '1.0.0',
    workspace: { id: currentWorkspace.id, rootPath: currentWorkspace.folderPath },
    activeFile: activeDocument?.path,
    activeSelection: editorSelection?.path === activeDocument?.path ? editorSelection : undefined,
    explicitPaths: stagedContextPaths,
    gitChanges: gitFiles,
    visualContext: visualPacket && includeVisualContext ? visualPacket : undefined,
    responsiveEvidence: visualPacket && includeVisualContext && Object.keys(responsiveEvidence).length ? responsiveEvidence : undefined,
  }
  const contextPayloadBytes = new TextEncoder().encode(JSON.stringify(reviewedContextPayload)).length
  const estimatedContextTokens = Math.ceil(contextPayloadBytes / 4)
  const visualVerification = beforeVisualPacket && afterVisualPacket ? compareVisualEvidence(beforeVisualPacket, afterVisualPacket) : null
  const previewObscured = previewDetached || showPayload || paletteOpen || worktreeReviewOpen || !!selectedClaudeConfig || !!imagePreview
  const activeSurfaceIsBrowser = activeBrowserTab?.kind === 'browser'
  // Keep the isolated native webview mounted even when Preview is hidden. The
  // Claude browser MCP attaches through this webview's DevToolsActivePort; an
  // unmount used to delete that endpoint and produced a permanent
  // "DevToolsActivePort not found" failure until the user reopened Preview.
  const activeSurfaceAvailable = !!activeBrowserTab
  const activeSurfaceVisible = centerMode === 'preview'
    && !previewObscured
    && !previewDetached
    && (activeSurfaceIsBrowser || previewState === 'running' || previewState === 'starting')
  const activeSurfaceUrl = activeSurfaceIsBrowser
    ? activeBrowserTab.url
    : isLoopbackUrl(loadedPreviewUrl) ? loadedPreviewUrl : intelligence.defaultUrl
  const activeSurfaceId = activeSurfaceIsBrowser ? activeBrowserTab.id : projectPreviewTabId
  const activeSurfaceReloadToken = activeSurfaceIsBrowser ? activeBrowserTab.reloadToken : previewReloadToken
  const layoutStyle = {
    '--wb-agents-width': `${agentsOpen ? agentsWidth : 0}px`,
    '--wb-explorer-width': `${explorerOpen ? explorerWidth : 0}px`,
    '--wb-claude-width': `${claudePanelOpen ? claudeWidth : 0}px`,
    '--wb-bottom-height': `${bottomHeight}px`,
  } as CSSProperties

  return (
    <div className="claude-workbench">
      <header className="wb-titlebar" data-tauri-drag-region>
        <div className="wb-brand"><BracketsCurly size={18} weight="duotone" /> <span>Claude Workbench</span></div>
        <button className="wb-project-switcher" onClick={() => setAgentsOpen(true)} title={`${currentWorkspace.folderPath} · Open Projects & Chats`}>
          <span>{currentWorkspace.alias || currentWorkspace.name}</span>
          <small>{intelligenceLoading ? 'Detecting project…' : `${intelligence.framework} · ${intelligence.language}`}</small>
        </button>
        <div className="wb-titlebar-meta">
          {branch && <span><GitBranch size={13} /> {branch}</span>}
          <span className={claudePath ? 'ready' : 'warning'} title={claudePath || undefined}><Robot size={13} /> {claudePath ? `Claude · ${claudeVersion || basename(claudePath)}` : 'Claude not found'}</span>
          <div className="wb-layout-toggles" aria-label="Panel visibility">
            <button className={`wb-icon-button ${explorerOpen ? 'active' : ''}`} aria-pressed={explorerOpen} title={`${explorerOpen ? 'Hide' : 'Show'} Explorer panel`} onClick={() => setExplorerOpen(value => !value)}><SidebarSimple size={14} /></button>
            <button className={`wb-icon-button ${agentsOpen ? 'active' : ''}`} aria-pressed={agentsOpen} title={`${agentsOpen ? 'Hide' : 'Show'} Projects & Chats`} onClick={() => setAgentsOpen(value => !value)}><Robot size={14} /></button>
            <button className={`wb-icon-button ${bottomOpen ? 'active' : ''}`} aria-pressed={bottomOpen} title={`${bottomOpen ? 'Hide' : 'Show'} terminal and diagnostics panel`} onClick={() => setBottomOpen(value => !value)}><Terminal size={14} /></button>
            <button className={`wb-icon-button ${claudePanelOpen ? 'active' : ''}`} aria-pressed={claudePanelOpen} title={`${claudePanelOpen ? 'Hide' : 'Show'} Claude Chat panel`} onClick={() => setClaudePanelOpen(value => !value)}><Robot size={14} /></button>
          </div>
          <button className="wb-icon-button" onClick={() => setPaletteOpen(true)} title="Command palette"><Command size={15} /></button>
        </div>
      </header>

      <main className={`wb-layout ${bottomOpen ? 'with-bottom' : ''} ${agentsOpen ? '' : 'without-agents'} ${explorerOpen ? '' : 'without-explorer'} ${claudePanelOpen ? '' : 'without-claude'}`} style={layoutStyle}>
        <aside className="wb-agent-sidebar">
          <header><strong>Projects & chats</strong><button title="Hide Projects & Chats" onClick={() => setAgentsOpen(false)}><X size={13} /></button></header>
          <button className="wb-new-chat-button" disabled={!claudePath} onClick={() => createClaudeChat(false)}><Plus size={14} /><span>New chat</span><small>Ctrl+N</small></button>
          <label className="wb-agent-search"><MagnifyingGlass size={13} /><input value={agentSearch} onChange={event => setAgentSearch(event.target.value)} placeholder="Search projects or chats" /></label>
          <div className="wb-agent-list">
            <div className="wb-agent-list-heading"><span>Repositories</span><button title="Open project folder" onClick={() => { void openRepository() }}><FolderOpen size={13} /><Plus size={9} /></button></div>
            {state.workspaces.filter(workspace => {
              const query = agentSearch.trim().toLowerCase()
              if (!query) return true
              const chats = state.terminals.filter(terminal => terminal.workspaceId === workspace.id && (terminal.agentPreset === 'claude-cli' || terminal.agentPreset === 'claude-cli-worktree'))
              return `${workspace.alias || workspace.name} ${workspace.folderPath} ${chats.map(chat => chat.alias || chat.title).join(' ')}`.toLowerCase().includes(query)
            }).map(workspace => {
              const chats = state.terminals.filter(terminal => terminal.workspaceId === workspace.id && (terminal.agentPreset === 'claude-cli' || terminal.agentPreset === 'claude-cli-worktree'))
              const activeProject = workspace.id === currentWorkspace.id
              return <section key={workspace.id} className={activeProject ? 'active' : ''}>
                <div className="wb-agent-project-row">
                  <button onClick={() => switchWorkspace(workspace.id)} title={workspace.folderPath}><FolderOpen size={13} /><span>{workspace.alias || workspace.name}</span></button>
                  <button title={`New chat in ${workspace.alias || workspace.name}`} onClick={() => createChatForWorkspace(workspace.id)}><Plus size={12} /></button>
                </div>
                <div className="wb-agent-chat-list">
                  {chats.map(chat => <button key={chat.id} className={activeProject && chat.id === agentTerminal?.id ? 'active' : ''} onClick={() => activateAgentChat(chat)} title={chat.alias || chat.title}>
                    <Robot size={11} /><span>{chat.alias || chat.title}</span><time>{chat.lastActivityTime ? new Date(chat.lastActivityTime).toLocaleDateString([], { month: 'short', day: 'numeric' }) : 'new'}</time><i role="button" tabIndex={0} title="Close chat" onClick={event => { event.stopPropagation(); void closeAgentChat(chat) }} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') void closeAgentChat(chat) }}><X size={9} /></i>
                  </button>)}
                  {chats.length === 0 && activeProject && <button className="empty" onClick={() => createChatForWorkspace(workspace.id)}><Plus size={11} /> Start first chat</button>}
                </div>
              </section>
            })}
          </div>
          <footer><button onClick={() => { void openRepository() }}><FolderOpen size={13} /> Open project folder</button></footer>
        </aside>

        {agentsOpen && <ResizeHandle
          direction="horizontal"
          className="wb-layout-resizer wb-layout-resizer-agents"
          onResize={delta => setAgentsWidth(value => clamp(value + delta, 180, 340))}
          onDoubleClick={() => setAgentsWidth(220)}
        />}

        <Explorer
          workspace={currentWorkspace}
          mode={explorerMode}
          onMode={setExplorerMode}
          onOpen={(path, line, column) => { void openFile(path, line, column) }}
          gitFiles={gitFiles}
          gitLog={gitLog}
          claudeConfig={claudeConfig}
          onRefreshGit={() => { void refreshGit() }}
          onRefreshClaudeConfig={() => { void refreshClaudeConfiguration() }}
          onGitAction={(action, file) => { void runGitAction(action, file) }}
          onAskClaude={askClaudeAboutGitFile}
          onOpenCommit={commit => { void openGitCommit(commit) }}
          onOpenClaudeConfig={openClaudeConfiguration}
          onPathRenamed={(fromPath, toPath) => {
            const isNested = (path: string) => path === fromPath || path.startsWith(`${fromPath}/`) || path.startsWith(`${fromPath}\\`)
            const remap = (path: string) => isNested(path) ? `${toPath}${path.slice(fromPath.length)}` : path
            setDocuments(previous => previous.map(document => isNested(document.path) ? { ...document, path: remap(document.path), name: basename(remap(document.path)) } : document))
            setActivePath(previous => previous ? remap(previous) : previous)
            setEditorSplitPath(previous => previous ? remap(previous) : previous)
          }}
          onPathRemoved={removedPath => {
            const removed = (path: string) => path === removedPath || path.startsWith(`${removedPath}/`) || path.startsWith(`${removedPath}\\`)
            setDocuments(previous => previous.filter(document => !removed(document.path)))
            setActivePath(previous => previous && removed(previous) ? null : previous)
            setEditorSplitPath(previous => previous && removed(previous) ? null : previous)
          }}
          gitBusy={gitBusy}
        />

        {explorerOpen && <ResizeHandle
          direction="horizontal"
          className="wb-layout-resizer wb-layout-resizer-explorer"
          onResize={delta => setExplorerWidth(value => clamp(value + delta, 180, 420))}
          onDoubleClick={() => setExplorerWidth(245)}
        />}

        {claudePanelOpen && <ResizeHandle
          direction="horizontal"
          className="wb-layout-resizer wb-layout-resizer-claude"
          onResize={delta => setClaudeWidth(value => clamp(value - delta, 320, 620))}
          onDoubleClick={() => setClaudeWidth(390)}
        />}

        {bottomOpen && <ResizeHandle
          direction="vertical"
          className="wb-layout-resizer wb-layout-resizer-bottom"
          onResize={delta => setBottomHeight(value => clamp(value - delta, 160, 520))}
          onDoubleClick={() => setBottomHeight(260)}
        />}

        <section className="wb-workspace">
          <div className="wb-workspace-toolbar">
            <div className="wb-segmented" role="tablist">
              <button className={centerMode === 'editor' ? 'active' : ''} onClick={() => setCenterMode('editor')}><Code size={14} /> Editor</button>
              <button className={centerMode === 'preview' ? 'active' : ''} onClick={() => setCenterMode('preview')}><Desktop size={14} /> Preview</button>
              <button className={centerMode === 'diff' ? 'active' : ''} onClick={() => { setCenterMode('diff'); void refreshGit() }}><GitBranch size={14} /> Changes <span>{gitFiles.length}</span></button>
            </div>
            <div className="wb-toolbar-actions">
              <label className="wb-autosave" title={autosave ? 'On: saves every changed text file after 850 ms of inactivity, including files in background tabs.' : 'Off: changed files remain unsaved until you click Save or press Ctrl/Cmd+S.'}><input type="checkbox" checked={autosave} onChange={event => setAutosave(event.target.checked)} aria-label="Automatically save changed text files" /> <span>Auto save</span><small>{autosave ? 'On' : 'Off'}</small></label>
              {activeDocument?.dirty && <button className="wb-quiet-button" onClick={() => { void saveDocument() }}><FloppyDisk size={14} /> Save</button>}
            </div>
          </div>

          {centerMode === 'editor' && (
            <div className={`wb-editor-area ${splitDocument ? 'is-split' : ''}`}>
              <div className="wb-editor-tabs">
                {documents.map(document => (
                  <button key={document.path} className={document.path === activePath ? 'active' : ''} onClick={() => setActivePath(document.path)} title={document.path}>
                    <File size={13} />
                    <span>{document.name}</span>
                    {document.dirty && <i />}
                    <span className="wb-tab-close" role="button" tabIndex={0} onClick={event => { event.stopPropagation(); closeDocument(document.path) }}><X size={11} /></span>
                  </button>
                ))}
                <div className="wb-editor-view-actions">
                  {activeDocument && /\.mdx?$/i.test(activeDocument.path) && <button className={markdownPreview ? 'active' : ''} title="Toggle rendered Markdown" onClick={() => setMarkdownPreview(value => !value)}><Desktop size={12} /></button>}
                  <button disabled={!activeDocument || activeDocument.kind !== 'text'} title="Format document" onClick={() => { void editorRef.current?.getAction('editor.action.formatDocument')?.run() }}><BracketsCurly size={12} /></button>
                  <button className={minimapEnabled ? 'active' : ''} title="Toggle minimap" onClick={() => setMinimapEnabled(value => !value)}><Code size={12} /></button>
                  <button className={splitDocument ? 'active' : ''} disabled={!activeDocument || activeDocument.kind !== 'text'} title={splitDocument ? 'Close editor split' : 'Split editor'} onClick={() => setEditorSplitPath(previous => previous ? null : activeDocument?.path || null)}><SidebarSimple size={12} /></button>
                </div>
              </div>
              {!activeDocument && (
                <div className="wb-center-empty">
                  <Code size={32} weight="thin" />
                  <h2>{currentWorkspace.alias || currentWorkspace.name} is ready</h2>
                  <p>The project folder is open. Chat about the whole project, start its preview, or choose a file only when you need to edit one.</p>
                  <div className="wb-project-ready-actions"><button className="wb-primary-button" onClick={() => { if (agentTerminal) activateAgentChat(agentTerminal); else createClaudeChat(false) }}><Robot size={14} /> {agentTerminal ? 'Open current chat' : 'Start a Claude chat'}</button><button className="wb-quiet-button" onClick={() => setCenterMode('preview')}><Desktop size={14} /> Preview project</button><button className="wb-quiet-button" onClick={() => setExplorerOpen(true)}><FolderOpen size={14} /> Browse files</button></div>
                </div>
              )}
              {activeDocument?.loading && <div className="wb-center-empty"><span className="wb-inline-loader" /> Reading {activeDocument.name}</div>}
              {activeDocument && !activeDocument.loading && activeDocument.error && (
                <div className="wb-file-error"><Warning size={18} /> <div><strong>Could not open this file</strong><p>{activeDocument.error}</p></div></div>
              )}
              {activeDocument && !activeDocument.loading && !activeDocument.error && activeDocument.kind === 'text' && markdownPreview && /\.mdx?$/i.test(activeDocument.path) && (
                <div className="wb-markdown-viewer"><MarkdownPreview content={activeDocument.content} /></div>
              )}
              {activeDocument && !activeDocument.loading && !activeDocument.error && activeDocument.kind === 'text' && !(markdownPreview && /\.mdx?$/i.test(activeDocument.path)) && (
                <Editor
                  path={activeDocument.path}
                  value={activeDocument.content}
                  language={languageForPath(activeDocument.path)}
                  beforeMount={configureMonaco}
                  onMount={editor => {
                    editorRef.current = editor
                    editorSelectionDisposableRef.current?.dispose()
                    const recordSelection = () => {
                      const selection = editor.getSelection()
                      const model = editor.getModel()
                      if (!selection || !model || selection.isEmpty()) {
                        setEditorSelection(null)
                        return
                      }
                      setEditorSelection({
                        path: activeDocument.path,
                        startLine: selection.startLineNumber,
                        startColumn: selection.startColumn,
                        endLine: selection.endLineNumber,
                        endColumn: selection.endColumn,
                        text: model.getValueInRange(selection).slice(0, 64_000),
                      })
                    }
                    editorSelectionDisposableRef.current = editor.onDidChangeCursorSelection(recordSelection)
                    recordSelection()
                    const line = pendingEditorLineRef.current
                    if (line) {
                      editor.revealLineInCenter(line)
                      editor.setPosition({ lineNumber: line, column: 1 })
                      pendingEditorLineRef.current = null
                    }
                  }}
                  onValidate={markers => setProblemsByPath(previous => ({
                    ...previous,
                    [activeDocument.path]: markers.map(marker => ({
                      path: activeDocument.path,
                      message: marker.message,
                      severity: marker.severity,
                      startLineNumber: marker.startLineNumber,
                      startColumn: marker.startColumn,
                      source: marker.source,
                      code: typeof marker.code === 'object' ? marker.code.value : marker.code,
                    })),
                  }))}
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
                    minimap: { enabled: minimapEnabled },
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
              {splitDocument && (
                <div className="wb-editor-split-pane">
                  <div className="wb-editor-split-header">
                    <select value={splitDocument.path} onChange={event => setEditorSplitPath(event.target.value)} aria-label="Split editor document">
                      {documents.filter(document => document.kind === 'text' && !document.loading && !document.error).map(document => <option key={document.path} value={document.path}>{document.name}</option>)}
                    </select>
                    <button className="wb-icon-button" title="Close editor split" onClick={() => setEditorSplitPath(null)}><X size={12} /></button>
                  </div>
                  <Editor
                    path={splitDocument.path}
                    value={splitDocument.content}
                    language={languageForPath(splitDocument.path)}
                    beforeMount={configureMonaco}
                    theme="claude-workbench-dark"
                    onValidate={markers => setProblemsByPath(previous => ({
                      ...previous,
                      [splitDocument.path]: markers.map(marker => ({
                        path: splitDocument.path,
                        message: marker.message,
                        severity: marker.severity,
                        startLineNumber: marker.startLineNumber,
                        startColumn: marker.startColumn,
                        source: marker.source,
                        code: typeof marker.code === 'object' ? marker.code.value : marker.code,
                      })),
                    }))}
                    onChange={value => setDocuments(previous => previous.map(document => document.path === splitDocument.path ? {
                      ...document,
                      content: value ?? '',
                      dirty: (value ?? '') !== document.savedContent,
                    } : document))}
                    options={{
                      automaticLayout: true,
                      fontFamily: '"SFMono-Regular", Consolas, "Liberation Mono", monospace',
                      fontSize: 13,
                      lineHeight: 21,
                      minimap: { enabled: minimapEnabled },
                      scrollBeyondLastLine: false,
                      folding: true,
                      multiCursorModifier: 'alt',
                      padding: { top: 12, bottom: 12 },
                    }}
                  />
                </div>
              )}
            </div>
          )}

          <div className="wb-preview-area" style={centerMode === 'preview' ? undefined : { display: 'none' }} aria-hidden={centerMode !== 'preview'}>
              <div className="wb-browser-tabs" role="tablist" aria-label="Browser tabs">
                {browserTabs.map(tab => (
                  <div role="presentation" className={tab.id === activeBrowserTab?.id ? 'active' : ''} key={tab.id}>
                    <button type="button" role="tab" aria-selected={tab.id === activeBrowserTab?.id} className="wb-browser-tab-main" title={tab.url} onClick={() => setActiveBrowserTabId(tab.id)}>{tab.kind === 'preview' ? <Desktop size={12} /> : <Globe size={12} />}<span>{tab.title}</span></button>
                    {tab.kind === 'browser' && <button type="button" className="wb-browser-tab-close" aria-label={`Close ${tab.title}`} title={`Close ${tab.title}`} onClick={() => closeBrowserTab(tab.id)}><X size={10} /></button>}
                  </div>
                ))}
                <button type="button" className="new" disabled={browserTabs.length >= MAX_BROWSER_TABS} title="New browser tab" aria-label="New browser tab" onClick={() => createBrowserTab()}><Plus size={13} /></button>
              </div>
              <div className="wb-preview-toolbar">
                {activeBrowserTab?.kind === 'preview' && <button className={`wb-run-button ${previewState === 'running' || previewState === 'starting' ? 'running' : ''}`} aria-label={previewState === 'starting' ? 'Cancel preview discovery' : previewState === 'running' && previewExternal ? 'Disconnect external preview' : previewState === 'running' ? 'Stop preview server' : 'Run configured preview command'} title={previewState === 'starting' ? 'Cancel preview discovery' : previewState === 'running' && previewExternal ? 'Disconnect from the external server without stopping it' : previewState === 'running' ? 'Stop the managed preview server' : 'Run the detected or configured project command'} onClick={() => { void (previewState === 'running' || previewState === 'starting' ? stopPreview() : startPreview()) }}>
                  {previewState === 'running' || previewState === 'starting' ? <Stop size={13} weight="fill" /> : <Play size={13} weight="fill" />}
                  {previewState === 'starting' ? 'Cancel' : previewState === 'running' && previewExternal ? 'Disconnect' : previewState === 'running' ? 'Stop' : 'Start'}
                </button>}
                <button className="wb-icon-button" disabled={!activeBrowserWebviewLabel} onClick={() => { void navigatePreviewHistory('back') }} title="Back" aria-label="Go back"><ArrowLeft size={14} /></button>
                <button className="wb-icon-button" disabled={!activeBrowserWebviewLabel} onClick={() => { void navigatePreviewHistory('forward') }} title="Forward" aria-label="Go forward"><ArrowRight size={14} /></button>
                <button className="wb-icon-button" disabled={!activeBrowserTab} onClick={reloadActiveBrowserTab} title="Reload" aria-label="Reload"><ArrowClockwise size={15} /></button>
                <label className="wb-url-field"><Globe size={14} /><input value={activeBrowserTab?.kind === 'preview' ? previewUrl : activeBrowserTab?.address || ''} onChange={event => updateActiveBrowserAddress(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') navigatePreviewUrl() }} aria-label="Address or search" placeholder="Search or enter a URL" /></label>
                {activeBrowserTab?.kind === 'preview' && (previewDetached
                  ? <button className="wb-quiet-button wb-open-browser active" onClick={reattachPreview} title="Put the preview back inside Workbench">Re-attach preview</button>
                  : <button className="wb-quiet-button wb-open-browser" onClick={() => { void detachPreview() }} title="Open the preview in an external window and free this workspace area"><ArrowSquareOut size={14} /> Pop out</button>)}
                {activeBrowserTab?.kind === 'preview' && <div className="wb-viewport-buttons">
                  {PREVIEW_VIEWPORTS.map(width => <button key={width} className={previewWidth === width ? 'active' : ''} aria-label={`Preview at ${width} pixels wide`} title={`${width === 375 ? 'Phone' : width === 768 ? 'Tablet' : width === 1024 ? 'Desktop' : 'Wide desktop'} · ${width}px`} onClick={() => setPreviewWidth(width)}>{width}</button>)}
                </div>}
                <button className={`wb-design-button ${designMode ? 'active' : ''}`} disabled={!activeBrowserTab || !isLoopbackUrl(activeBrowserTab.url)} onClick={() => setDesignMode(value => !value)} title={activeBrowserTab && isLoopbackUrl(activeBrowserTab.url) ? 'Point at elements in this localhost page and send visual context to Claude' : 'Inspect is available only on localhost project pages'} aria-pressed={designMode}>
                  <SelectionForeground size={15} /> Inspect
                </button>
                <button className={`wb-quiet-button ${previewToolsOpen ? 'active' : ''}`} onClick={() => setPreviewToolsOpen(value => !value)} title="Show capture, developer, and preview configuration tools" aria-expanded={previewToolsOpen}><CaretDown size={12} className={previewToolsOpen ? 'expanded' : ''} /> More tools</button>
              </div>
              {previewToolsOpen && (
                <div className="wb-preview-tools-row">
                  <span>{activeBrowserTab?.kind === 'preview' ? 'Advanced preview tools' : 'Browser tools'}</span>
                  {activeBrowserTab?.kind === 'preview' && <button className="wb-quiet-button" disabled={!visualPacket || !designMode || responsiveCaptureBusy} title={!designMode ? 'Turn on Inspect first' : !visualPacket ? 'Select an element first' : 'Capture the selection at phone, tablet, desktop, and wide sizes'} onClick={() => { void captureResponsiveEvidence() }}>{responsiveCaptureBusy ? 'Capturing…' : 'Capture selected element at all sizes'}</button>}
                  <button className="wb-quiet-button" disabled={!activeBrowserWebviewLabel} onClick={() => { if (activeBrowserWebviewLabel) void host.preview.openDevtools(activeBrowserWebviewLabel) }} title="Open developer tools for this tab"><Bug size={14} /> Developer tools</button>
                  <button className="wb-quiet-button" disabled={!activeBrowserWebviewLabel} onClick={() => { void clearPreviewSiteData() }} title="Remove cookies and site storage from this workspace browser profile"><Trash size={14} /> Clear browser data</button>
                  {activeBrowserTab?.kind === 'preview' && <button className="wb-quiet-button" onClick={() => setPreviewSettingsOpen(value => !value)} title="Edit the command and working directory used by Start" aria-expanded={previewSettingsOpen}><Gear size={14} /> {previewSettingsOpen ? 'Hide configuration' : 'Preview configuration'}</button>}
                </div>
              )}
              {activeBrowserTab?.kind === 'preview' && previewSettingsOpen && (
                <div className="wb-preview-settings">
                  <label><span>Command</span><input value={previewCommand} onChange={event => setPreviewCommand(event.target.value)} placeholder="pnpm dev" /></label>
                  <label><span>Working directory</span><input value={previewCwd} onChange={event => setPreviewCwd(event.target.value)} /></label>
                  <p>Workbench launches this process directly; Windows package-manager shims use the system command host. Workbench manages only this process.</p>
                </div>
              )}
              {previewError && <div className="wb-preview-alert"><Warning size={15} /> {previewError}</div>}
              {designMode && activeBrowserTab && isLoopbackUrl(activeBrowserTab.url) && (
                <div className="wb-design-banner">
                  <SelectionForeground size={15} />
                  <span>{visualPacket ? `${visualPacket.elements.length} element${visualPacket.elements.length === 1 ? '' : 's'} selected · ${designModeStatus}` : designModeStatus}</span>
                  <button className="wb-icon-button" onClick={() => setDesignMode(false)}><X size={13} /></button>
                </div>
              )}
              <div className="wb-preview-stage">
                {activeSurfaceAvailable && activeBrowserTab && (
                  <div className="wb-browser-tab-surface active">
                    <div className={activeSurfaceIsBrowser ? 'wb-browser-frame' : 'wb-device-frame'} style={activeSurfaceIsBrowser ? undefined : { width: Math.min(previewWidth, 1440) }}>
                      <NativePreviewSurface
                        url={activeSurfaceUrl}
                        workspaceId={currentWorkspace.id}
                        surfaceId={activeSurfaceId}
                        reloadToken={activeSurfaceReloadToken}
                        visible={activeSurfaceVisible}
                        onStatus={handlePreviewStatus}
                        onWebviewLabel={label => {
                          if (!activeSurfaceIsBrowser) {
                            setPreviewWebviewLabel(label)
                            return
                          }
                          const tabId = activeBrowserTab.id
                          setBrowserWebviewLabels(previous => {
                            if (!label) {
                              if (!previous[tabId]) return previous
                              const next = { ...previous }; delete next[tabId]; return next
                            }
                            return previous[tabId] === label ? previous : { ...previous, [tabId]: label }
                          })
                        }}
                      />
                    </div>
                  </div>
                )}
                {activeBrowserTab?.kind === 'preview' && (previewDetached ? (
                  <div className="wb-center-empty wb-preview-detached">
                    <ArrowSquareOut size={32} weight="thin" />
                    <h2>Preview is in an external window</h2>
                    <p>Keep working here, or put the live preview back into this panel.</p>
                    <button className="wb-primary-button" onClick={reattachPreview}>Re-attach preview</button>
                  </div>
                ) : previewState === 'idle' || previewState === 'stopped' || previewState === 'failed' ? (
                  <div className="wb-center-empty">
                    <Desktop size={34} weight="thin" />
                    <h2>Preview this project</h2>
                    <p>Let Claude find the right command and open the local site, or run the detected command directly.</p>
                    <div className="wb-preview-empty-actions">
                      <button className="wb-primary-button" disabled={!claudeStarted || !agentTerminal?.claudeCliSessionId || checkpoint?.status === 'open'} title={!claudeStarted || !agentTerminal?.claudeCliSessionId ? 'Open Claude Chat first' : 'Claude will inspect the current project, start its server, and connect this preview'} onClick={() => { void askClaudeToStartPreview() }}><Robot size={14} /> Ask Claude to start preview</button>
                      <button className="wb-quiet-button" onClick={() => { void startPreview() }}><Play size={14} weight="fill" /> Run {previewCommand || 'detected command'}</button>
                    </div>
                  </div>
                ) : null)}
              </div>
              <div className="wb-preview-status"><span className={activeBrowserTab?.kind === 'preview' ? previewState : 'running'}>{previewStatus}</span><span>{activeBrowserTab?.kind === 'preview' ? `${previewWidth} × responsive` : 'Workspace-isolated browser'}</span><span>{activeBrowserTab?.kind === 'preview' ? intelligence.framework : activeBrowserTab?.title}</span></div>
            </div>

          {centerMode === 'diff' && (
            <div className="wb-diff-area">
              <div className="wb-diff-summary">
                <div><p className="wb-eyebrow">{gitReviewTitle}</p><h2>{gitReviewTitle === 'Working tree review' ? `${gitFiles.length} changed file${gitFiles.length === 1 ? '' : 's'}` : 'Commit diff'}</h2></div>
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
            <div><span>Claude</span><small>Claude Code agent</small></div>
            <div className="wb-claude-header-actions">
              <ClaudeOptionMenu label="Model" value={activeClaudeModel} options={modelOptions} disabled={!agentTerminal || checkpoint?.status === 'open' || claudeTurnActive} title="Choose the model for this Claude CLI chat; Workbench restarts the same session with the new setting" onChange={changeClaudeModel} />
              <ClaudeOptionMenu label="Effort" value={activeClaudeEffort} options={effortOptions} disabled={!agentTerminal || checkpoint?.status === 'open' || claudeTurnActive} title="Lower effort is faster; higher effort reasons more deeply. Changing it restarts the same session." onChange={changeClaudeEffort} />
              <button className="wb-icon-button" title="Choose alternate Claude binary" onClick={() => { void chooseClaudeBinary() }}><Gear size={14} /></button>
              {claudeStarted && agentTerminal && <button className="wb-icon-button" title="Reconnect Claude" onClick={() => workspaceStore.bumpTerminalClaudeCliRestart(agentTerminal.id)}><ArrowClockwise size={14} /></button>}
              <button className="wb-icon-button" title="Hide Claude Chat" aria-label="Hide Claude Chat" onClick={() => setClaudePanelOpen(false)}><X size={14} /></button>
            </div>
          </div>
          {!claudeStarted || !agentTerminal ? (
            <div className="wb-claude-empty">
              <Robot size={34} weight="thin" />
              <h2>Your installed Claude Code</h2>
              <p>Authentication, permissions, managed settings, MCP, skills, hooks, and session files remain owned by the official CLI.</p>
              <div className="wb-claude-runtime-actions">
                <button className="wb-primary-button" disabled={!claudePath} onClick={() => startClaude(false)}><Terminal size={15} /> {agentTerminal?.worktreePath ? 'Reopen isolated Claude' : 'Open Claude terminal'}</button>
                {!agentTerminal?.worktreePath && <button className="wb-quiet-button" disabled={!claudePath || !branch} onClick={() => startClaude(true)}><GitBranch size={15} /> Open isolated worktree</button>}
                <button className="wb-quiet-button" onClick={() => { void chooseClaudeBinary() }}>{claudePath ? 'Choose another binary' : 'Choose binary'}</button>
              </div>
              {!claudePath && <small>Install Claude Code or choose an approved binary path.</small>}
              {claudePath && <div className="wb-capability-summary"><span>PTY permissions</span><span>{agentCapabilities.resume ? 'Resume' : 'No resume'}</span><span>{agentCapabilities.addDirectories ? 'Context folders' : 'No --add-dir'}</span><span title={agentCapabilities.reason}>{agentCapabilities.structuredEvents ? 'Structured' : 'Native fallback'}</span></div>}
              {agentTerminal?.worktreePath && <small className="wb-worktree-kept">Retained at {agentTerminal.worktreePath}</small>}
            </div>
          ) : (
            <div className="wb-claude-session">
              <div className="wb-claude-view-tabs" aria-label="Claude Chat status">
                <button type="button" className={claudeView === 'chat' ? 'active' : ''} aria-pressed={claudeView === 'chat'} onClick={() => setClaudeView('chat')}>Chat</button>
                <button type="button" className={claudeView === 'cli' ? 'active' : ''} aria-pressed={claudeView === 'cli'} title="Show the live read-only Claude Code session" onClick={() => setClaudeView('cli')}>CLI</button>
                <ClaudeOptionMenu label="Access" value={activeClaudePermissionMode} options={['acceptEdits', 'bypassPermissions', 'plan', 'auto']} disabled={!agentTerminal || checkpoint?.status === 'open' || claudeTurnActive} title="Controls Claude tool approvals. Edit automatically allows file edits and asks for commands; Full access bypasses approvals; Plan is read-only; Auto requires an eligible Claude plan." onChange={changeClaudePermissionMode} />
                <span className={awaitingClaudeInput || agentTerminal.runtimeError || claudeChatActivity === 'attention' ? 'error' : claudePtyReady ? 'ready' : 'starting'}>{claudeActivityLabel}</span>
              </div>
              {agentTerminal.runtimeError && <div className="wb-claude-start-error"><Warning size={14} /><span><strong>Claude did not start</strong>{agentTerminal.runtimeError}</span><button onClick={() => workspaceStore.bumpTerminalClaudeCliRestart(agentTerminal.id)}>Retry</button></div>}
              {agentTerminal.worktreePath && (
                <div className="wb-worktree-strip">
                  <GitBranch size={13} />
                  <span><strong>{agentTerminal.worktreeBranch || 'Isolated worktree'}</strong><small>{worktreeStatus?.changedFiles.length || 0} changed · {worktreeStatus?.merged ? 'merged' : 'not merged'}</small></span>
                  <button disabled={worktreeBusy} onClick={() => { void reviewWorktree() }}>Review</button>
                </div>
              )}
              {claudeView === 'chat' ? <div className="wb-chat-timeline" aria-live="polite">
                {liveAgentEvents.length === 0 ? (
                  <div className="wb-chat-welcome">
                    <Robot size={28} weight="thin" />
                    <h3>Claude is ready in this project</h3>
                    <p>Describe the outcome you want. Workbench uses Claude Code's structured session so approvals, questions, and plans appear here.</p>
                    {!claudePtyReady && <button className="wb-quiet-button" onClick={() => workspaceStore.bumpTerminalClaudeCliRestart(agentTerminal.id)}>Retry connection</button>}
                  </div>
                ) : liveAgentEvents.map((event, index) => {
                  if (event.type === 'message') {
                    const attachedVisual = event.role === 'user'
                      ? [...sentVisualMessages].reverse().find(message => {
                        const prompt = message.prompt.trim()
                        const text = event.text.trim()
                        return prompt ? text === prompt || text.endsWith(prompt) : message.images.length > 0
                      })
                      : undefined
                    const transcriptImages = event.role === 'user' ? event.attachments?.images || [] : []
                    const transcriptFiles = event.role === 'user' ? event.attachments?.files || [] : []
                    const hasAttachments = !!attachedVisual || transcriptImages.length > 0 || transcriptFiles.length > 0
                    return (
                      <article key={`${event.timestamp}:${event.role}:${index}`} className={`wb-chat-message ${event.role} ${hasAttachments ? 'with-visual' : ''}`}>
                        <header>{event.role === 'user' ? 'You' : 'Claude'}</header>
                        {hasAttachments && (
                          <div className="wb-chat-visual-attachment">
                            {attachedVisual?.images.slice(0, 3).map(image => <button type="button" key={image.name} title={`Open ${image.name}`} onClick={() => { void openAttachmentPreview(image.dataUrl, image.name) }}><img src={image.dataUrl} alt={image.name} /><strong>{image.name}</strong></button>)}
                            {!attachedVisual && transcriptImages.slice(0, 3).map(path => {
                              const dataUrl = transcriptImageUrls[path]
                              const name = basename(path)
                              return <button type="button" key={path} title={`Open ${name}`} onClick={() => { void openAttachmentPreview(dataUrl, name, path) }}>{dataUrl ? <img src={dataUrl} alt={name} /> : <SelectionForeground size={13} />}<strong>{name}</strong></button>
                            })}
                            {attachedVisual?.packet?.elements.slice(0, Math.max(0, 3 - attachedVisual.images.length)).map(element => {
                              const name = element.componentName || element.accessibility.name || element.tagName.toLowerCase()
                              const screenshot = attachedVisual.thumbnails[element.id] || (element.elementScreenshotPath ? transcriptImageUrls[element.elementScreenshotPath] : undefined)
                              return <button type="button" key={element.id} title={`Open selected element ${name}`} onClick={() => { void openAttachmentPreview(screenshot, name, element.elementScreenshotPath || attachedVisual.packet?.page.screenshotPath) }}>{screenshot ? <img src={screenshot} alt={`Selected ${name}`} /> : <SelectionForeground size={13} />}<strong>{name}</strong></button>
                            })}
                            {attachedVisual?.files.slice(0, Math.max(0, 3 - attachedVisual.images.length - (attachedVisual.packet?.elements.length || 0))).map(file => <button type="button" key={file.path} title={file.path} onClick={() => { void host.shell.openPath(file.path) }}><File size={13} /><strong>{file.name}</strong></button>)}
                            {!attachedVisual && transcriptFiles.slice(0, Math.max(0, 3 - transcriptImages.length)).map(path => <button type="button" key={path} title={path} onClick={() => { void host.shell.openPath(path) }}><File size={13} /><strong>{basename(path)}</strong></button>)}
                          </div>
                        )}
                        <p>{event.text}</p>
                      </article>
                    )
                  }
                  if (event.type === 'tool.started' || event.type === 'tool.completed') return (
                    <div key={`${event.timestamp}:${event.toolId}:${index}`} className="wb-chat-tool">
                      <span className={event.type === 'tool.completed' ? 'done' : 'running'} />
                      <strong>{event.name}</strong>
                      {event.summary && <small>{event.summary}</small>}
                    </div>
                  )
                  return null
                })}
                {claudeTurnActive && (
                  <div className="wb-chat-typing" role="status" aria-label={claudeActivityLabel}>
                    <strong>Claude</strong>
                    <span aria-hidden="true"><i /><i /><i /></span>
                    <small>{claudeChatActivity === 'working' ? 'Working' : 'Thinking'}</small>
                  </div>
                )}
                <div ref={chatEndRef} />
              </div> : <section className="wb-cli-session-view" aria-label="Live Claude Code session">
                <header className="wb-cli-session-head">
                  <div><Terminal size={14} /><strong>Claude Code session</strong><small>Live · read-only</small></div>
                  <dl>
                    <div><dt>Workbench</dt><dd>{agentTerminal.id}</dd></div>
                    <div><dt>Claude session</dt><dd>{agentTerminal.sdkSessionId || (typeof claudeSessionMeta?.sdkSessionId === 'string' ? claudeSessionMeta.sdkSessionId : typeof claudeSessionMeta?.session_id === 'string' ? claudeSessionMeta.session_id : 'Starting…')}</dd></div>
                    <div><dt>Local preparation</dt><dd>{lastClaudePreparationMs === null ? 'Not measured' : `${lastClaudePreparationMs} ms`}</dd></div>
                  </dl>
                </header>
                {claudeStreamingThinking && <article className="wb-cli-stream-block thinking"><strong>Reasoning stream</strong><pre>{claudeStreamingThinking}</pre></article>}
                {claudeStreamingText && <article className="wb-cli-stream-block response"><strong>Response stream</strong><pre>{claudeStreamingText}</pre></article>}
                <div className="wb-cli-trace">
                  {claudeSessionTrace.length === 0
                    ? <div className="wb-cli-trace-empty"><Robot size={24} weight="thin" /><strong>Waiting for session events</strong><span>Messages, tool calls, approvals, and runtime status will appear here as Claude emits them.</span></div>
                    : claudeSessionTrace.map(entry => <article key={entry.id} className={`kind-${entry.kind}`}><time>{new Date(entry.timestamp).toLocaleTimeString()}</time><strong>{entry.kind}</strong><pre>{entry.detail}</pre></article>)}
                  <div ref={chatEndRef} />
                </div>
              </section>}
              {pendingPermission && (
                <section className={`wb-agent-request ${pendingPermission.toolName === 'ExitPlanMode' ? 'plan' : ''}`} aria-live="assertive">
                  <header><Warning size={15} /><div><strong>{pendingPermission.toolName === 'ExitPlanMode' ? 'Review Claude’s plan' : `Allow ${pendingPermission.toolName}?`}</strong><small>Claude is paused until you respond.</small></div></header>
                  <pre>{permissionSummary(pendingPermission)}</pre>
                  {pendingPermission.toolName === 'ExitPlanMode' && activePlanContent && <div className="wb-plan-preview"><MarkdownPreview content={activePlanContent} /></div>}
                  {pendingPermission.toolName === 'ExitPlanMode' && activePlanPath && <button className="wb-plan-open" onClick={() => { void openActivePlan() }}><File size={13} /> Open full plan in editor</button>}
                  <label className="wb-agent-feedback"><span>{pendingPermission.toolName === 'ExitPlanMode' ? 'Request changes instead' : 'Decline with instructions (optional)'}</span><textarea value={permissionFeedback} onChange={event => setPermissionFeedback(event.target.value)} placeholder="Tell Claude what to change or do instead…" /></label>
                  <footer>
                    <button onClick={() => { void resolveClaudePermission('deny', permissionFeedback) }}>{pendingPermission.toolName === 'ExitPlanMode' ? 'Request changes' : 'Deny'}</button>
                    {pendingPermission.suggestions?.length ? <button onClick={() => { void resolveClaudePermission('allow', undefined, true) }}>Always allow this</button> : null}
                    <button className="primary" onClick={() => { void resolveClaudePermission('allow') }}>{pendingPermission.toolName === 'ExitPlanMode' ? 'Accept plan & implement' : 'Allow once'}</button>
                  </footer>
                </section>
              )}
              {pendingQuestion && (
                <section className="wb-agent-request question" aria-live="assertive">
                  <header><Robot size={15} /><div><strong>Claude needs your input</strong><small>Answer here to continue the same session.</small></div></header>
                  {pendingQuestion.questions.map((question, questionIndex) => {
                    const key = question.question
                    const selected = askAnswers[key]
                    const isSelected = (label: string) => Array.isArray(selected) ? selected.includes(label) : selected === label
                    return <div className="wb-agent-question" key={`${question.header}:${questionIndex}`}>
                      <strong>{question.header}</strong><p>{question.question}</p>
                      <div>{question.options.map(option => <button key={option.label} className={isSelected(option.label) ? 'selected' : ''} title={option.description} onClick={() => setAskAnswers(previous => {
                        if (!question.multiSelect) return { ...previous, [key]: option.label }
                        const current = Array.isArray(previous[key]) ? previous[key] as string[] : []
                        return { ...previous, [key]: current.includes(option.label) ? current.filter(item => item !== option.label) : [...current, option.label] }
                      })}>{option.label}</button>)}</div>
                      <input value={askOtherText[key] || ''} onChange={event => setAskOtherText(previous => ({ ...previous, [key]: event.target.value }))} placeholder="Or type your own answer…" />
                    </div>
                  })}
                  <footer><button className="primary" onClick={() => { void submitClaudeAnswers() }}>Send answer</button></footer>
                </section>
              )}
            </div>
          )}
          <div className="wb-context-composer">
            {queuedPrompts.length > 0 && <div className="wb-queued-prompts" aria-label="Queued messages"><header><span>{queuedPrompts.length} queued</span><small>Runs in order after review</small></header>{queuedPrompts.map((queued, index) => <div key={queued.id}><span>{index + 1}</span><p>{queued.prompt || `${queued.images.length + queued.files.length} attachment${queued.images.length + queued.files.length === 1 ? '' : 's'}`}</p><div><button disabled={index === 0} title="Move earlier" onClick={() => setQueuedPrompts(previous => { const next = [...previous]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return next })}>↑</button><button disabled={index === queuedPrompts.length - 1} title="Move later" onClick={() => setQueuedPrompts(previous => { const next = [...previous]; [next[index], next[index + 1]] = [next[index + 1], next[index]]; return next })}>↓</button><button title="Remove queued message" onClick={() => setQueuedPrompts(previous => previous.filter(item => item.id !== queued.id))}><X size={10} /></button></div></div>)}</div>}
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
            {visualVerification && (
              <div className="wb-visual-verification">
                <header><span><Check size={13} /> Before / after captured</span><small>{afterVisualPacket?.page.viewport.width}px viewport</small></header>
                <div>
                  <span><strong>{visualVerification.styleChanges}</strong> style changes</span>
                  <span><strong>{visualVerification.dimensionChanges}</strong> resized</span>
                  <span><strong>{visualVerification.consoleAfter}</strong> console errors</span>
                  <span><strong>{visualVerification.accessibilityAfter}</strong> a11y issues</span>
                  <span><strong>{visualVerification.networkAfter}</strong> failed requests</span>
                  <span><strong>{visualVerification.cssVariables}</strong> CSS tokens</span>
                  <span><strong>{visualVerification.directLiterals}</strong> direct literals</span>
                  <span><strong>{visualVerification.inconsistentTokens}</strong> inconsistent tokens</span>
                </div>
                {afterVisualPacket && (afterVisualPacket.runtime.console.length > 0 || afterVisualPacket.runtime.network.length > 0) && (
                  <details className="wb-runtime-evidence">
                    <summary>Console & network evidence</summary>
                    {afterVisualPacket.runtime.console.slice(-8).map((issue, index) => <p key={`console:${issue.timestamp}:${index}`}><strong>{issue.level}</strong><span>{issue.message}</span></p>)}
                    {afterVisualPacket.runtime.network.slice(-8).map((issue, index) => <p key={`network:${issue.url}:${index}`}><strong>{issue.status || issue.error || 'failed'}</strong><span>{issue.method} {issue.url}{issue.durationMs ? ` · ${Math.round(issue.durationMs)} ms` : ''}</span></p>)}
                  </details>
                )}
                {beforeScreenshotUrl && afterScreenshotUrl && (
                  <div className="wb-visual-compare">
                    <div className={`wb-visual-compare-images mode-${visualCompareMode}`}>
                      <figure><img src={beforeScreenshotUrl} alt="Preview before Claude turn" /><figcaption>Before</figcaption></figure>
                      <figure><img src={afterScreenshotUrl} alt="Preview after Claude turn" /><figcaption>After</figcaption></figure>
                    </div>
                    <div className="wb-visual-compare-controls">
                      <button className={visualCompareMode === 'side-by-side' ? 'active' : ''} onClick={() => setVisualCompareMode('side-by-side')}>Side by side</button>
                      <button className={visualCompareMode === 'overlay' ? 'active' : ''} onClick={() => setVisualCompareMode('overlay')}>Overlay</button>
                      <label><span>Tolerance {Math.round(visualTolerance * 100)}%</span><input type="range" min="0" max="0.3" step="0.01" value={visualTolerance} onChange={event => setVisualTolerance(Number(event.target.value))} /></label>
                      <strong>{visualDifference === null ? 'Comparing…' : `${(visualDifference * 100).toFixed(2)}% pixels changed`}</strong>
                    </div>
                  </div>
                )}
                <footer>
                  {beforeVisualPacket?.page.screenshotPath && <button onClick={() => { void host.shell.openPath(beforeVisualPacket.page.screenshotPath!) }}>Open before</button>}
                  {afterVisualPacket?.page.screenshotPath && <button onClick={() => { void host.shell.openPath(afterVisualPacket.page.screenshotPath!) }}>Open after</button>}
                  <button onClick={() => setShowPayload(true)}>Review evidence</button>
                </footer>
              </div>
            )}
            {(stagedContextPaths.length > 0 || composerFiles.length > 0 || (editorSelection && editorSelection.path === activeDocument?.path)) && (
              <div className="wb-composer-tags" aria-label="Attached context">
                {editorSelection && editorSelection.path === activeDocument?.path && <span title={`${editorSelection.path}:${editorSelection.startLine}-${editorSelection.endLine}`}><Code size={12} /><strong>{basename(editorSelection.path)}:{editorSelection.startLine}–{editorSelection.endLine}</strong><button aria-label="Remove code selection" onClick={() => setEditorSelection(null)}><X size={10} /></button></span>}
                {stagedContextPaths.map(path => <span key={path} title={path}><File size={12} /><strong>{basename(path)}</strong><button aria-label={`Remove ${basename(path)}`} onClick={() => setStagedContextPaths(previous => previous.filter(item => item !== path))}><X size={10} /></button></span>)}
                {composerFiles.map(file => <span key={file.id} title={file.path}><File size={12} /><strong>{file.name}</strong><button aria-label={`Remove ${file.name}`} onClick={() => { setComposerFiles(previous => previous.filter(item => item.id !== file.id)); setComposerStatus(null) }}><X size={10} /></button></span>)}
              </div>
            )}
            {contextPickerOpen && (
              <div className="wb-context-picker">
                <header><strong>Add project context</strong><button aria-label="Close context picker" onClick={() => { setContextPickerOpen(false); setContextQuery('') }}><X size={12} /></button></header>
                <label><MagnifyingGlass size={13} /><input autoFocus value={contextQuery} onChange={event => setContextQuery(event.target.value)} placeholder="Type a file or folder name…" onKeyDown={event => { if (event.key === 'Escape') setContextPickerOpen(false) }} /></label>
                <div>
                  {!contextQuery && <small>Type after <kbd>@</kbd> in the prompt or search here. Attached paths are shown in the exact payload.</small>}
                  {contextQuery && contextResults.length === 0 && <small>No workspace path found.</small>}
                  {contextResults.map(result => <button key={result.path} onClick={() => addContextPath(result.path)}>{result.isDirectory ? <FolderOpen size={13} /> : <File size={13} />}<span>{result.name}</span><small>{result.path.replace(currentWorkspace.folderPath, '').replace(/^[\\/]/, '')}</small></button>)}
                </div>
              </div>
            )}
            {composerImages.length > 0 && (
              <div className="wb-composer-images" aria-label="Attached images">
                {composerImages.map(image => (
                  <figure key={image.id} title={image.name}>
                    <button className="wb-composer-image-preview" aria-label={`Preview ${image.name}`} onClick={() => { void openAttachmentPreview(image.dataUrl, image.name, image.path) }}>
                      <img src={image.dataUrl} alt="" />
                      <span>{image.name}</span>
                    </button>
                    <button className="wb-composer-image-remove" aria-label={`Remove ${image.name}`} onClick={() => { setComposerImages(previous => previous.filter(item => item.id !== image.id)); setComposerStatus(null) }}><X size={11} /></button>
                  </figure>
                ))}
              </div>
            )}
            <textarea value={composer} onChange={event => updateComposer(event.target.value)} onPaste={handleComposerPaste} placeholder="Tell Claude what outcome you want… Paste screenshots, click Attach for any file, or type @ for project context" onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void sendToClaude(undefined, { immediate: event.metaKey || event.ctrlKey })
              }
              if (event.key === 'Escape' && contextPickerOpen) setContextPickerOpen(false)
            }} />
            {composerStatus && <div className="wb-composer-status">{composerStatus}</div>}
            <div className="wb-composer-footer">
              <div>
                <button className="wb-attach-button wb-attach-file-button" disabled={composerImages.length >= MAX_COMPOSER_IMAGES && composerFiles.length >= MAX_COMPOSER_FILES} title="Open Windows File Explorer to attach files or images" aria-label="Attach files or images from Windows" onClick={() => { void selectComposerAttachments() }}><Paperclip size={14} /><span>Attach</span></button>
                <button className="wb-attach-button" title="Search for a file or folder inside this project and add it as context" aria-label="Add project context" onClick={() => { setContextPickerOpen(value => !value); setContextQuery('') }}>@</button>
                <button className="wb-attach-button wb-payload-button" title="Review the exact background context Claude will receive" aria-label="Review exact payload" onClick={() => setShowPayload(true)}>•••</button>
                <span>~{estimatedContextTokens.toLocaleString()} tokens · Enter {checkpoint?.status === 'open' ? 'queues' : 'sends'} · Ctrl/Cmd+Enter sends now</span>
              </div>
              <div>
                {claudeTurnActive
                  ? <button className="wb-interrupt-button wb-composer-stop" title="Stop Claude's current response" aria-label="Stop Claude's current response" onClick={() => { void interruptClaude() }}><Stop size={14} weight="fill" /></button>
                  : <button disabled={(!composer.trim() && composerImages.length === 0 && composerFiles.length === 0 && !(visualPacket && includeVisualContext)) || !claudePath || !claudeStarted || !agentTerminal || !agentSessionReady || checkpointBusy || awaitingClaudeInput} onClick={() => { void sendToClaude() }}><Robot size={14} /> {checkpoint?.status === 'open' ? 'Queue' : 'Send'}</button>}
              </div>
            </div>
          </div>
        </aside>

        {bottomOpen && (
          <section className="wb-bottom-panel">
            <div className="wb-bottom-tabs">
              {(['terminal', 'problems', 'output', 'activity'] as BottomMode[]).map(mode => (
                <button key={mode} className={bottomMode === mode ? 'active' : ''} onClick={() => setBottomMode(mode)}>
                  {mode === 'output' ? 'Preview output' : mode[0].toUpperCase() + mode.slice(1)}
                  {mode === 'problems' && problems.length > 0 && <span className="wb-bottom-count">{problems.length}</span>}
                </button>
              ))}
              <button className="wb-icon-button wb-bottom-close" onClick={() => setBottomOpen(false)}><X size={13} /></button>
            </div>
            <div className="wb-bottom-content">
              {bottomMode === 'terminal' && (
                <div className="wb-terminal-workspace">
                  <div className="wb-terminal-tabs" role="tablist" aria-label="Workspace terminals">
                    {plainTerminals.map((terminal, index) => (
                      <button
                        key={terminal.id}
                        role="tab"
                        aria-selected={terminal.id === plainTerminal?.id || terminal.id === splitPlainTerminal?.id}
                        className={terminal.id === plainTerminal?.id || terminal.id === splitPlainTerminal?.id ? 'active' : ''}
                        onClick={() => {
                          setActivePlainTerminalId(terminal.id)
                          if (terminal.id === splitPlainTerminalId) setSplitPlainTerminalId(plainTerminal?.id || null)
                          workspaceStore.setFocusedTerminal(terminal.id)
                        }}
                      >
                        <Terminal size={12} />
                        <span>{terminal.alias || terminal.title || `Terminal ${index + 1}`}</span>
                        <i
                          role="button"
                          tabIndex={0}
                          aria-label={`Close ${terminal.alias || terminal.title}`}
                          onClick={event => { event.stopPropagation(); closePlainTerminal(terminal.id) }}
                          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') closePlainTerminal(terminal.id) }}
                        ><X size={10} /></i>
                      </button>
                    ))}
                    <button className="wb-terminal-action" title="New terminal" onClick={() => createPlainTerminal(false)}><Plus size={12} /></button>
                    <button className={`wb-terminal-action ${splitPlainTerminal ? 'active' : ''}`} title={splitPlainTerminal ? 'Close split view' : 'Split terminal'} onClick={toggleTerminalSplit}><SidebarSimple size={12} /></button>
                  </div>
                  {plainTerminal ? (
                    <div className={`wb-terminal-grid ${splitPlainTerminal ? 'is-split' : ''}`}>
                      {[plainTerminal, splitPlainTerminal].filter((terminal): terminal is TerminalInstance => Boolean(terminal)).map(terminal => (
                        <div className="wb-plain-terminal" key={terminal.id} onMouseDown={() => workspaceStore.setFocusedTerminal(terminal.id)}>
                          <TerminalPanel
                            terminalId={terminal.id}
                            isActive
                            agentPreset={terminal.agentPreset}
                            onClose={closePlainTerminal}
                          />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="wb-terminal-empty"><button className="wb-primary-button" onClick={() => createPlainTerminal(false)}><Terminal size={14} /> Create terminal</button></div>
                  )}
                </div>
              )}
              {bottomMode === 'problems' && (
                <div className="wb-problems-view">
                  <div className="wb-problems-toolbar"><span>{diagnosticsStatus}</span><button disabled={diagnosticsBusy} onClick={() => { void runWorkspaceDiagnostics() }}>{diagnosticsBusy ? 'Running…' : 'Run workspace checks'}</button></div>
                  {problems.length === 0
                    ? <div className="wb-empty-copy"><Check size={14} /> No diagnostics reported.</div>
                    : <div className="wb-problems-list">{problems.map((problem, index) => (
                      <button key={`${problem.path}:${problem.startLineNumber}:${problem.startColumn}:${index}`} onClick={() => openProblem(problem)}>
                        <Warning size={13} weight={problem.severity >= 8 ? 'fill' : 'regular'} />
                        <span>{problem.message}</span>
                        <small>{basename(problem.path)}:{problem.startLineNumber}:{problem.startColumn}{problem.source ? ` · ${problem.source}` : ''}</small>
                      </button>
                    ))}</div>}
                </div>
              )}
              {bottomMode === 'output' && <pre>{previewOutput || 'Start Preview to capture server output.'}</pre>}
              {bottomMode === 'activity' && (
                <div className="wb-activity-view">
                  <div className="wb-activity-toolbar">
                    <select value={observedSessionId || ''} onChange={event => { if (event.target.value) void observeClaudeSession(event.target.value) }}>
                      <option value="">Select a local Claude session…</option>
                      {claudeSessions.map(session => <option key={session.sdkSessionId} value={session.sdkSessionId}>{session.customTitle || session.preview || session.sdkSessionId}</option>)}
                    </select>
                    <button onClick={() => { void refreshClaudeSessions() }}><ArrowClockwise size={12} /> Refresh</button>
                    {observedSessionId && <button onClick={() => { void resumeClaudeSession(observedSessionId) }}><Play size={12} /> Resume in CLI</button>}
                  </div>
                  {observedUsage && (
                    <div className="wb-activity-metrics">
                      <span>{observedUsage.messageCount} records</span>
                      <span>{observedUsage.totalTokens.toLocaleString()} recorded tokens</span>
                      <span>{Math.round(observedUsage.durationMs / 1000)}s span</span>
                    </div>
                  )}
                  <div className="wb-observer-status">{observerStatus}</div>
                  {agentEvents.length > 500 && <div className="wb-observer-status">Showing the latest 500 of {agentEvents.length} events to keep the panel responsive.</div>}
                  <div className="wb-agent-timeline">
                    {agentEvents.slice(-500).map((event, index) => (
                      <article key={`${event.timestamp}:${event.type}:${index}`} className={`event-${event.type.replace('.', '-')}`}>
                        <i />
                        <div><strong>{agentEventTitle(event)}</strong>{agentEventDetail(event) && <p>{agentEventDetail(event)}</p>}</div>
                        <time>{new Date(event.timestamp).toLocaleTimeString()}</time>
                      </article>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
        )}
      </main>

      {showPayload && (
        <div className="wb-payload-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setShowPayload(false) }}>
          <section className="wb-payload-drawer" role="dialog" aria-label="Claude context payload">
            <header><div><p className="wb-eyebrow">WorkbenchContextPacketV1</p><h2>Review before sending</h2></div><button className="wb-icon-button" onClick={() => setShowPayload(false)}><X size={16} /></button></header>
            <div className="wb-payload-meta"><span>{Math.ceil(contextPayloadBytes / 1024)} KB</span><span>~{estimatedContextTokens.toLocaleString()} tokens</span><span>{stagedContextPaths.length} explicit paths</span><span>{visualPacket && includeVisualContext ? `${visualPacket.elements.length} elements` : 'No visual context'}</span></div>
            <div className="wb-redaction-note"><Check size={14} /> Visual, network, and runtime evidence is redacted before this view. Claude receives this exact packet plus the visible prompt and listed image paths.</div>
            <pre>{JSON.stringify(reviewedContextPayload, null, 2)}</pre>
          </section>
        </div>
      )}

      {selectedClaudeConfig && (
        <div className="wb-payload-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setSelectedClaudeConfig(null) }}>
          <section className="wb-payload-drawer wb-config-drawer" role="dialog" aria-label="Claude configuration preview">
            <header><div><p className="wb-eyebrow">{selectedClaudeConfig.scope} · {selectedClaudeConfig.kind}</p><h2>{selectedClaudeConfig.name}</h2></div><button className="wb-icon-button" onClick={() => setSelectedClaudeConfig(null)}><X size={16} /></button></header>
            <div className="wb-redaction-note"><Check size={14} /> {selectedClaudeConfig.summary}</div>
            <div className="wb-config-path">{selectedClaudeConfig.path}</div>
            <pre>{selectedClaudeConfig.redactedPreview || 'This file remains owned by the official Claude runtime and is intentionally not read by Workbench.'}</pre>
          </section>
        </div>
      )}

      {worktreeReviewOpen && worktreeStatus && (
        <div className="wb-payload-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setWorktreeReviewOpen(false) }}>
          <section className="wb-payload-drawer wb-worktree-drawer" role="dialog" aria-label="Isolated worktree review">
            <header><div><p className="wb-eyebrow">Safe parallel development</p><h2>Review isolated changes</h2></div><button className="wb-icon-button" onClick={() => setWorktreeReviewOpen(false)}><X size={16} /></button></header>
            <div className="wb-payload-meta"><span>{worktreeStatus.branchName}</span><span>{worktreeStatus.changedFiles.length} files</span><span>{worktreeStatus.merged ? 'Merged' : 'Unmerged'}</span></div>
            <div className="wb-worktree-review-actions">
              <button className="wb-primary-button" disabled={worktreeBusy || worktreeStatus.merged} onClick={() => { void commitAndMergeWorktree() }}>Commit & merge</button>
              <button className="wb-quiet-button danger" disabled={worktreeBusy} onClick={() => { void permanentlyDeleteWorktree() }}>Delete permanently</button>
              <button className="wb-quiet-button" disabled={worktreeBusy} onClick={() => { void refreshWorktree() }}><ArrowClockwise size={13} /> Refresh</button>
            </div>
            {worktreeStatus.untrackedFiles.length > 0 && <div className="wb-worktree-untracked"><Warning size={13} /> Untracked files are listed here and included when you commit: {worktreeStatus.untrackedFiles.join(', ')}</div>}
            <pre>{worktreeStatus.diff || (worktreeStatus.changedFiles.length ? `Changed files:\n${worktreeStatus.changedFiles.join('\n')}\n\nUntracked file contents are not displayed until committed.` : 'No changes relative to the source branch.')}</pre>
          </section>
        </div>
      )}

      {imagePreview && (
        <div className="wb-image-lightbox" onMouseDown={event => { if (event.target === event.currentTarget) setImagePreview(null) }}>
          <section role="dialog" aria-modal="true" aria-label={`Preview ${imagePreview.label}`}>
            <header><strong>{imagePreview.label}</strong><button className="wb-icon-button" aria-label="Close image preview" onClick={() => setImagePreview(null)}><X size={16} /></button></header>
            <img src={imagePreview.src} alt={imagePreview.label} />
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
