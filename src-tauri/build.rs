fn main() {
    println!("cargo:rerun-if-changed=dsh-runtime/sdk.sha256");
    if let Ok(digest) = std::fs::read_to_string("dsh-runtime/sdk.sha256") {
        assert!(digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit()));
        println!("cargo:rustc-env=ANJIAN_SDK_SHA={digest}");
    }
    tauri_build::build()
}
