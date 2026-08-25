import {
  WORKBENCH_PROTOCOL_VERSION,
  sanitizeVisualPacket,
  type RuntimeConsoleIssue,
  type VisualContextPacketV1,
  type VisualElementContext,
  type WorkspaceDescriptor,
} from '../../shared-protocol/src'
import {
  componentAncestors,
  getFiberForElement,
  resolveComponentName,
  resolveFiberSource,
  type FiberLike,
} from './react-fiber-source'
import { stagewiseElementContext } from './stagewise-element-context'

export interface VisualPickerOptions {
  workspace: WorkspaceDescriptor
  multiSelect?: boolean
  onSelection(packet: VisualContextPacketV1): void
  onCancel?(): void
}

export interface VisualPickerHandle {
  stop(): void
  clear(): void
  selectedCount(): number
}

const STYLE_PROPERTIES = [
  'display', 'position', 'width', 'height', 'margin', 'padding', 'gap',
  'align-items', 'justify-content', 'grid-template-columns', 'flex-direction',
  'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing',
  'color', 'background-color', 'border', 'border-radius', 'box-shadow',
  'opacity', 'overflow', 'z-index',
]

function identifier(): string {
  return globalThis.crypto?.randomUUID?.() || `visual-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function sourceFromFiber(fiber: FiberLike | null): VisualElementContext['source'] {
  for (const current of componentAncestors(fiber, 30)) {
    const source = resolveFiberSource(current)
    if (source) {
      return {
        path: source.fileName,
        line: source.lineNumber,
        column: source.columnNumber || 1,
      }
    }
  }
  return undefined
}

function hierarchyFromFiber(fiber: FiberLike | null): string[] {
  const names: string[] = []
  for (const current of componentAncestors(fiber)) {
    const name = resolveComponentName(current)
    if (name && !/^[a-z][a-z0-9-]*$/.test(name) && names[names.length - 1] !== name) names.push(name)
  }
  return names
}

function safeProps(fiber: FiberLike | null): Record<string, unknown> | undefined {
  const props = fiber?.memoizedProps
  if (!props || typeof props !== 'object') return undefined
  const output: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(props as Record<string, unknown>).slice(0, 40)) {
    if (/children|password|token|secret|authorization|cookie/i.test(key)) continue
    if (['string', 'number', 'boolean'].includes(typeof value) || value == null) output[key] = value
    else if (Array.isArray(value)) output[key] = `[array:${value.length}]`
    else if (typeof value === 'function') output[key] = '[function]'
    else output[key] = '[object]'
  }
  return output
}

function selectorFor(element: Element): string {
  if (element.id) return `#${CSS.escape(element.id)}`
  const parts: string[] = []
  let current: Element | null = element
  while (current && current !== document.documentElement && parts.length < 6) {
    let part = current.tagName.toLowerCase()
    const stableClass = [...current.classList].find(name => !/[0-9a-f]{8,}/i.test(name))
    if (stableClass) part += `.${CSS.escape(stableClass)}`
    const parent = current.parentElement
    if (parent) {
      const same = [...parent.children].filter(child => child.tagName === current!.tagName)
      if (same.length > 1) part += `:nth-of-type(${same.indexOf(current) + 1})`
    }
    parts.unshift(part)
    current = parent
  }
  return parts.join(' > ')
}

function domExcerpt(element: Element): string {
  const clone = element.cloneNode(true) as Element
  const formNodes = [
    ...(clone.matches('input,textarea,select') ? [clone] : []),
    ...clone.querySelectorAll('input,textarea,select'),
  ]
  formNodes.forEach(node => {
    node.removeAttribute('value')
    if ('textContent' in node) node.textContent = ''
  })
  clone.querySelectorAll('script,style').forEach(node => node.remove())
  return clone.outerHTML.slice(0, 16_000)
}

function accessibilityFor(element: Element): VisualElementContext['accessibility'] {
  const html = element as HTMLElement
  const role = element.getAttribute('role') || undefined
  const name = element.getAttribute('aria-label') || element.getAttribute('title') || html.innerText?.trim().slice(0, 180) || undefined
  const keyboardReachable = html.tabIndex >= 0 || /^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(element.tagName)
  const clickInteractive = typeof html.onclick === 'function' || getComputedStyle(element).cursor === 'pointer'
  const issues: string[] = []
  if (/^(BUTTON|A|INPUT)$/.test(element.tagName) && !name) issues.push('Interactive element has no accessible name.')
  if ((role === 'button' || element.tagName === 'BUTTON') && !keyboardReachable) issues.push('Button is not keyboard reachable.')
  if (element.tagName === 'IMG' && !element.getAttribute('alt')) issues.push('Image has no alt text.')
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(element.tagName)) {
    const control = element as HTMLInputElement
    if (!element.getAttribute('aria-label') && !control.labels?.length) issues.push('Form control has no associated label.')
  }
  if (clickInteractive && !keyboardReachable && !role) issues.push('Clickable element has no keyboard access or interactive role.')
  const parseRgb = (raw: string): [number, number, number] | null => {
    const match = /rgba?\((\d+(?:\.\d+)?)[, ]+(\d+(?:\.\d+)?)[, ]+(\d+(?:\.\d+)?)/.exec(raw)
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
  }
  const luminance = (rgb: [number, number, number]) => {
    const [red, green, blue] = rgb.map(value => {
      const normalized = value / 255
      return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue
  }
  const style = getComputedStyle(element)
  const foreground = parseRgb(style.color)
  let backgroundElement: Element | null = element
  let background: [number, number, number] | null = null
  while (backgroundElement && !background) {
    const candidate = getComputedStyle(backgroundElement).backgroundColor
    if (candidate && candidate !== 'transparent' && !/^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(candidate)) background = parseRgb(candidate)
    backgroundElement = backgroundElement.parentElement
  }
  const contrastRatio = foreground && background
    ? (Math.max(luminance(foreground), luminance(background)) + 0.05) / (Math.min(luminance(foreground), luminance(background)) + 0.05)
    : undefined
  if (contrastRatio && html.innerText?.trim()) {
    const size = Number.parseFloat(style.fontSize)
    const large = size >= 24 || (size >= 18.66 && Number.parseInt(style.fontWeight, 10) >= 700)
    if (contrastRatio < (large ? 3 : 4.5)) issues.push('Text contrast is below WCAG AA.')
  }
  const aria = Object.fromEntries([...element.attributes]
    .filter(attribute => attribute.name.startsWith('aria-'))
    .slice(0, 30)
    .map(attribute => [attribute.name, attribute.value]))
  return { role, name, contrastRatio, keyboardReachable, aria, issues }
}

export function describeElement(element: Element): VisualElementContext {
  const rect = element.getBoundingClientRect()
  const computed = getComputedStyle(element)
  const computedStyles = Object.fromEntries(STYLE_PROPERTIES.map(property => [property, computed.getPropertyValue(property)]))
  const cssVariables: Record<string, string> = {}
  for (let index = 0; index < computed.length && Object.keys(cssVariables).length < 80; index += 1) {
    const property = computed[index]
    if (property.startsWith('--')) cssVariables[property] = computed.getPropertyValue(property).trim()
  }
  const fiber = getFiberForElement(element)
  const hierarchy = hierarchyFromFiber(fiber)
  return {
    id: identifier(),
    selector: selectorFor(element),
    domExcerpt: domExcerpt(element),
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    tagName: element.tagName.toLowerCase(),
    ...stagewiseElementContext(element),
    componentName: hierarchy[0],
    componentHierarchy: hierarchy.length ? hierarchy : undefined,
    propsSummary: safeProps(fiber),
    source: sourceFromFiber(fiber),
    classes: [...element.classList].slice(0, 80),
    computedStyles,
    cssVariables,
    stylesheetReferences: [...document.styleSheets].map(sheet => sheet.href).filter((href): href is string => !!href).slice(0, 30),
    accessibility: accessibilityFor(element),
  }
}

export function createVisualContextPacket(
  workspace: WorkspaceDescriptor,
  elements: Element[],
  consoleIssues: RuntimeConsoleIssue[] = [],
): VisualContextPacketV1 {
  return sanitizeVisualPacket({
    version: WORKBENCH_PROTOCOL_VERSION,
    packetId: identifier(),
    workspace,
    page: {
      url: window.location.href,
      title: document.title,
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        deviceScaleFactor: window.devicePixelRatio || 1,
      },
    },
    elements: elements.map(describeElement),
    runtime: { console: consoleIssues, network: [] },
    capturedAt: Date.now(),
    truncated: false,
  })
}

export function startVisualPicker(options: VisualPickerOptions): VisualPickerHandle {
  const overlay = document.createElement('div')
  overlay.setAttribute('data-claude-workbench-picker', '')
  Object.assign(overlay.style, {
    position: 'fixed', top: '0', left: '0', pointerEvents: 'none', border: '0',
    outline: '2px dashed #60a5fa', outlineOffset: '-2px', background: 'rgba(59,130,246,.18)',
    zIndex: '2147483646', display: 'none', boxSizing: 'border-box',
    transition: 'transform 140ms cubic-bezier(.2,.8,.2,1), width 140ms cubic-bezier(.2,.8,.2,1), height 140ms cubic-bezier(.2,.8,.2,1)',
  })
  document.documentElement.appendChild(overlay)
  const selected: Element[] = []
  let hovered: Element | null = null

  const move = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null
    if (!target || target === overlay || target.closest('[data-claude-workbench-picker]')) return
    hovered = target
    const rect = target.getBoundingClientRect()
    overlay.style.display = 'block'
    overlay.style.transform = `translate3d(${rect.x}px,${rect.y}px,0)`
    overlay.style.width = `${rect.width}px`
    overlay.style.height = `${rect.height}px`
  }
  const click = (event: MouseEvent) => {
    if (!hovered) return
    event.preventDefault()
    event.stopPropagation()
    if (!(options.multiSelect && event.shiftKey)) selected.splice(0)
    if (!selected.includes(hovered)) selected.push(hovered)
    options.onSelection(createVisualContextPacket(options.workspace, selected))
  }
  const key = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    options.onCancel?.()
    stop()
  }
  const stop = () => {
    document.removeEventListener('mousemove', move, true)
    document.removeEventListener('click', click, true)
    document.removeEventListener('keydown', key, true)
    overlay.remove()
  }
  document.addEventListener('mousemove', move, true)
  document.addEventListener('click', click, true)
  document.addEventListener('keydown', key, true)
  return {
    stop,
    clear: () => selected.splice(0),
    selectedCount: () => selected.length,
  }
}
