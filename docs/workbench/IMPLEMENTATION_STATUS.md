# Claude Workbench implementation status

Updated: 2026-08-24

## Usable Windows MVP surface

| Area | Implemented state |
|---|---|
| Desktop foundation | Tauri 2 app named Claude Workbench, bundled renderer, strict CSP, server-free debug/release build path, Windows x64 doctor/run/package script, current-user unsigned NSIS configuration, owned-process cleanup, crash-safe persisted state, and no BAT remote/mobile/updater execution surface. |
| IDE | Four closable/resizable zones plus a Projects & chats task switcher; multiple project folders and multiple Claude chats per project; Monaco tabs and two-column split; autosave choice; syntax, folding, multi-cursor, find/replace, hover, diagnostics, formatting, minimap, Markdown/image/PDF viewers; workspace-contained create/rename/delete/save; fast file and text search; command palette. A project is usable without opening an editor file. |
| Diagnostics | Monaco diagnostics plus bounded, no-download execution of workspace-installed TypeScript and ESLint surfaced in Problems. No package is fetched implicitly. |
| Terminals | xterm.js tabs, two-terminal split, Unicode, configured shell, independent PTYs, scrollback restoration, resize, exit status, and shutdown cleanup. |
| Git and safety | Status, exact two-character state, working and commit diffs, history, stage, unstage, tracked-file revert, Ask Claude, Git-aware pre/post-turn checkpoints, diff review, accept, hash-guarded undo, index/HEAD recovery, and conflict refusal. |
| Claude | System/selected official binary discovery and probing; real PTY authentication and permissions; explicit PTY-ready/error/retry state; native resume; dark in-app model and effort menus backed by official `/model` and `/effort` commands; visible reorderable queue, immediate steer, and interrupt; staged application-data context through `--add-dir`; exact payload preview/token estimate; removable file/range/image/visual-element tags and inline sent-image previews. Structured Mode remains deliberately policy-disabled and falls back to Native Mode. |
| Claude configuration | Readable project `CLAUDE.md`, settings, rules, skills, agents, commands, and MCP metadata. Editable project files open in Monaco in their official formats; global/managed data stays read-only; MCP secrets are redacted and unknown fields are preserved. |
| Preview | Explicit command/working-directory/URL settings; project detection; bounded readiness health check; port-conflict attachment without process ownership; embedded WebView2/WKWebView; navigation, responsive widths, reload, DevTools, per-workspace profile, clear site data, owned-server cleanup, and a real detachable native Workbench Preview window with the complete Inspect surface and re-attach lifecycle. |
| Design Mode | Authenticated loopback bridge; Stagewise-derived hover/selection/context; pointer-driven blue hover and persistent selected outlines; hot-reload/navigation reinjection heartbeat; a Cursor-inspired in-preview prompt; click, Shift-click, Escape, parent/child depth; React 18/19 fiber component hierarchy and source mapping; generic DOM fallback; bounded/redacted DOM, styles, CSS variables, pseudo elements, a11y, console, network, per-element/page screenshots, and multi-element packets. Prompts submitted beside the element appear in main chat with a compact name/snapshot attachment, including from the detached window. No project config change is required because the host injects the bundled adapter only into the isolated development preview. |
| Verification | Before/after page and element evidence, 375/768/1024/1440 capture-all, dimensions/styles/tokens/a11y/console/network summary, side-by-side or overlay view, adjustable local pixel tolerance, and exact Git diff/checkpoint review. Extra Claude repair passes are never automatic. |
| Observability | Read-only Claude JSONL session indexing, resume picker, normalized message/tool/file/context/compaction/subagent events, usage estimates, a bounded lazy activity view, and raw-source fallback references. Hidden reasoning is neither reconstructed nor claimed. |
| Storage and worktrees | Transactional SQLite schema/migrations/backups for workspace metadata, session index, checkpoint manifests, worktree records, and project intelligence. Per-session worktrees live in application data, preserve a dirty main worktree, show full diffs, commit/merge with confirmation, persist recovery data, and retain worktrees until explicit permanent cleanup. |

## Acceptance evidence in this checkout

- TypeScript type-check, production renderer build, host-adapter coverage, sidecar suites, and the full 484-test Rust library suite pass (one environment-sensitive test is intentionally ignored).
- Rust and Workbench-focused tests cover path containment, checkpoint safety, preview origin/token validation, SQLite table persistence, diagnostics parsing, transcript parsing, and real temporary Git worktree flows.
- A production-bundle gate confirms that the Workbench entry contains no removed BAT remote/mobile, updater, managed-runtime, Codex account/control, legacy title, or localhost-5173 UI surface.
- React/Vite and Next.js App Router fixtures build for production and a gate verifies that no Workbench picker code, bridge token names, or Workbench endpoints leak into their output.
- A server-free macOS Tauri debug binary has been built and smoke-launched without a renderer server or panic.
- Windows scripts and installer configuration have contract tests, but this macOS development machine cannot provide the final Windows WebView2/ConPTY/NSIS execution evidence. Run the Windows runbook on the target Intel/AMD x64 machine before calling the Windows pilot certified.

## Deliberately gated or post-MVP

- Company-approved Structured Claude stream-JSON/Agent SDK permission cards. Native PTY is the supported default.
- WSL2 `WorkspaceBackend` parity. The current Windows target is a native Windows repository with Windows Git, Node, and Claude.
- A full language-server process manager beyond Monaco's TypeScript worker and bounded workspace TypeScript/ESLint diagnostics.
- Monaco's specialized three-pane merge editor for Git/worktree conflicts; current merge and undo paths stop and expose conflicts instead of overwriting.
- Vue, Nuxt, Svelte, SvelteKit, Angular, and enhanced HTML fiber/framework adapters; these use the generic DOM/CSS/a11y path.
- Native compositor-level screenshot capture for pages that block DOM rasterization, automated axe-core coverage beyond the included local checks, performance certification on the reference Windows machine, signing, public distribution, updates, telemetry, cloud sync, or paid services.

These limitations are visible product boundaries, not hidden placeholders.
