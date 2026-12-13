use super::{error, Result};
use reqwest::{Client, Proxy, Url};
use std::{path::PathBuf, process::Command, time::Duration};

/// Only the local proxy is configurable. Provider endpoints and certificate validation stay fixed.
pub(super) fn proxy_url(input: &str) -> Result<Url> {
    let invalid = || error("chatgpt_proxy_invalid");
    let url = Url::parse(input.trim()).map_err(|_| invalid())?;
    if url.scheme() != "http"
        || !matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
        || url.port_or_known_default().is_none_or(|p| p == 0)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
    {
        return Err(invalid());
    }
    Ok(url)
}
fn from_windows(value: &str) -> Option<Url> {
    let entries = value.split(';');
    let candidate = if value.contains('=') {
        entries
            .clone()
            .find_map(|p| p.trim().strip_prefix("https="))
            .or_else(|| entries.clone().find_map(|p| p.trim().strip_prefix("http=")))?
    } else {
        value.trim()
    };
    if candidate.contains("://") {
        proxy_url(candidate).ok()
    } else {
        proxy_url(&format!("http://{candidate}")).ok()
    }
}
pub(super) fn detected() -> Option<Url> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings")
        .ok();
    let current = key
        .as_ref()
        .filter(|k| k.get_value::<u32, _>("ProxyEnable").ok() == Some(1))
        .and_then(|k| k.get_value::<String, _>("ProxyServer").ok())
        .and_then(|s| from_windows(&s));
    current.or_else(|| {
        ["HTTPS_PROXY", "ALL_PROXY", "HTTP_PROXY"]
            .iter()
            .find_map(|key| proxy_url(&std::env::var(key).ok()?).ok())
    })
}
pub(super) fn client(proxy: &Url) -> Result<Client> {
    Client::builder()
        .no_proxy()
        .proxy(Proxy::all(proxy.clone()).map_err(|_| error("chatgpt_proxy_invalid"))?)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|_| error("chatgpt_proxy_failed"))
}
pub(super) fn browser(url: &Url, proxy: &Url, directory: PathBuf) -> Result<()> {
    use sha2::{Digest, Sha256};
    let profile = directory.join(format!(
        "chatgpt-browser-{:x}",
        Sha256::digest(proxy.as_str().as_bytes())
    ));
    let exe = ["ProgramFiles(x86)", "ProgramFiles", "LocalAppData"]
        .iter()
        .filter_map(std::env::var_os)
        .flat_map(|base| {
            [
                r"Microsoft\Edge\Application\msedge.exe",
                r"Google\Chrome\Application\chrome.exe",
            ]
            .map(|p| PathBuf::from(&base).join(p))
        })
        .find(|path| path.is_file())
        .ok_or_else(|| error("chatgpt_browser_missing"))?;
    let mut dir = std::ffi::OsString::from("--user-data-dir=");
    dir.push(profile);
    // A dedicated external browser profile makes Chromium honor this proxy even if Edge is running.
    Command::new(exe)
        .arg(dir)
        .arg(format!(
            "--proxy-server={}",
            proxy.origin().ascii_serialization()
        ))
        .args([
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-quic",
            "--new-window",
        ])
        .arg(url.as_str())
        .spawn()
        .map_err(|_| error("chatgpt_browser_missing"))?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn requests_use_the_specified_proxy_and_do_not_fall_back_to_direct() {
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;
        let loopback = || TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = loopback();
        endpoint.set_nonblocking(true).unwrap();
        let target = format!("http://{}/case", endpoint.local_addr().unwrap());
        let proxy = loopback();
        let addr = proxy.local_addr().unwrap();
        let listener = std::thread::spawn(move || {
            let (mut conn, _) = proxy.accept().unwrap();
            let mut first = String::new();
            BufReader::new(&conn).read_line(&mut first).unwrap();
            conn.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .unwrap();
            first
        });
        let client = client(&Url::parse(&format!("http://{addr}")).unwrap()).unwrap();
        assert!(client
            .get(&target)
            .send()
            .await
            .unwrap()
            .status()
            .is_success());
        assert!(listener
            .join()
            .unwrap()
            .starts_with(&format!("GET {target} ")));
        assert!(client.get(&target).send().await.is_err());
        assert_eq!(
            endpoint.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }
    #[test]
    fn selects_https_windows_route_and_rejects_unusable_proxies() {
        assert_eq!(
            from_windows("http=localhost:81;https=127.0.0.1:82")
                .unwrap()
                .port(),
            Some(82)
        );
        for url in [
            "http://remote:8080",
            "http://user@127.0.0.1:81",
            "http://localhost:80/x",
            "file://localhost/",
            "http://127.0.0.1:0",
        ] {
            assert!(proxy_url(url).is_err());
        }
    }
}
