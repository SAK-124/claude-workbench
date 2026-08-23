import { WORKBENCH_PROTOCOL_VERSION, type AgentEvent } from '../../shared-protocol/src'

type JsonRecord = Record<string, unknown>

function record(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : null
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join('\n')
  const item = record(value)
  if (!item) return ''
  if (typeof item.text === 'string') return item.text
  return textOf(item.content)
}

export function parseClaudeTranscriptLine(line: string, fallbackSessionId: string): AgentEvent[] {
  let parsed: JsonRecord
  try {
    const value = JSON.parse(line) as unknown
    const next = record(value)
    if (!next) return []
    parsed = next
  } catch {
    return []
  }
  const timestamp = typeof parsed.timestamp === 'number' ? parsed.timestamp : Date.now()
  const sessionId = typeof parsed.sessionId === 'string' ? parsed.sessionId : fallbackSessionId
  const type = String(parsed.type || '')
  const message = record(parsed.message)
  if ((type === 'user' || type === 'assistant') && message) {
    const text = textOf(message.content)
    return text ? [{ version: WORKBENCH_PROTOCOL_VERSION, type: 'message', sessionId, role: type, text, timestamp }] : []
  }
  if (type === 'tool_use' || type === 'tool_result') {
    const toolId = String(parsed.id || parsed.tool_use_id || `${timestamp}`)
    const name = String(parsed.name || 'Tool')
    return [{
      version: WORKBENCH_PROTOCOL_VERSION,
      type: type === 'tool_use' ? 'tool.started' : 'tool.completed',
      sessionId,
      toolId,
      name,
      summary: textOf(parsed.content).slice(0, 500) || undefined,
      timestamp,
    }]
  }
  return []
}

export function parseClaudeTranscript(content: string, fallbackSessionId: string): AgentEvent[] {
  return content.split(/\r?\n/).flatMap(line => line.trim() ? parseClaudeTranscriptLine(line, fallbackSessionId) : [])
}
