# Claude Workbench Windows agent handoff

This handoff replaces the obsolete instructions that launched
`better-agent-terminal.exe` against an already-running Vite port. That path is
the cause of the Better Agent Terminal title and `127.0.0.1 refused to connect`
screen. Do not reuse it.

## Goal

Build, launch, and validate the current Windows x64 MVP on Windows 10 22H2 or
Windows 11, including an Intel Core Ultra 7 machine. Work only from this source
snapshot. Do not merge the older Windows checkout or its commit `52117d2` over
these files.

## Non-negotiable execution path

Open PowerShell in the extracted repository and run:

```powershell
corepack enable
pnpm install --frozen-lockfile
pnpm windows:doctor
pnpm windows:run
```

`windows:run` must build and launch:

```text
src-tauri\target\debug\ClaudeWorkbench.exe
```

It must not launch `BetterAgentTerminal.exe`, `better-agent-terminal.exe`, a
browser, or a manually reused Vite server. Do not override
`beforeDevCommand`, and do not use the old direct `tauri dev` workaround.

For an unsigned current-user installer, run:

```powershell
pnpm windows:package
```

## What a correct launch looks like

- Native window title: **Claude Workbench**.
- The native welcome screen offers **Open repository**; after choosing one, the
  Files/Workspace/Claude three-zone layout is visible.
- The renderer loads from bundled Tauri assets; no port 5173 process is needed.
- Opening Preview is an explicit user action and starts only the selected
  repository's development server.
- The old BAT remote/mobile/Codex UI and update surfaces are unavailable.

## Validation

Complete every step in [WINDOWS_MVP.md](WINDOWS_MVP.md), including the native
WebView2 preview, React/Vite and Next fixtures, multiple selected elements,
before/after evidence, Claude login and official permission prompts, safe undo
in a dirty repository, worktree review, and owned-process cleanup.

When reporting a failure, include the failing command, concise error text,
Windows build, WebView2 version, and CPU architecture. Never include tokens,
cookies, credentials, or unredacted context/network payloads.
