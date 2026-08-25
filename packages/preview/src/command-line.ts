/**
 * Split a user-visible preview command into an executable and literal argument
 * array. Quotes group whitespace; no shell interpolation is performed.
 * Backslashes remain Windows path separators unless they escape a quote or a
 * second backslash inside a double-quoted token.
 */
export function splitPreviewCommandLine(value: string): string[] {
  const parts: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  const input = value.trim()

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]
    if (char === '\\') {
      const next = input[index + 1]
      if (quote === '"' && (next === '"' || next === '\\')) {
        current += next
        index += 1
      } else {
        current += char
      }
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

  if (quote) throw new Error('Preview command contains an unmatched quote.')
  if (current) parts.push(current)
  return parts
}

export interface PreviewLaunchCommand {
  command: string
  args: string[]
}

/**
 * Node's Windows package-manager entry points are .cmd shims, which cannot be
 * spawned directly by ConPTY. Route only those known shims through cmd.exe;
 * native executables still launch directly without shell interpolation.
 */
export function normalizePreviewLaunchCommand(
  command: string,
  args: string[],
  isWindows: boolean,
): PreviewLaunchCommand {
  if (!isWindows) return { command, args }
  const executable = command.replace(/\\/g, '/').split('/').pop()?.toLowerCase() || ''
  if (!/^(?:corepack|npm|npx|pnpm|yarn)(?:\.cmd)?$/.test(executable)) return { command, args }
  return { command: 'cmd.exe', args: ['/D', '/C', command, ...args] }
}

/** cmd.exe cannot use Windows' extended-length local path form as its cwd. */
export function normalizePreviewLaunchCwd(cwd: string, launch: PreviewLaunchCommand, isWindows: boolean): string {
  if (!isWindows || launch.command.toLowerCase() !== 'cmd.exe') return cwd
  return /^\\\\\?\\[a-z]:\\/i.test(cwd) ? cwd.slice(4) : cwd
}
