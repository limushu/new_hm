fn main() {
    println!("cargo:rerun-if-changed=dsh-runtime/sdk.sha256");
    if let Ok(digest) = std::fs::read_to_string("dsh-runtime/sdk.sha256") {
        assert!(digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit()));
        println!("cargo:rustc-env=ANJIAN_SDK_SHA={digest}");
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
