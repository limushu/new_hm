//! Static, opaque-origin desktop surface. No plugin paths, IPC, account
//! information or WebView credentials are accepted by this resource handler.
use tauri::http::Response;

const SHELL: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/page-panel.js"));
const DOCUMENT: &[u8] = br#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0"><div id="page"></div><script src="/shell.js"></script></body></html>"#;

pub fn configure(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder.register_uri_scheme_protocol("anjian-page", |ctx, request| {
        let (mime, content) = match request.uri().path() {
            "/" => ("text/html; charset=utf-8", DOCUMENT),
            "/shell.js" => ("text/javascript; charset=utf-8", SHELL),
            _ => ("text/plain", &[][..]),
        };
        if ctx.webview_label() != "main" || request.method() != "GET" || content.is_empty() {
            return Response::builder().status(404).body(Vec::new()).unwrap();
        }
        Response::builder()
            .header("Content-Type",mime)
            .header("X-Content-Type-Options","nosniff")
            .header("Cache-Control","no-store")
            .header("Referrer-Policy","no-referrer")
            // Action plugins use local submit handlers. The parent opts in for
            // those frames only. No form can navigate or send data off-device.
            .header("Content-Security-Policy","default-src 'none'; sandbox allow-scripts allow-forms; script-src https://anjian-page.localhost/shell.js blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors https://tauri.localhost http://localhost:1420 http://127.0.0.1:1420")
            .body(content.to_vec()).unwrap()
    })
}
