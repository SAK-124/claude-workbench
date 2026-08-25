use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Runtime, Url, Webview,
};

fn is_renderer_url(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default();

    // Tauri's packaged renderer uses this origin on Windows. Keep the custom
    // protocol form for the platforms where App URLs do not use the HTTPS
    // compatibility scheme.
    if host.eq_ignore_ascii_case("tauri.localhost") || url.scheme() == "tauri" {
        return true;
    }

    // The development renderer is fixed by tauri.conf.json + vite.config.ts.
    // Do not allow arbitrary localhost ports here: project previews belong in
    // child WebViews, never in the application shell.
    cfg!(debug_assertions)
        && url.scheme() == "http"
        && host == "127.0.0.1"
        && url.port_or_known_default() == Some(5173)
}

fn navigation_allowed(is_top_level_shell: bool, url: &Url) -> bool {
    !is_top_level_shell || is_renderer_url(url)
}

fn safe_origin(url: &Url) -> String {
    let Some(host) = url.host_str() else {
        return format!("{}:", url.scheme());
    };
    match url.port() {
        Some(port) => format!("{}://{host}:{port}", url.scheme()),
        None => format!("{}://{host}", url.scheme()),
    }
}

fn is_top_level_shell<R: Runtime>(webview: &Webview<R>) -> bool {
    webview.label() == webview.window().label()
}

pub fn init() -> TauriPlugin<tauri::Wry> {
    Builder::new("workbench-shell-navigation-guard")
        .on_navigation(|webview, url| {
            let top_level = is_top_level_shell(webview);
            let allowed = navigation_allowed(top_level, url);
            if !allowed {
                crate::commands::app::log_tauri(
                    &crate::host_context::HostContext::from_app(webview.app_handle().clone()),
                    &format!(
                        "[shell-navigation-guard] blocked label={} origin={} reason=outside-renderer-origin",
                        webview.label(),
                        safe_origin(url)
                    ),
                );
            }
            allowed
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packaged_renderer_is_allowed_in_top_level_shell() {
        let url = Url::parse("http://tauri.localhost/index.html?detached=workspace").unwrap();
        assert!(navigation_allowed(true, &url));
    }

    #[test]
    fn project_localhost_is_blocked_in_top_level_shell() {
        let url = Url::parse("http://localhost:8000/dashboard.html?secret=value").unwrap();
        assert!(!navigation_allowed(true, &url));
        assert_eq!(safe_origin(&url), "http://localhost:8000");
    }

    #[test]
    fn arbitrary_urls_remain_allowed_in_child_preview() {
        let url = Url::parse("https://example.com/some/page").unwrap();
        assert!(navigation_allowed(false, &url));
    }

    #[test]
    fn custom_tauri_protocol_is_allowed() {
        let url = Url::parse("tauri://localhost/index.html").unwrap();
        assert!(navigation_allowed(true, &url));
    }
}
