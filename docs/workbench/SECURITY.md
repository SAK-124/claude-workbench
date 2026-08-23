# Claude Workbench security model

## Trust boundaries

The renderer is trusted application code. Repository contents, rendered Markdown/HTML, preview pages, terminal output, Git output, Claude session files, MCP output, and visual packets are untrusted.

Preview child webviews use labels outside the Tauri capability allow-list. Only renderer labels `main`, `profile-*`, and `detached-*` receive capabilities. Preview URLs must be loopback HTTP(S), and normal project builds do not load the Workbench picker.

Design Mode uses a per-activation HTTP listener bound to `127.0.0.1` on an operating-system-assigned port. Each activation receives a random 256-bit token held only in memory. Requests require the exact preview origin, the token header, JSON content, the active workspace identity, a compatible protocol major, and a bounded body. Stopping Design Mode, replacing the preview, switching workspace, or exiting the app stops and joins the listener thread.

Picker JavaScript is evaluated only into webviews whose host-owned label begins with `workbench-preview-`. The preview still cannot invoke Workbench IPC; the picker can only send its limited, redacted packet to the short-lived loopback endpoint.

## Filesystem writes

Workbench editor saves require:

- an existing canonical workspace root;
- a target whose canonical path remains within that root;
- rejection of sensitive paths and directories;
- a maximum 2 MiB editor payload;
- an optional expected SHA-256 matching the current file.

Symlink escape attempts fail containment. A changed disk hash returns a conflict and does not write.

## Agent turns and undo

Composer-driven agent editing is denied for non-Git workspaces. Before a prompt is sent, Workbench snapshots Git-visible tracked and untracked files into application data, records Git HEAD and an index tree, and refuses the turn when a symlink, special file, file over 25 MiB, or total snapshot over 512 MiB requires explicit approval.

After the turn, finalization records post-turn hashes. Undo proceeds only if every current file still matches its recorded post-turn hash and Git HEAD has not changed since finalization. Any mismatch stops automatic restore and returns a conflict list. A successful restore also reinstates the pre-turn Git index tree and HEAD when the turn created commits.

Checkpoints are never written into the repository. Unresolved checkpoints are retained.

## Claude credentials and permissions

Native mode resolves an explicit approved path first and then the system-installed `claude` binary. Managed or bundled BAT Claude runtimes are disabled unless `CLAUDE_WORKBENCH_ALLOW_BUNDLED=1` is explicitly set for a compatibility build. Workbench does not read OAuth credentials. Native Workbench terminals force the official Claude permission UI even if the legacy BAT setting allows permission bypass.

## Context redaction

Visual packets recursively redact keys resembling authorization, cookies, tokens, secrets, passwords, credentials, and API keys. Bearer/basic authorization text and secret-like assignments are replaced. Payloads are capped, large DOM/source/style collections are truncated, and the exact redacted packet is shown before inclusion.

This is defense in depth, not a proof that screenshots contain no secrets. Screenshot capture remains disabled in the current vertical slice until a user-visible masking and review path is complete.

## Network and cost

Telemetry is off. Workbench adds no cloud account, AI gateway, source upload, paid API path, or analytics. Preview launches local project processes only after user action. Fast Mode and automatic Claude repair loops are not implemented. Remote BAT server auto-start is disabled. The updater is not surfaced by the Workbench shell and updater artifact generation is disabled for internal builds.
