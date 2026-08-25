/*
 * Transcript normalization, streaming-response deduplication, usage
 * reconstruction, and subagent linkage are adapted from claude-devtools at
 * commit 16cc3c87c1e4d0e08ee101fb52dad1b85dbbe48a.
 * Copyright (c) 2026 claude-devtools contributors. MIT licensed; see
 * THIRD_PARTY_NOTICES.md.
 */

import { WORKBENCH_PROTOCOL_VERSION, type AgentEvent, type AgentMessageAttachments } from '../../shared-protocol/src'

type JsonRecord = Record<string, unknown>

interface ParsedLine {
  raw: JsonRecord
  requestId?: string
  timestamp: number
}

export interface ClaudeTranscriptUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  totalTokens: number
  messageCount: number
  durationMs: number
  estimated: boolean
}

function record(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : null
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function timestampOf(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return Date.now()
}

function contentBlocks(value: unknown): JsonRecord[] {
  if (!Array.isArray(value)) return []
  return value.map(record).filter((item): item is JsonRecord => !!item)
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value
      .map(item => {
        const block = record(item)
        if (!block || (block.type && block.type !== 'text')) return ''
        return typeof block.text === 'string' ? block.text : textOf(block.content)
      })
      .filter(Boolean)
      .join('\n')
  }
  const item = record(value)
  if (!item) return ''
  if (typeof item.text === 'string') return item.text
  return textOf(item.content)
}

function visibleUserText(value: string): string {
  let text = value
    .replace(/<task-notification>[\s\S]*?<\/task-notification>/g, '')
    .replace(/<task-notification>[\s\S]*$/g, '')
    .trim()
  if (
    !text
    || text === '[Request interrupted by user for tool use]'
    || text.startsWith('<local-command-caveat>')
    || text.startsWith('<command-name>')
    || text.startsWith('<command-message>')
    || text.startsWith('<command-args>')
    || text.startsWith('<local-command-stdout>')
    || text.startsWith('<local-command-stderr>')
  ) return ''

  // Workbench adds machine-readable context before the visible prompt so the
  // official CLI can read attachments and project state. Keep those paths and
  // summaries out of the app-style transcript; the UI renders them as compact,
  // removable attachment cards instead.
  const lines = text.split(/\r?\n/)
  while (lines.length && /^(?:Context packet|Visual evidence|File attachment):\s+@/.test(lines[0].trim())) lines.shift()
  while (lines.length && !lines[0].trim()) lines.shift()
  while (lines.length && (
    /^(?:Active file|Selected range|Explicit context|Current workspace changes):\s+/.test(lines[0].trim())
    || /^\d+ rendered elements? attached in a redacted Workbench context packet\.$/.test(lines[0].trim())
  )) lines.shift()
  while (lines.length && !lines[0].trim()) lines.shift()
  text = lines.join('\n').trim()
  return text
}

function userAttachments(value: string): AgentMessageAttachments | undefined {
  const attachments: AgentMessageAttachments = { contextPackets: [], images: [], files: [] }
  for (const line of value.split(/\r?\n/)) {
    const match = line.trim().match(/^(Context packet|Visual evidence|File attachment):\s+@(.+)$/)
    if (!match) {
      if (line.trim()) break
      continue
    }
    if (match[1] === 'Context packet') attachments.contextPackets.push(match[2])
    else if (match[1] === 'Visual evidence') attachments.images.push(match[2])
    else attachments.files.push(match[2])
  }
  return attachments.contextPackets.length || attachments.images.length || attachments.files.length ? attachments : undefined
}

function parseLine(line: string): ParsedLine | null {
  if (!line.trim()) return null
  try {
    const raw = record(JSON.parse(line))
    if (!raw) return null
    const message = record(raw.message)
    return {
      raw,
      requestId: typeof raw.requestId === 'string'
        ? raw.requestId
        : typeof message?.requestId === 'string' ? message.requestId : undefined,
      timestamp: timestampOf(raw.timestamp),
    }
  } catch {
    return null
  }
}

function deduplicateStreaming(lines: ParsedLine[]): ParsedLine[] {
  const finalIndex = new Map<string, number>()
  lines.forEach((line, index) => {
    if (line.requestId && line.raw.type === 'assistant') finalIndex.set(line.requestId, index)
  })
  return lines.filter((line, index) => !line.requestId || line.raw.type !== 'assistant' || finalIndex.get(line.requestId) === index)
}

function usageOf(line: ParsedLine): JsonRecord | null {
  const message = record(line.raw.message)
  return record(message?.usage) || record(line.raw.usage)
}

export function calculateClaudeTranscriptUsage(content: string): ClaudeTranscriptUsage {
  const lines = deduplicateStreaming(content.split(/\r?\n/).map(parseLine).filter((line): line is ParsedLine => !!line))
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheCreationTokens = 0
  let first = 0
  let last = 0
  for (const line of lines) {
    const usage = usageOf(line)
    if (usage) {
      inputTokens += finiteNumber(usage.input_tokens)
      outputTokens += finiteNumber(usage.output_tokens)
      cacheReadTokens += finiteNumber(usage.cache_read_input_tokens)
      cacheCreationTokens += finiteNumber(usage.cache_creation_input_tokens)
    }
    first = first === 0 ? line.timestamp : Math.min(first, line.timestamp)
    last = Math.max(last, line.timestamp)
  }
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens,
    messageCount: lines.length,
    durationMs: first && last ? Math.max(0, last - first) : 0,
    estimated: false,
  }
}

function sessionIdOf(raw: JsonRecord, fallbackSessionId: string): string {
  return typeof raw.sessionId === 'string' ? raw.sessionId
    : typeof raw.session_id === 'string' ? raw.session_id
      : fallbackSessionId
}

function toolEvents(
  raw: JsonRecord,
  sessionId: string,
  timestamp: number,
  knownTools: Map<string, string>,
): AgentEvent[] {
  const message = record(raw.message)
  const blocks = contentBlocks(message?.content ?? raw.content)
  const topLevel = raw.type === 'tool_use' || raw.type === 'tool_result' ? [raw] : []
  const events: AgentEvent[] = []
  for (const block of [...topLevel, ...blocks]) {
    const type = String(block.type || '')
    if (type === 'tool_use') {
      const toolId = String(block.id || `${timestamp}-${events.length}`)
      const name = String(block.name || 'Tool')
      knownTools.set(toolId, name)
      const input = record(block.input)
      events.push({
        version: WORKBENCH_PROTOCOL_VERSION,
        type: 'tool.started',
        sessionId,
        toolId,
        name,
        summary: textOf(block.content).slice(0, 500) || (input ? JSON.stringify(input).slice(0, 500) : undefined),
        timestamp,
      })
      const path = input && (input.file_path ?? input.path)
      if (typeof path === 'string' && /^(Edit|Write|NotebookEdit)$/i.test(name)) {
        events.push({
          version: WORKBENCH_PROTOCOL_VERSION,
          type: 'file.changed',
          sessionId,
          path,
          operation: /^Write$/i.test(name) ? 'add' : 'modify',
          timestamp,
        })
      }
      if (/^(Task|Agent)$/i.test(name)) {
        const label = input && typeof (input.description ?? input.prompt) === 'string'
          ? String(input.description ?? input.prompt).slice(0, 160)
          : name
        events.push({
          version: WORKBENCH_PROTOCOL_VERSION,
          type: 'subagent.updated',
          sessionId,
          subagentId: toolId,
          label,
          status: 'running',
          timestamp,
        })
      }
    }
    if (type === 'tool_result') {
      const toolId = String(block.tool_use_id || block.id || `${timestamp}-${events.length}`)
      const name = knownTools.get(toolId) || String(block.name || 'Tool')
      events.push({
        version: WORKBENCH_PROTOCOL_VERSION,
        type: 'tool.completed',
        sessionId,
        toolId,
        name,
        summary: textOf(block.content).slice(0, 500) || undefined,
        timestamp,
      })
      if (/^(Task|Agent)$/i.test(name)) {
        events.push({
          version: WORKBENCH_PROTOCOL_VERSION,
          type: 'subagent.updated',
          sessionId,
          subagentId: toolId,
          label: name,
          status: block.is_error === true ? 'failed' : 'completed',
          timestamp,
        })
      }
    }
  }
  return events
}

function eventsForLine(line: ParsedLine, fallbackSessionId: string, knownTools: Map<string, string>): AgentEvent[] {
  const { raw, timestamp } = line
  const sessionId = sessionIdOf(raw, fallbackSessionId)
  const type = String(raw.type || '')
  const message = record(raw.message)
  const events: AgentEvent[] = []
  if ((type === 'user' || type === 'assistant') && message) {
    const rawText = textOf(message.content)
    const text = type === 'user' ? visibleUserText(rawText) : rawText
    if (text) events.push({
      version: WORKBENCH_PROTOCOL_VERSION,
      type: 'message',
      sessionId,
      role: type,
      text,
      attachments: type === 'user' ? userAttachments(rawText) : undefined,
      timestamp,
    })
  }
  events.push(...toolEvents(raw, sessionId, timestamp, knownTools))
  const usage = usageOf(line)
  const contextWindow = finiteNumber(message?.context_window ?? raw.contextWindow ?? raw.context_window)
  if (usage && contextWindow > 0) {
    events.push({
      version: WORKBENCH_PROTOCOL_VERSION,
      type: 'context.updated',
      sessionId,
      usedTokens: finiteNumber(usage.input_tokens) + finiteNumber(usage.cache_read_input_tokens) + finiteNumber(usage.cache_creation_input_tokens),
      contextWindow,
      estimated: false,
      timestamp,
    })
  }
  if (raw.isCompactSummary === true) {
    events.push({ version: WORKBENCH_PROTOCOL_VERSION, type: 'context.compacted', sessionId, timestamp })
  }
  const agentId = typeof raw.agentId === 'string' ? raw.agentId : undefined
  if (agentId && raw.isSidechain === true) {
    events.push({
      version: WORKBENCH_PROTOCOL_VERSION,
      type: 'subagent.updated',
      sessionId,
      subagentId: agentId,
      label: agentId,
      status: 'running',
      timestamp,
    })
  }
  return events
}

export function parseClaudeTranscriptLine(line: string, fallbackSessionId: string): AgentEvent[] {
  const parsed = parseLine(line)
  return parsed ? eventsForLine(parsed, fallbackSessionId, new Map()) : []
}

export function parseClaudeTranscript(content: string, fallbackSessionId: string): AgentEvent[] {
  const lines = deduplicateStreaming(content.split(/\r?\n/).map(parseLine).filter((line): line is ParsedLine => !!line))
  const knownTools = new Map<string, string>()
  return lines.flatMap(line => eventsForLine(line, fallbackSessionId, knownTools))
}
