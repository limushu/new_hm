//! Content-addressed format shared by CloudKit native and web clients.
use hm_runtime::platform::{DriverError, DriverResult};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Write},
};
const CHUNK: u64 = 16 * 1024 * 1024;
const MAX_BLOB: u64 = 16 * 1024 * 1024 * 1024;
pub fn valid(hash: &str) -> bool {
    hash.len() == 64
        && hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
pub fn invalid() -> DriverError {
    DriverError::invalid_state("sync_data_invalid")
}

#[derive(Serialize, Deserialize)]
struct BlobIndex {
    format: u8,
    digest: String,
    size: u64,
    parts: Vec<String>,
}
struct Download {
    file: File,
    _directory: tempfile::TempDir,
}
impl Read for Download {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        self.file.read(buffer)
    }
}
pub trait BlobTransport {
    fn exists(&self, kind: &str, hash: &str) -> DriverResult<bool>;
    fn put_chunk(&self, hash: &str, path: &std::path::Path, size: u64) -> DriverResult<()>;
    fn get_chunk(&self, hash: &str, path: &std::path::Path) -> DriverResult<()>;
    fn put_index(&self, hash: &str, json: &str) -> DriverResult<()>;
    fn get_index(&self, hash: &str) -> DriverResult<String>;
    fn chunk_size(&self) -> u64 {
        CHUNK
    }
    fn put_blob(&mut self, hash: &str, source: &mut dyn Read) -> DriverResult<u64> {
        if !valid(hash) {
            return Err(invalid());
        }
        let directory = tempfile::Builder::new()
            .prefix("hm-cloudkit-upload-")
            .tempdir()?;
        let mut whole = Sha256::new();
        let mut size = 0;
        let mut parts = vec![];
        loop {
            let path = directory.path().join("part");
            let mut file = File::create(&path)?;
            let mut chunk = (&mut *source).take(self.chunk_size());
            let mut part = Sha256::new();
            let mut buffer = [0u8; 65536];
            let mut bytes = 0;
            loop {
                let read = chunk.read(&mut buffer)?;
                if read == 0 {
                    break;
                }
                file.write_all(&buffer[..read])?;
                part.update(&buffer[..read]);
                whole.update(&buffer[..read]);
                bytes += read as u64;
            }
            if bytes == 0 {
                break;
            }
            size += bytes;
            if size > MAX_BLOB || parts.len() >= 1024 {
                return Err(invalid());
            }
            file.sync_all()?;
            drop(file);
            let digest = format!("{:x}", part.finalize());
            if !self.exists("chunk", &digest)? {
                self.put_chunk(&digest, &path, bytes)?;
            }
            parts.push(digest);
        }
        if format!("{:x}", whole.finalize()) != hash {
            return Err(invalid());
        }
        let json = serde_json::to_string(&BlobIndex {
            format: 1,
            digest: hash.into(),
            size,
            parts,
        })
        .map_err(|_| invalid())?;
        self.put_index(hash, &json)?;
        Ok(size)
    }
    fn get_blob(&mut self, hash: &str) -> DriverResult<Box<dyn Read>> {
        if !valid(hash) {
            return Err(invalid());
        }
        let json = self.get_index(hash)?;
        if json.len() > 128 * 1024 {
            return Err(invalid());
        }
        let index: BlobIndex = serde_json::from_str(&json).map_err(|_| invalid())?;
        if index.format != 1
            || index.digest != hash
            || index.size > MAX_BLOB
            || index.parts.len() > 1024
            || index.parts.iter().any(|p| !valid(p))
        {
            return Err(invalid());
        }
        let directory = tempfile::Builder::new()
            .prefix("hm-cloudkit-download-")
            .tempdir()?;
        let mut file = File::create(directory.path().join("blob"))?;
        let mut whole = Sha256::new();
        let mut total = 0u64;
        for digest in index.parts {
            let path = directory.path().join("part");
            // Each target must be absent for the native complete-copy operation.
            if path.exists() {
                std::fs::remove_file(&path)?;
            }
            self.get_chunk(&digest, &path)?;
            let mut input = File::open(path)?;
            let mut part = Sha256::new();
            let mut buffer = [0u8; 65536];
            let mut size = 0;
            loop {
                let count = input.read(&mut buffer)?;
                if count == 0 {
                    break;
                }
                size += count as u64;
                total += count as u64;
                if size > CHUNK || total > index.size {
                    return Err(invalid());
                }
                part.update(&buffer[..count]);
                whole.update(&buffer[..count]);
                file.write_all(&buffer[..count])?;
            }
            if format!("{:x}", part.finalize()) != digest {
                return Err(invalid());
            }
        }
        if total != index.size || format!("{:x}", whole.finalize()) != hash {
            return Err(invalid());
        }
        file.flush()?;
        drop(file);
        // File::create is write-only; reopen after assembling the verified payload.
        let file = File::open(directory.path().join("blob"))?;
        Ok(Box::new(Download {
            file,
            _directory: directory,
        }))
    }
}
