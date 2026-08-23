export interface ProjectFileReader {
  readFile(path: string): Promise<{ content?: string; error?: string }>
  readdir(path: string): Promise<{ name: string; path: string; isDirectory: boolean }[]>
}

export interface ProjectIntelligence {
  framework: string
  language: string
  packageManager: 'pnpm' | 'npm' | 'yarn' | 'bun' | 'unknown'
  styling: string[]
  tests: string[]
  devCommand?: { command: string; args: string[]; display: string }
  buildCommand?: string
  defaultUrl: string
  isMonorepo: boolean
  evidence: string[]
}

function joinPath(root: string, name: string): string {
  const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  return `${root.replace(/[\\/]+$/, '')}${separator}${name}`
}

function hasDependency(pkg: Record<string, unknown>, name: string): boolean {
  const groups = ['dependencies', 'devDependencies', 'peerDependencies']
  return groups.some(group => {
    const entries = pkg[group]
    return !!entries && typeof entries === 'object' && name in (entries as Record<string, unknown>)
  })
}

function commandFor(manager: ProjectIntelligence['packageManager'], script: string): { command: string; args: string[]; display: string } {
  if (manager === 'npm') return { command: 'npm', args: ['run', script], display: `npm run ${script}` }
  if (manager === 'yarn') return { command: 'yarn', args: [script], display: `yarn ${script}` }
  if (manager === 'bun') return { command: 'bun', args: ['run', script], display: `bun run ${script}` }
  return { command: 'pnpm', args: [script], display: `pnpm ${script}` }
}

export async function detectProject(reader: ProjectFileReader, root: string): Promise<ProjectIntelligence> {
  const entries = await reader.readdir(root)
  const names = new Set(entries.map(entry => entry.name))
  const evidence: string[] = []
  let pkg: Record<string, unknown> = {}
  const packageResult = await reader.readFile(joinPath(root, 'package.json'))
  if (packageResult.content) {
    try {
      pkg = JSON.parse(packageResult.content) as Record<string, unknown>
      evidence.push('package.json')
    } catch {
      evidence.push('invalid package.json')
    }
  }

  const manager: ProjectIntelligence['packageManager'] = names.has('pnpm-lock.yaml')
    ? 'pnpm'
    : names.has('yarn.lock')
      ? 'yarn'
      : names.has('bun.lock') || names.has('bun.lockb')
        ? 'bun'
        : names.has('package-lock.json')
          ? 'npm'
          : 'unknown'

  let framework = 'Unknown'
  if (hasDependency(pkg, 'next') || [...names].some(name => /^next\.config\./.test(name))) framework = 'Next.js'
  else if (hasDependency(pkg, 'nuxt') || [...names].some(name => /^nuxt\.config\./.test(name))) framework = 'Nuxt'
  else if (hasDependency(pkg, '@angular/core') || names.has('angular.json')) framework = 'Angular'
  else if (hasDependency(pkg, 'astro') || [...names].some(name => /^astro\.config\./.test(name))) framework = 'Astro'
  else if (hasDependency(pkg, 'svelte')) framework = hasDependency(pkg, '@sveltejs/kit') ? 'SvelteKit' : 'Svelte'
  else if (hasDependency(pkg, 'vue')) framework = 'Vue'
  else if (hasDependency(pkg, 'react')) framework = hasDependency(pkg, 'vite') ? 'React + Vite' : 'React'
  if (framework !== 'Unknown') evidence.push(framework)

  const styling: string[] = []
  if (hasDependency(pkg, 'tailwindcss')) styling.push('Tailwind CSS')
  if (hasDependency(pkg, 'styled-components')) styling.push('styled-components')
  if (hasDependency(pkg, '@emotion/react')) styling.push('Emotion')
  if ([...names].some(name => /\.module\.(?:css|scss)$/.test(name))) styling.push('CSS Modules')
  if (styling.length === 0) styling.push('CSS')

  const tests: string[] = []
  if (hasDependency(pkg, 'vitest')) tests.push('Vitest')
  if (hasDependency(pkg, 'jest')) tests.push('Jest')
  if (hasDependency(pkg, '@playwright/test')) tests.push('Playwright')
  if (hasDependency(pkg, 'cypress')) tests.push('Cypress')

  const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts as Record<string, unknown> : {}
  const devScript = ['dev', 'start', 'serve'].find(script => typeof scripts[script] === 'string')
  const effectiveManager = manager === 'unknown' ? 'pnpm' : manager
  const defaultPort = framework === 'Next.js' ? 3000 : framework === 'Angular' ? 4200 : 5173

  return {
    framework,
    language: names.has('tsconfig.json') || hasDependency(pkg, 'typescript') ? 'TypeScript' : 'JavaScript',
    packageManager: manager,
    styling,
    tests,
    devCommand: devScript ? commandFor(effectiveManager, devScript) : undefined,
    buildCommand: typeof scripts.build === 'string' ? commandFor(effectiveManager, 'build').display : undefined,
    defaultUrl: `http://127.0.0.1:${defaultPort}`,
    isMonorepo: names.has('pnpm-workspace.yaml') || names.has('turbo.json') || !!pkg.workspaces,
    evidence,
  }
}
