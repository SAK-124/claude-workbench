export function languageForPath(path: string): string {
  const file = path.split(/[\\/]/).pop()?.toLowerCase() || ''
  const extension = file.includes('.') ? file.split('.').pop() || '' : ''
  const names: Record<string, string> = {
    dockerfile: 'dockerfile',
    makefile: 'makefile',
  }
  if (names[file]) return names[file]
  const languages: Record<string, string> = {
    ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript',
    json: 'json', jsonl: 'json', css: 'css', scss: 'scss', less: 'less',
    html: 'html', htm: 'html', md: 'markdown', mdx: 'markdown',
    py: 'python', rs: 'rust', go: 'go', java: 'java', c: 'c', cpp: 'cpp',
    h: 'cpp', hpp: 'cpp', sh: 'shell', bash: 'shell', zsh: 'shell',
    yaml: 'yaml', yml: 'yaml', toml: 'ini', xml: 'xml', sql: 'sql',
    vue: 'html', svelte: 'html', graphql: 'graphql', gql: 'graphql',
  }
  return languages[extension] || 'plaintext'
}

export function isEditableTextPath(path: string): boolean {
  const binary = /\.(?:png|jpe?g|gif|webp|ico|pdf|zip|gz|tar|7z|rar|mp[34]|mov|avi|woff2?|ttf|otf|exe|dll|dylib|so)$/i
  return !binary.test(path)
}
