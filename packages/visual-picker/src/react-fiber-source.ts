/*
 * Adapted from agent-devtools React fiber resolution at commit
 * 21ba69e413a36f30dc4bacf18ba7204cd02ab228.
 * Copyright (c) 2026 Seungwoo Lee. MIT licensed; see THIRD_PARTY_NOTICES.md.
 */

export interface FiberSourceLocation {
  fileName: string
  lineNumber: number
  columnNumber?: number
}

export interface FiberLike {
  type?: unknown
  elementType?: unknown
  memoizedProps?: unknown
  return?: FiberLike | null
  _debugSource?: FiberSourceLocation | null
  _debugStack?: { stack?: unknown } | null
  _debugOwner?: FiberLike | null
}

function nameFromType(type: unknown): string | undefined {
  if (typeof type === 'string') return type
  if (typeof type === 'function') {
    const candidate = type as Function & { displayName?: string }
    return candidate.displayName?.trim() || candidate.name?.trim() || undefined
  }
  if (type && typeof type === 'object') {
    const wrapper = type as { displayName?: unknown; type?: unknown; render?: unknown }
    if (typeof wrapper.displayName === 'string' && wrapper.displayName.trim()) return wrapper.displayName.trim()
    return nameFromType(wrapper.type) || nameFromType(wrapper.render)
  }
  return undefined
}

export function resolveComponentName(fiber: FiberLike): string | undefined {
  return nameFromType(fiber.type) || nameFromType(fiber.elementType)
}

export function getFiberForElement(target: object | null | undefined): FiberLike | null {
  if (!target) return null
  const owner = target as Record<string, unknown>
  for (const key of Object.keys(owner)) {
    if (!key.startsWith('__reactFiber$') && !key.startsWith('__reactInternalInstance$')) continue
    const value = owner[key]
    if (value && typeof value === 'object') return value as FiberLike
  }
  return null
}

function normalizeSource(raw: unknown): FiberSourceLocation | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const source = raw as { fileName?: unknown; lineNumber?: unknown; columnNumber?: unknown }
  if (typeof source.fileName !== 'string' || !source.fileName.trim()) return undefined
  if (typeof source.lineNumber !== 'number' || !Number.isFinite(source.lineNumber)) return undefined
  return {
    fileName: source.fileName,
    lineNumber: source.lineNumber,
    ...(typeof source.columnNumber === 'number' && Number.isFinite(source.columnNumber)
      ? { columnNumber: source.columnNumber }
      : {}),
  }
}

function normalizeFramePath(raw: string): string {
  const value = raw.trim()
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      const path = decodeURIComponent(url.pathname).replace(/^\/+/, '')
      return path.startsWith('@fs/') ? path.slice('@fs'.length) : path
    } catch {
      return ''
    }
  }
  if (/^file:\/\//i.test(value)) {
    try {
      return decodeURIComponent(new URL(value).pathname)
    } catch {
      return ''
    }
  }
  return value.replace(/[?#].*$/, '')
}

function isReactInternalFrame(path: string): boolean {
  return !path
    || path.includes('react_jsx-runtime')
    || path.includes('react_jsx-dev-runtime')
    || path.includes('react/jsx-runtime')
    || path.includes('react/jsx-dev-runtime')
    || path.includes('react-dom/')
    || /(?:^|[/\\])\.vite[/\\]deps[/\\]react[._-]/.test(path)
    || /(?:^|[/\\])react[/\\](?:cjs[/\\])?react\./.test(path)
}

function parseDebugStack(stackHolder: FiberLike['_debugStack']): FiberSourceLocation | undefined {
  const stack = stackHolder && typeof stackHolder.stack === 'string' ? stackHolder.stack : ''
  for (const line of stack.split('\n')) {
    const match = /\bat\s+.+?\s+\((.+):(\d+):(\d+)\)\s*$/.exec(line)
      || /\bat\s+(.+):(\d+):(\d+)\s*$/.exec(line)
    if (!match) continue
    const fileName = normalizeFramePath(match[1] || '')
    if (isReactInternalFrame(fileName)) continue
    const lineNumber = Number.parseInt(match[2] || '', 10)
    const columnNumber = Number.parseInt(match[3] || '', 10)
    if (!fileName || !Number.isFinite(lineNumber)) continue
    return { fileName, lineNumber, ...(Number.isFinite(columnNumber) ? { columnNumber } : {}) }
  }
  return undefined
}

export function resolveFiberSource(fiber: FiberLike | null | undefined): FiberSourceLocation | undefined {
  if (!fiber) return undefined
  return normalizeSource(fiber._debugSource)
    || parseDebugStack(fiber._debugStack)
    || normalizeSource((fiber.memoizedProps as { __source?: unknown } | null)?.__source)
}

export function componentAncestors(fiber: FiberLike | null, maxDepth = 20): FiberLike[] {
  const output: FiberLike[] = []
  const seen = new WeakSet<object>()
  let current: FiberLike | null | undefined = fiber
  while (current && output.length < maxDepth) {
    if (seen.has(current)) break
    seen.add(current)
    const type = current.type ?? current.elementType
    if (typeof type === 'function' || (type && typeof type === 'object')) output.push(current)
    current = current.return || current._debugOwner || null
  }
  return output
}
