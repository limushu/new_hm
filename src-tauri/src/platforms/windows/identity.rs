use hm_runtime::platform::*;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    path::PathBuf,
    time::{Duration, Instant},
};
use tauri_plugin_opener::OpenerExt;
use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};

pub const CALLBACK: &str = "http://127.0.0.1:47382/auth/callback";
#[derive(Clone)]
pub struct Vault(pub PathBuf);
fn crypt(input: &[u8], encrypt: bool) -> DriverResult<Vec<u8>> {
    let source = CRYPT_INTEGER_BLOB {
        cbData: input
            .len()
            .try_into()
            .map_err(|_| DriverError::invalid_state("identity_storage_failed"))?,
        pbData: input.as_ptr().cast_mut(),
    };
    let mut result = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    // DPAPI owns the returned buffer. Null entropy, current-user scope, no UI.
    unsafe {
        let null = std::ptr::null();
        let ok = if encrypt {
            CryptProtectData(
                &source,
                null,
                null.cast(),
                null.cast(),
                null.cast(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut result,
            )
        } else {
            CryptUnprotectData(
                &source,
                std::ptr::null_mut(),
                null.cast(),
                null.cast(),
                null.cast(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut result,
            )
        };
        if ok == 0 || result.pbData.is_null() {
            return Err(DriverError::invalid_state("identity_storage_failed"));
        }
        let bytes = std::slice::from_raw_parts_mut(result.pbData, result.cbData as usize);
        let copy = bytes.to_vec();
        bytes.fill(0);
        LocalFree(result.pbData.cast());
        Ok(copy)
    }
}
impl Vault {
    fn path(&self, key: &str) -> PathBuf {
        self.0
            .join(format!("{:x}.dpapi", Sha256::digest(key.as_bytes())))
    }
    pub fn load(&self, key: &str) -> DriverResult<Option<String>> {
        match fs::read(self.path(key)) {
            Ok(data) => String::from_utf8(crypt(&data, false)?)
                .map(Some)
                .map_err(|_| DriverError::invalid_state("identity_storage_failed")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    pub fn save(&self, key: &str, data: Option<&str>) -> DriverResult<()> {
        let path = self.path(key);
        if let Some(data) = data {
            fs::create_dir_all(&self.0)?;
            let mut staged = tempfile::NamedTempFile::new_in(&self.0)?;
            staged.write_all(&crypt(data.as_bytes(), true)?)?;
            staged.as_file().sync_all()?;
            staged.persist(path).map_err(|e| e.error)?;
        } else if let Err(e) = fs::remove_file(path) {
            if e.kind() != std::io::ErrorKind::NotFound {
                return Err(e.into());
            }
        }
        Ok(())
    }
}
pub struct Login(pub tauri::AppHandle, pub Vault);
impl IdentityDriver for Login {
    fn callback_url(&self) -> &'static str {
        CALLBACK
    }
    fn installed(&self) -> bool {
        true
    }
    fn load(&self, project: &str) -> DriverResult<Option<String>> {
        self.1.load(project)
    }
    fn save(&self, project: &str, data: Option<&str>) -> DriverResult<()> {
        self.1.save(project, data)
    }
    fn authorize(&self, url: &str, callback: &str) -> DriverResult<String> {
        if callback != CALLBACK || !url.starts_with("https://") {
            return Err(DriverError::invalid_state("identity_callback_invalid"));
        }
        let listener = TcpListener::bind(("127.0.0.1", 47382))
            .map_err(|_| DriverError::invalid_state("identity_callback_port_busy"))?;
        listener.set_nonblocking(true)?;
        self.0
            .opener()
            .open_url(url, None::<&str>)
            .map_err(|_| DriverError::invalid_state("identity_authorization_failed"))?;
        receive(listener, Duration::from_secs(180))
    }
}
pub(super) fn receive(listener: TcpListener, timeout: Duration) -> DriverResult<String> {
    receive_callback(listener, timeout, None)
}
pub(crate) fn receive_callback(
    listener: TcpListener,
    timeout: Duration,
    state: Option<&str>,
) -> DriverResult<String> {
    // The existing account driver registers a fixed callback. ChatGPT registers its actual ephemeral port.
    let host_port = if state.is_some() {
        listener.local_addr()?.to_string()
    } else {
        "127.0.0.1:47382".to_owned()
    };
    let callback = format!("http://{host_port}/auth/callback");
    listener.set_nonblocking(true)?;
    let until = Instant::now() + timeout;
    while Instant::now() < until {
        match listener.accept() {
            Ok((mut stream, _)) => {
                // On Windows the accepted socket inherits the listener's nonblocking mode.
                // Use bounded blocking reads so a partial request can finish arriving.
                stream.set_nonblocking(false)?;
                stream.set_read_timeout(Some(Duration::from_millis(700)))?;
                stream.set_write_timeout(Some(Duration::from_secs(1)))?;
                let mut line = String::new();
                let mut host = false;
                let mut end = false;
                let mut buf = BufReader::new((&stream).take(8192));
                if buf.read_line(&mut line).is_err() {
                    continue;
                }
                for h in buf.lines().map_while(Result::ok) {
                    if h.is_empty() {
                        end = true;
                        break;
                    }
                    if let Some((k, v)) = h.split_once(':') {
                        if k.eq_ignore_ascii_case("host") {
                            host = v.trim() == host_port
                        }
                    }
                }
                let mut parts = line.split_whitespace();
                if parts.next() != Some("GET") || !host || !end {
                    continue;
                }
                if let Some(query) = parts.next().and_then(|s| s.strip_prefix("/auth/callback?")) {
                    if state.is_some_and(|expected| {
                        let Ok(url) = tauri::Url::parse(&format!("{callback}?{query}")) else {
                            return true;
                        };
                        let mut states = url.query_pairs().filter(|(k, _)| k == "state");
                        states.next().is_none_or(|(_, value)| value != expected)
                            || states.next().is_some()
                    }) {
                        let _ = stream
                            .write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
                        continue;
                    }
                    let _=stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\nYou can return to Anjian.");
                    return Ok(format!("{callback}?{query}"));
                }
                let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(80))
            }
            Err(e) => return Err(e.into()),
        }
    }
    Err(DriverError::invalid_state("identity_timed_out"))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn vault_roundtrip() {
        let tmp = tempfile::tempdir().unwrap();
        let v = Vault(tmp.path().into());
        v.save("p", Some("private")).unwrap();
        assert!(!fs::read(v.path("p"))
            .unwrap()
            .windows(7)
            .any(|x| x == b"private"));
        assert_eq!(v.load("p").unwrap().as_deref(), Some("private"));
        v.save("p", Some("replaced")).unwrap();
        assert_eq!(v.load("p").unwrap().unwrap(), "replaced");
        v.save("p", None).unwrap();
        assert!(v.load("p").unwrap().is_none());
    }
}
