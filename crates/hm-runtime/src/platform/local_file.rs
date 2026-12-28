//! Standard filesystem adapter shared by local document drivers.
//! These checks supplement the platform's live directory handle verification.
use std::{
    fs::{self, File, OpenOptions},
    path::Path,
};

pub fn ordinary(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Includes directory junctions as well as symbolic links.
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.is_file() && meta.nlink() != 1 {
            return false;
        }
    }
    !meta.is_symlink()
}

pub fn open_snapshot(source: &Path) -> std::io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Open a reparse point itself and exclude other writers during the copy.
        opts.share_mode(1).custom_flags(0x0020_0000);
    }
    opts.open(source)
}
