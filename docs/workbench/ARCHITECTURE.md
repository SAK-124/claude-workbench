# Claude Workbench architecture

Claude Workbench is a local-first Tauri 2 desktop IDE. It is based on Better Agent Terminal commit `9987e777383759c35f655ffaf9773fd599040ffa` and deliberately preserves the upstream `renderer/`, `src-tauri/`, and `node-sidecar/` boundaries.

## Runtime boundaries

- `renderer/` is the trusted Workbench UI. It contains the Monaco editor, explorer, Git review, preview controls, context review, and the visible native Claude terminal.
- `src-tauri/` is the trusted host. It owns canonical filesystem access, PTYs, Git, checkpoint storage, preview profiles, application data, and child-webview creation permissions.
- `node-sidecar/` remains a narrow compatibility boundary for existing BAT agent/session integrations. Native Workbench mode does not move Claude credentials into it.
- `packages/shared-protocol/` defines versioned bridge, agent-event, visual-packet, and checkpoint contracts.
- `packages/editor/`, `packages/preview/`, `packages/visual-picker/`, `packages/claude-bridge/`, and `packages/claude-observer/` are focused additions rather than a repository-wide monorepo conversion.

The desktop entry point renders Workbench only. BAT source boundaries remain in the fork for selective reuse and upstream merges, but its remote/mobile shell, provider UI, Codex surface, and legacy renderer are not reachable from the Workbench production entry point.

## Implemented MVP workflow

1. A user opens a local repository.
2. Workbench detects the framework, language, package manager, tests, styling, preview command, URL, monorepo hints, branch, and Git changes without executing repository code.
3. The user opens and edits UTF-8 files in Monaco. Saves are workspace-contained and guarded by the SHA-256 from the last read, so a disk change becomes a conflict rather than an overwrite.
4. Preview launches only after an explicit user action using an executable plus argument array. A bounded readiness check waits for a real local response. Workbench owns and stops only the PTY it created; it can attach to an existing server without claiming ownership.
5. Design Mode injects the bundled Stagewise/React-aware picker into the capability-isolated development preview and accepts redacted, bounded packets through a per-activation authenticated loopback bridge. Click selects, Shift-click adds, arrow keys change depth, and Escape cancels. Before/after, screenshot, responsive, style, token, a11y, console, and network evidence remain local and reviewable.
6. The user opens the system-installed Claude Code runtime in a real PTY. The official CLI owns login, SSO, permission prompts, managed settings, MCP, skills, hooks, and session files.
7. Before the Workbench composer sends a prompt, the host creates an external Git-aware checkpoint of tracked and untracked files plus HEAD and index-tree state.
8. The user explicitly finalizes the turn, reviews its diff and visual evidence, and accepts it or performs hash-guarded undo. Concurrent edits produce a conflict state and are never overwritten.
9. Optional isolated sessions create an application-data worktree, expose its complete diff, and require confirmation before commit/merge or permanent cleanup.

SQLite stores Workbench metadata, schema versions, checkpoint/worktree records, project intelligence, and the read-only Claude session index. Claude credentials and complete transcripts are never copied into the database.

## Protocol rules

All Workbench protocol messages currently use major version `1`. Unknown fields are ignored by typed consumers; incompatible major versions are rejected with a remediation message. Bridge-specific data must remain outside core UI components.

The preview is restricted to loopback HTTP(S) URLs. Its child webview label does not match any Tauri capability window pattern, so preview content receives no filesystem, shell, Git, database, checkpoint, agent, dialog, or clipboard capability. Only the main/profile/detached renderer windows receive Workbench host capabilities. Visual packets return over `127.0.0.1` with an ephemeral port and rotating memory-only token; the host also enforces exact origin, workspace identity, protocol major, content type, and packet size.

## Remaining release gates

The supported MVP target is Windows native x64. Structured Claude mode remains policy-gated, WSL2 and additional framework adapters are post-MVP, and conflict handling currently stops safely rather than opening Monaco's specialized merge editor. Real Windows WebView2/ConPTY/NSIS and performance evidence must still be collected on the target machine. See `IMPLEMENTATION_STATUS.md` and `WINDOWS_MVP.md`.
