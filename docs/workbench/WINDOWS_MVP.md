# Windows x64 MVP runbook

This runbook targets Windows 10 22H2 or Windows 11 on an Intel/AMD x64 processor, including Intel Core Ultra 7. It intentionally uses only local, zero-cost tooling.

## One-time prerequisites

1. Install Git for Windows.
2. Install Node.js 22 LTS and enable Corepack.
3. Install Rust with the `x86_64-pc-windows-msvc` target.
4. Install Visual Studio Build Tools 2022 with **Desktop development with C++** and the Windows SDK.
5. Ensure Microsoft Edge WebView2 Runtime is installed. It is normally part of current Windows.
6. Install the official Claude Code CLI using your existing entitlement, or keep its executable path ready to choose in Workbench.

No API key, cloud resource, paid runner, signing certificate, or separate web server is required.

## Build and run

Open PowerShell in this repository:

```powershell
corepack enable
pnpm install --frozen-lockfile
pnpm windows:doctor
pnpm windows:run
```

The doctor imports the x64 MSVC environment and checks the source identity, Rust target, linker, WebView2, Node, pnpm, Git, and Cargo. Claude absence is reported as optional so the IDE can still build; agent actions stay unavailable until Claude is installed or selected.

`windows:run` performs the type, security, renderer/host contract, sidecar, full Rust, Windows configuration, fixture production-leak, and Workbench gates. It then creates a lightweight bundle that uses the installed Claude runtime, builds the bundled renderer, and launches:

```text
src-tauri\target\debug\ClaudeWorkbench.exe
```

Do not launch an older `BetterAgentTerminal.exe`. If a window still says Better Agent Terminal or shows `127.0.0.1 refused to connect`, it is a stale binary from the earlier development-server workaround. Close it and run `pnpm windows:run` from this checkout.

## Unsigned installer

```powershell
pnpm windows:package
```

The command prints the exact current-user NSIS installer path under `src-tauri\target\debug\bundle\nsis`. Windows SmartScreen can warn because the internal installer is intentionally unsigned.

## Pilot acceptance check

1. Verify the title and executable are Claude Workbench / `ClaudeWorkbench.exe`.
2. Open a clean or dirty Git repository and confirm files, branch, changes, and detected preview command.
3. Edit and save a file; create, rename, and delete a disposable file; run workspace Problems.
4. Open terminal tabs and a split terminal, then close them and confirm their PTYs exit.
5. Start Preview and confirm the server becomes healthy inside WebView2.
6. Enable Design Mode, select one element, Shift-click another, and review the exact redacted packet.
7. Capture all four responsive widths and confirm before/after, console, network, token, and accessibility evidence.
8. Open Claude. Complete official login/permission prompts in its real PTY. Send a reviewed prompt with a pre-turn checkpoint.
9. Review the exact diff and undo it. Repeat in an already-dirty repository and confirm unrelated dirty content remains.
10. Open an isolated worktree session, review its diff, and retain or merge it deliberately.
11. Exit Workbench and verify no Workbench-owned Claude, preview, terminal, bridge, or helper process remains.

Record any failing step with the doctor output, Workbench Output panel, Windows version, WebView2 version, and repository framework. Do not include credentials, cookies, tokens, or unredacted network bodies.
