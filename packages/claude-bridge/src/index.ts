import type { AgentCapabilities, AgentEvent } from '../../shared-protocol/src'

export type AgentMode = 'native' | 'structured'
export type PermissionDecision = 'allow-once' | 'allow-category' | 'deny'

export interface AgentSessionOptions {
  sessionId: string
  cwd: string
  resumeSessionId?: string
  model?: string
  effort?: string
  permissionMode?: string
  additionalDirectories?: string[]
}

export interface AgentPrompt {
  text: string
  imagePaths?: string[]
  filePaths?: string[]
  contextPacketPaths?: string[]
}

export interface AgentBridge {
  readonly mode: AgentMode
  probe(): Promise<AgentCapabilities>
  start(options: AgentSessionOptions): Promise<void>
  resume(options: AgentSessionOptions): Promise<void>
  send(sessionId: string, prompt: AgentPrompt): Promise<void>
  interrupt(sessionId: string): Promise<void>
  respondToPermission(sessionId: string, requestId: string, decision: PermissionDecision): Promise<void>
  setMode(sessionId: string, options: { model?: string; effort?: string; permissionMode?: string; fast?: boolean }): Promise<void>
  stop(sessionId: string): Promise<void>
  subscribe(listener: (event: AgentEvent) => void): () => void
}

export function chooseAgentMode(
  nativeCapabilities: AgentCapabilities,
  structuredCapabilities: AgentCapabilities | null,
  structuredApproved: boolean,
): AgentMode {
  if (structuredApproved && structuredCapabilities?.available && structuredCapabilities.structuredEvents) {
    return 'structured'
  }
  if (nativeCapabilities.available) return 'native'
  return structuredCapabilities?.available ? 'structured' : 'native'
}

export function prepareNativePrompt(prompt: AgentPrompt): string {
  const references = [
    ...(prompt.contextPacketPaths || []).map(path => `Context packet: @${path}`),
    ...(prompt.imagePaths || []).map(path => `Visual evidence: @${path}`),
    ...(prompt.filePaths || []).map(path => `File attachment: @${path}`),
  ]
  return [references.join('\n'), prompt.text.trim()].filter(Boolean).join('\n\n')
}
