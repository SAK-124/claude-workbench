# Better Agent Terminal upstream policy

## Pin

- Upstream: `https://github.com/tony1223/better-agent-terminal.git`
- Remote name: `upstream-bat`
- Imported commit: `9987e777383759c35f655ffaf9773fd599040ffa`
- License: MIT

The upstream `renderer/`, `src-tauri/`, and `node-sidecar/` boundaries are retained. New Workbench packages are focused and additive. Existing host IPC is not renamed; new routes are added through `renderer/src/host-api.ts` and registered Tauri commands.

## Release-boundary update procedure

1. Confirm the worktree is clean and create a release integration branch using the `codex/` prefix.
2. Fetch `upstream-bat` without changing application state.
3. Review upstream license, dependency, runtime, remote-server, updater, authentication, and permission changes before merging.
4. Merge the chosen stable upstream commit without rewriting history.
5. Reapply and verify Workbench invariants: local-first main route, no remote/mobile binary or IPC registration, lightweight system-Claude builds, official Native permission UI, preview capability isolation, checkpoint safety, CSP, and zero telemetry.
6. Run TypeScript, renderer build, Rust tests, sidecar tests, Workbench core tests, production-leak tests, fixture integration tests, and desktop E2E gates.
7. Update the pin in this document and `THIRD_PARTY_NOTICES.md` only after all gates pass.

Upstream changes are not merged continuously into active feature work.
