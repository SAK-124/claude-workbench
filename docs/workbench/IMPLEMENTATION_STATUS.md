# Claude Workbench implementation status

Updated: 2026-08-23

## Complete in the current foundation

- BAT imported at a pinned commit with `upstream-bat` configured.
- Workbench-first route with legacy BAT compatibility route.
- Rebranded product surface, compact dark developer UI, one accent, three-zone shell, collapsed bottom panel, command palette, loading/empty/error states, and responsive layout behavior.
- Monaco editor, tabs, language modes, image/PDF viewers, file tree, file search, hash-guarded save, and autosave option.
- Git branch/status/diff review.
- Project detection for React/Vite, Next, Astro, Nuxt, Angular, Svelte/SvelteKit, Vue, styling tools, tests, scripts, and monorepos.
- Explicit owned preview process with command override, loopback URL guard, server output, viewport presets, reload, persistent per-workspace webview profile, and cleanup.
- Installed-Claude-first Native mode with a real PTY and official permission UI.
- Versioned shared protocol, native/structured bridge interface, visual packet/redaction, generic/React picker library, and read-only transcript normalization library.
- End-to-end generic Design Mode selection through a short-lived `127.0.0.1` bridge with an ephemeral port, rotating memory-only token, exact-origin validation, payload and protocol limits, preview capability isolation, and deterministic teardown.
- Composer context chips and exact visual-payload review.
- External Git-aware pre-turn checkpoint, manual post-turn finalization, exact diff review, accept, hash-guarded undo, HEAD/index restoration, and conflict refusal.
- Remote server auto-start disabled, strict renderer CSP, preview capability isolation, and updater artifact generation disabled.

## Partially implemented

- Generic Design Mode is wired without changing the project. Development-only React/Vite and Next configuration patching, enhanced source-map resolution, and reversible setup removal are not yet wired.
- Claude structured bridge contract and observer parser exist, but company-approved stream-JSON/Agent SDK runtime integration and structured permission cards are disabled.
- Generic terminal and Claude CLI sessions reuse BAT PTY/session infrastructure; graphical session history and session-scoped context files are not yet exposed in Workbench.
- Git review is read-only in Workbench; stage/unstage/revert/merge editor actions remain in the roadmap.
- Preview owns lifecycle and profile data, but native console/network/navigation event capture and screenshots remain pending.

## Not yet implemented

- SQLite migration for all Workbench metadata and schema migration UI.
- LSP process orchestration and Problems aggregation.
- React/Next source-resolution fixture certification and reversible Design Mode project patches.
- Before/after screenshots, responsive capture-all, accessibility engine, visual regression, design tokens, and network evidence.
- Versioned real-Claude transcript golden fixtures, usage/context inspector, and subagent tree in the Workbench UI.
- Workbench-managed per-session worktrees and merge/conflict/discard flows.
- Vue/Nuxt/Svelte/SvelteKit/Angular enhanced adapters.
- Windows native/WSL2 and macOS Intel/Apple Silicon desktop E2E, performance certification, unsigned installer artifacts, and clean-shutdown pilot acceptance on real repositories.

These remaining items require dedicated milestone work; this file prevents the foundation from being mistaken for completion of the full roadmap.
