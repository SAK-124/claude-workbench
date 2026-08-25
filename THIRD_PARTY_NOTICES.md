# Third-party notices

## Better Agent Terminal

Claude Workbench is based on Better Agent Terminal commit `9987e777383759c35f655ffaf9773fd599040ffa`.

- Copyright (c) 2024 TonyQ
- License: MIT
- Source: https://github.com/tony1223/better-agent-terminal

The upstream MIT license is preserved in the repository root `LICENSE` file.

## Anthropic Claude Code

Claude Workbench launches a separately installed official Claude Code runtime. Claude Code is not relicensed by this repository. Use is governed by the installed runtime's applicable Anthropic terms and company policy.

## agent-devtools

React fiber-to-DOM lookup, component naming, ancestor traversal, and React 18/19 source-location resolution in `packages/visual-picker` are adapted from `agent-devtools` commit `21ba69e413a36f30dc4bacf18ba7204cd02ab228`.

- Copyright (c) 2026 Seungwoo Lee
- License: MIT
- Source: https://github.com/Seungwoo321/agent-devtools

## claude-devtools

Claude transcript parsing, streaming-response deduplication, usage reconstruction, and subagent linkage in `packages/claude-observer` are adapted from `claude-devtools` commit `16cc3c87c1e4d0e08ee101fb52dad1b85dbbe48a`.

- Copyright (c) 2026 claude-devtools contributors
- License: MIT
- Source: https://github.com/matt1398/claude-devtools

## Stagewise

DOM element serialization, interaction-state capture, pseudo-element context, hierarchy summaries, and persistent selection-overlay behavior in `packages/visual-picker` are adapted from Stagewise commit `18ac8a27b18c5de4e2d76d03b515cf10186631ca` following the user's explicit decision to use AGPL code for this personal build.

- Copyright (c) Stagewise contributors
- License: GNU Affero General Public License v3.0
- Source: https://github.com/stagewise-io/stagewise

The combined Workbench derivative is covered by AGPL-3.0; see `WORKBENCH_LICENSE.md` and `LICENSES/AGPL-3.0.txt`. Stagewise's non-open-source Nucleo icon assets are not copied or used.

## JavaScript and Rust dependencies

The application includes the dependency graph declared in `package.json`, `pnpm-lock.yaml`, `src-tauri/Cargo.toml`, and `src-tauri/Cargo.lock`. Distribution builds must generate a dependency license inventory and preserve each dependency's required notices before pilot release.
