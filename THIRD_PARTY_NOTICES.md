# Third-party notices

## Better Agent Terminal

Claude Workbench is based on Better Agent Terminal commit `9987e777383759c35f655ffaf9773fd599040ffa`.

- Copyright (c) 2024 TonyQ
- License: MIT
- Source: https://github.com/tony1223/better-agent-terminal

The upstream MIT license is preserved in the repository root `LICENSE` file.

## Anthropic Claude Code

Claude Workbench launches a separately installed official Claude Code runtime. Claude Code is not relicensed by this repository. Use is governed by the installed runtime's applicable Anthropic terms and company policy.

## Design-tool references

The roadmap names `agent-devtools` and `claude-devtools` as MIT-compatible sources for later reviewed ports. No source from those repositories has been copied into the current foundation. Stagewise is an AGPLv3 UX reference only; no Stagewise source is included.

## JavaScript and Rust dependencies

The application includes the dependency graph declared in `package.json`, `pnpm-lock.yaml`, `src-tauri/Cargo.toml`, and `src-tauri/Cargo.lock`. Distribution builds must generate a dependency license inventory and preserve each dependency's required notices before pilot release.
