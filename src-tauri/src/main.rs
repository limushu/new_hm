#![cfg_attr(all(windows, not(dev)), windows_subsystem = "windows")]
#[cfg(windows)]
mod assistant_install;
fn main() {
    #[cfg(windows)]
    if let Some(mode) = std::env::args_os().nth(1) {
        let reuse_only = mode == "--reuse-assistant-runtime";
        if reuse_only || mode == "--install-assistant-runtime" {
            match assistant_install::deploy(reuse_only) {
                Ok(true) => return,
                Ok(false) => std::process::exit(2),
                Err(err) => {
                    eprintln!("Assistant deployment failed: {err}");
                    std::process::exit(1);
                }
            }
        }
    }
    hm_app_lib::run();
}
