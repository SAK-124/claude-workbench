/*
 * Element serialization and persistent-selection overlay concepts are adapted
 * from Stagewise commit 18ac8a27b18c5de4e2d76d03b515cf10186631ca.
 * Copyright (c) Stagewise contributors. AGPL-3.0; see THIRD_PARTY_NOTICES.md.
 */

const SECRET = /(authorization|cookie|token|secret|password|passwd|api[-_]?key|credential)/i

function safeAttributes(element: Element): Record<string, string> {
  return Object.fromEntries([...element.attributes].slice(0, 80).map(attribute => [
    attribute.name,
    SECRET.test(attribute.name) || /^(value|srcdoc)$/i.test(attribute.name) ? '[redacted]' : attribute.value.slice(0, 2_000),
  ]))
}

export function xpathFor(element: Element): string {
  if (element.id) return `//*[@id=${JSON.stringify(element.id)}]`
  const parts: string[] = []
  let current: Element | null = element
  while (current && current.nodeType === Node.ELEMENT_NODE && parts.length < 16) {
    const parent = current.parentElement
    const tag = current.tagName.toLowerCase()
    if (!parent) {
      parts.unshift(tag)
      break
    }
    const peers = [...parent.children].filter(child => child.tagName === current!.tagName)
    parts.unshift(peers.length > 1 ? `${tag}[${peers.indexOf(current) + 1}]` : tag)
    current = parent
  }
  return `/${parts.join('/')}`
}

function pseudoStyles(element: Element, pseudo: '::before' | '::after'): Record<string, string> | undefined {
  const computed = getComputedStyle(element, pseudo)
  const content = computed.getPropertyValue('content')
  if (!content || content === 'none' || content === 'normal') return undefined
  return Object.fromEntries([
    'content', 'display', 'position', 'width', 'height', 'color', 'background-color',
    'border', 'border-radius', 'font-family', 'font-size',
  ].map(property => [property, computed.getPropertyValue(property)]))
}

function matches(element: Element, selector: string): boolean {
  try {
    return element.matches(selector)
  } catch {
    return false
  }
}

export function stagewiseElementContext(element: Element) {
  const parent = element.parentElement
  return {
    xpath: xpathFor(element),
    attributes: safeAttributes(element),
    innerText: (element as HTMLElement).innerText?.trim().slice(0, 4_000) || undefined,
    pseudoElements: {
      before: pseudoStyles(element, '::before'),
      after: pseudoStyles(element, '::after'),
    },
    interactionState: {
      hover: matches(element, ':hover'),
      active: matches(element, ':active'),
      focus: matches(element, ':focus'),
      focusWithin: matches(element, ':focus-within'),
    },
    parent: parent ? { tagName: parent.tagName.toLowerCase(), attributes: safeAttributes(parent) } : undefined,
    siblings: parent
      ? [...parent.children].filter(child => child !== element).slice(0, 20).map(child => ({ tagName: child.tagName.toLowerCase() }))
      : undefined,
    children: [...element.children].slice(0, 30).map(child => ({ tagName: child.tagName.toLowerCase() })),
  }
}
