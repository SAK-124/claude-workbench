// Claude Workbench is a desktop GUI. Keep the Rust console hidden on Windows
// in both development and release binaries; diagnostics remain available in
// the in-app output surfaces and log files.
#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "windows")]
    {
        let existing = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
        if !existing.contains("--remote-debugging-port") {
            let value = [existing.trim(), "--remote-debugging-port=0"]
                .into_iter()
                .filter(|part| !part.is_empty())
                .collect::<Vec<_>>()
                .join(" ");
            std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", value);
        }
    }
    let context = tauri::generate_context!();
    // Claude Workbench intentionally has no BAT headless/remote-server mode.
    // Must run before anything touches GTK/GLib/WebKit (Linux AppImage
    // libwayland skew workaround; no-op elsewhere).
    better_agent_terminal_lib::ensure_display_server_compat();
    better_agent_terminal_lib::run(context);
}
