export const WORKBENCH_PROTOCOL_VERSION = '1.0.0' as const

export type WorkspaceBackendKind = 'local' | 'wsl'

export interface WorkspaceDescriptor {
  id: string
  rootPath: string
  backend: WorkspaceBackendKind
  wslDistribution?: string
}

export interface SourceLocation {
  path: string
  line: number
  column: number
  endLine?: number
}

export interface VisualRect {
  x: number
  y: number
  width: number
  height: number
}

export interface VisualAccessibility {
  role?: string
  name?: string
  contrastRatio?: number
  keyboardReachable?: boolean
  aria?: Record<string, string>
  issues: string[]
}

export interface VisualElementContext {
  id: string
  selector: string
  domExcerpt: string
  rect: VisualRect
  tagName: string
  xpath?: string
  attributes?: Record<string, string>
  innerText?: string
  componentName?: string
  componentHierarchy?: string[]
  propsSummary?: Record<string, unknown>
  source?: SourceLocation
  sourceSlice?: string
  classes: string[]
  computedStyles: Record<string, string>
  cssVariables: Record<string, string>
  stylesheetReferences: string[]
  accessibility: VisualAccessibility
  pseudoElements?: {
    before?: Record<string, string>
    after?: Record<string, string>
  }
  interactionState?: {
    hover?: boolean
    active?: boolean
    focus?: boolean
    focusWithin?: boolean
  }
  parent?: { tagName: string; attributes?: Record<string, string> }
  siblings?: { tagName: string }[]
  children?: { tagName: string }[]
  elementScreenshotPath?: string
}

export interface RuntimeConsoleIssue {
  level: 'error' | 'warning' | 'info'
  message: string
  source?: string
  line?: number
  timestamp: number
}

export interface RuntimeNetworkIssue {
  method: string
  url: string
  status?: number
  durationMs?: number
  error?: string
}

export interface VisualContextPacketV1 {
  version: typeof WORKBENCH_PROTOCOL_VERSION
  packetId: string
  workspace: WorkspaceDescriptor
  page: {
    url: string
    title?: string
    viewport: { width: number; height: number; deviceScaleFactor: number }
    screenshotPath?: string
  }
  elements: VisualElementContext[]
  /** Optional user annotation submitted from the in-preview mini composer. */
  prompt?: string
  runtime: {
    console: RuntimeConsoleIssue[]
    network: RuntimeNetworkIssue[]
  }
  capturedAt: number
  truncated: boolean
}

export interface AgentMessageAttachments {
  contextPackets: string[]
  images: string[]
  files: string[]
}

export type AgentEvent =
  | { version: typeof WORKBENCH_PROTOCOL_VERSION; type: 'session.started'; sessionId: string; timestamp: number }
  | { version: typeof WORKBENCH_PROTOCOL_VERSION; type: 'message'; sessionId: string; role: 'user' | 'assistant'; text: string; attachments?: AgentMessageAttachments; timestamp: number }
  | { version: typeof WORKBENCH_PROTOCOL_VERSION; type: 'tool.started' | 'tool.completed'; sessionId: string; toolId: string; name: string; summary?: string; timestamp: number }
  | { version: typeof WORKBENCH_PROTOCOL_VERSION; type: 'file.changed'; sessionId: string; path: string; operation: 'add' | 'modify' | 'delete' | 'rename'; timestamp: number }
  | { version: typeof WORKBENCH_PROTOCOL_VERSION; type: 'permission.requested'; sessionId: string; requestId: string; title: string; detail?: string; timestamp: number }
  | { version: typeof WORKBENCH_PROTOCOL_VERSION; type: 'context.updated'; sessionId: string; usedTokens: number; contextWindow: number; estimated: boolean; timestamp: number }
  | { version: typeof WORKBENCH_PROTOCOL_VERSION; type: 'context.compacted'; sessionId: string; timestamp: number }
  | { version: typeof WORKBENCH_PROTOCOL_VERSION; type: 'subagent.updated'; sessionId: string; subagentId: string; label: string; status: 'pending' | 'running' | 'completed' | 'failed'; timestamp: number }
  | { version: typeof WORKBENCH_PROTOCOL_VERSION; type: 'session.completed' | 'session.failed'; sessionId: string; message?: string; timestamp: number }

export interface AgentCapabilities {
  mode: 'native' | 'structured'
  available: boolean
  version?: string
  executablePath?: string
  structuredEvents: boolean
  permissions: boolean
  resume: boolean
  interrupt: boolean
  models: string[]
  effortLevels: string[]
  modelControl?: boolean
  effortControl?: boolean
  addDirectories?: boolean
  fastMode: 'available' | 'disabled' | 'unknown'
  reason?: string
}

export interface CheckpointFileRecord {
  path: string
  operation: 'add' | 'modify' | 'delete' | 'rename'
  beforeSha256?: string
  afterSha256?: string
  beforeMode?: number
  afterMode?: number
  backupPath?: string
  previousPath?: string
}

export interface CheckpointManifestV1 {
  version: typeof WORKBENCH_PROTOCOL_VERSION
  checkpointId: string
  workspaceId: string
  rootPath: string
  sessionId?: string
  createdAt: number
  completedAt?: number
  headCommit?: string
  indexTree?: string
  files: CheckpointFileRecord[]
  status: 'open' | 'accepted' | 'undone' | 'conflicted'
}

const SECRET_KEY_PATTERN = /(authorization|cookie|token|secret|password|passwd|api[-_]?key|credential)/i
const BEARER_PATTERN = /\b(?:bearer|basic)\s+[a-z0-9._~+\/-]+=*/gi
const SECRET_ASSIGNMENT_PATTERN = /\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|CREDENTIAL)[A-Z0-9_]*)\s*[:=]\s*([^\s,;]+)/gi

export function redactSensitiveText(value: string): string {
  return value
    .replace(BEARER_PATTERN, '[redacted authorization]')
    .replace(SECRET_ASSIGNMENT_PATTERN, '$1=[redacted]')
}

export function redactUnknown(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[truncated]'
  if (typeof value === 'string') return redactSensitiveText(value)
  if (Array.isArray(value)) return value.slice(0, 200).map(item => redactUnknown(item, depth + 1))
  if (!value || typeof value !== 'object') return value
  const output: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, 300)) {
    output[key] = SECRET_KEY_PATTERN.test(key) ? '[redacted]' : redactUnknown(entry, depth + 1)
  }
  return output
}

export function validateProtocolVersion(version: string): { compatible: boolean; message?: string } {
  const expectedMajor = WORKBENCH_PROTOCOL_VERSION.split('.')[0]
  const receivedMajor = String(version || '').split('.')[0]
  if (expectedMajor === receivedMajor) return { compatible: true }
  return {
    compatible: false,
    message: `Workbench protocol ${version || 'unknown'} is incompatible with ${WORKBENCH_PROTOCOL_VERSION}.`,
  }
}

export function sanitizeVisualPacket(packet: VisualContextPacketV1, maxBytes = 1_500_000): VisualContextPacketV1 {
  const cleaned = redactUnknown(packet) as VisualContextPacketV1
  const encoded = JSON.stringify(cleaned)
  if (encoded.length <= maxBytes) return cleaned
  return {
    ...cleaned,
    elements: cleaned.elements.map(element => ({
      ...element,
      domExcerpt: element.domExcerpt.slice(0, 8_000),
      sourceSlice: element.sourceSlice?.slice(0, 12_000),
      computedStyles: Object.fromEntries(Object.entries(element.computedStyles).slice(0, 120)),
      cssVariables: Object.fromEntries(Object.entries(element.cssVariables).slice(0, 80)),
    })).slice(0, 12),
    runtime: {
      console: cleaned.runtime.console.slice(-50),
      network: cleaned.runtime.network.slice(-50),
    },
    truncated: true,
  }
}
