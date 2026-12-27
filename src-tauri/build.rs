fn main() {
    println!("cargo:rerun-if-changed=dsh-runtime/sdk.sha256");
    println!("cargo:rerun-if-changed=dsh-runtime/sdk.identity");
    if let Ok(digest) = std::fs::read_to_string("dsh-runtime/sdk.sha256") {
        let valid = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
        assert!(valid(&digest));
        println!("cargo:rustc-env=ANJIAN_SDK_ARCHIVE_SHA={digest}");
        if let Ok(record) = std::fs::read_to_string("dsh-runtime/sdk.identity") {
            let mut parts = record.split_whitespace();
            let archive = parts.next().expect("SDK archive digest");
            let runtime = parts.next().expect("SDK file identity");
            let previous = parts.next().expect("legacy SDK marker");
            assert_eq!(archive, digest, "stale SDK identity file");
            assert!(valid(runtime) && parts.next().is_none());
            println!("cargo:rustc-env=ANJIAN_SDK_SHA={runtime}");
            if previous != "-" {
                assert!(valid(previous));
                println!("cargo:rustc-env=ANJIAN_PREVIOUS_SDK_SHA={previous}");
            }
        } else {
            // Previously prepared developer payloads had no separate identity.
            println!("cargo:rustc-env=ANJIAN_SDK_SHA={digest}");
        }
    }
    #[cfg(windows)]
    index_runtime();
    tauri_build::build()
}

// A small inventory travels in the app executable, including in an offline patch
// which has no copy of sdk.zip. It describes the build's expected tree.
#[cfg(windows)]
fn index_runtime() {
    use std::{fmt::Write, fs, io::Cursor, path::PathBuf};
    let output = PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("sdk-files.txt");
    for file in ["im-panel.js", "page-panel.js"] {
        println!("cargo:rerun-if-changed=dsh-runtime/{file}");
        let panel = PathBuf::from("dsh-runtime").join(file);
        let content = if panel.exists() {
            fs::read(panel).expect("assistant panel")
        } else {
            Vec::new()
        };
        fs::write(output.with_file_name(file), content).unwrap();
    }
    let mut entries = String::new();
    println!("cargo:rerun-if-changed=dsh-runtime/sdk.zip");
    if std::path::Path::new("dsh-runtime/sdk.sha256").exists() {
        let bytes = fs::read("dsh-runtime/sdk.zip").expect("missing SDK archive");
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).expect("SDK archive directory");
        for i in 0..zip.len() {
            let f = zip.by_index_raw(i).expect("SDK file");
            if f.is_dir() {
                continue;
            }
            assert!(
                f.enclosed_name().is_some() && !f.name().contains(['\r', '\n', '\t', '\\', ':'])
            );
            writeln!(entries, "{}\t{}", f.size(), f.name()).unwrap();
        }
        assert!(!entries.is_empty());
    }
    fs::write(output, entries).unwrap();
}
