//! Read-only summaries of the local chat logs. The directory enumeration and
//! account checks still run for every list request, including cache hits.
use super::{closed, valid_id, History, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
    fs,
    io::{self, BufRead, BufReader, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::SystemTime,
};

const MAX_LOGS: usize = 2048;
const MAX_TITLE_BYTES: usize = 8 * 1024 * 1024;
const TAIL_BYTES: u64 = 16 * 1024;

#[derive(Clone)]
struct Summary {
    title: String,
    time: i64,
}

type Stamp = (SystemTime, u64);
fn stamp(meta: &fs::Metadata) -> io::Result<Stamp> {
    Ok((meta.modified()?, meta.len()))
}

#[derive(Default)]
struct Index {
    logs: HashMap<PathBuf, (Stamp, Option<Summary>)>,
    title_bytes: usize,
}

impl Index {
    fn remove(&mut self, path: &Path) {
        if let Some((_, Some(row))) = self.logs.remove(path) {
            self.title_bytes -= row.title.len();
        }
    }

    fn remember(&mut self, path: &Path, version: Stamp, row: &Option<Summary>) {
        self.remove(path);
        // A legacy title can contain an entire first prompt. Bound retained
        // bytes independently of the number of sessions, without truncating search.
        let bytes = row.as_ref().map_or(0, |r| r.title.len());
        if bytes > MAX_TITLE_BYTES {
            return;
        }
        while self.logs.len() >= MAX_LOGS || self.title_bytes + bytes > MAX_TITLE_BYTES {
            let key = self.logs.keys().next().unwrap().clone();
            self.remove(&key);
        }
        self.title_bytes += bytes;
        self.logs.insert(path.to_owned(), (version, row.clone()));
    }
}

fn summary(index: &Mutex<Index>, path: &Path, meta: fs::Metadata) -> Result<Option<Summary>> {
    let version = stamp(&meta).map_err(closed)?;
    if let Some((_, row)) = index
        .lock()
        .map_err(closed)?
        .logs
        .get(path)
        .filter(|(v, _)| *v == version)
    {
        return Ok(row.clone());
    }
    // Do not hold the shared lock across disk I/O. A concurrent append must
    // never leave a partial summary cached under the new version.
    let file = fs::File::open(path).map_err(closed)?;
    let row = scan(BufReader::new(&file), meta.len()).map_err(closed)?;
    if file.metadata().and_then(|m| stamp(&m)).ok() == Some(version) {
        index.lock().map_err(closed)?.remember(path, version, &row);
    }
    Ok(row)
}

#[derive(Deserialize)]
struct Event<'a> {
    #[serde(default, borrow)]
    kind: Cow<'a, str>,
    #[serde(default)]
    time: Value,
}

#[derive(Deserialize)]
struct Title {
    text: String,
}

fn scan(mut reader: impl BufRead + Seek, len: u64) -> io::Result<Option<Summary>> {
    let mut first_user = None;
    let mut time = 0;
    let mut line = Vec::new();
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line)? == 0 {
            break;
        }
        let Ok(event) = serde_json::from_slice::<Event>(&line) else {
            continue;
        };
        time = event.time.as_i64().unwrap_or(0);
        let explicit = event.kind == "title";
        if explicit || (event.kind == "user" && first_user.is_none()) {
            let Ok(Title { text }) = serde_json::from_slice(&line) else {
                continue;
            };
            if explicit {
                let time = last_time(&mut reader, len)?.unwrap_or(time);
                return Ok(Some(Summary { title: text, time }));
            }
            first_user = Some(text);
        }
    }
    Ok(first_user.map(|title| Summary { title, time }))
}

fn last_time(reader: &mut (impl BufRead + Seek), len: u64) -> io::Result<Option<i64>> {
    fn read(reader: &mut impl BufRead) -> io::Result<Option<i64>> {
        let mut time = None;
        for line in reader.split(b'\n') {
            if let Ok(event) = serde_json::from_slice::<Event>(&line?) {
                time = Some(event.time.as_i64().unwrap_or(0));
            }
        }
        Ok(time)
    }
    // After the first explicit title only the last valid event matters.
    // A long final record or interrupted write can span the entire tail.
    let start = reader.stream_position()?;
    if len.saturating_sub(start) > TAIL_BYTES {
        reader.seek(SeekFrom::Start(len - TAIL_BYTES))?;
        reader.skip_until(b'\n')?;
        if let Some(time) = read(reader)? {
            return Ok(Some(time));
        }
        reader.seek(SeekFrom::Start(start))?;
    }
    read(reader)
}

pub(super) fn list(history: &History) -> Result<Vec<Value>> {
    static INDEX: LazyLock<Mutex<Index>> = LazyLock::new(Mutex::default);
    let mut rows = Vec::new();
    let mut seen = HashSet::new();
    for entry in std::iter::once(&history.dir)
        .chain(&history.legacy)
        .flat_map(fs::read_dir)
        .flatten()
        .flatten()
    {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("jsonl") {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if valid_id(id).is_err() || !seen.insert(id.to_owned()) {
            continue;
        }
        let meta = entry.metadata().map_err(closed)?;
        if meta.is_file() {
            if let Some(row) = summary(&INDEX, &path, meta)? {
                rows.push(json!({"session":id,"title":row.title,"time":row.time}));
            }
        }
    }
    rows.sort_by_key(|r| std::cmp::Reverse(r["time"].as_i64().unwrap_or(0)));
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Cursor, Read},
        time::{Duration, UNIX_EPOCH},
    };
    use uuid::Uuid;

    #[test]
    fn list_prefers_current_log_without_migrating_legacy_sessions() {
        let root = tempfile::tempdir().unwrap();
        let history = History {
            dir: root.path().join("current"),
            legacy: vec![root.path().join("legacy")],
        };
        let old = &history.legacy[0];
        fs::create_dir(&history.dir).unwrap();
        fs::create_dir(old).unwrap();
        let id = Uuid::new_v4();
        let other = Uuid::new_v4();
        let file = format!("{id}.jsonl");
        let legacy = format!("{other}.jsonl");
        let prompt = r#"{"kind":"user","text":"首条提问","time":9}
{"kind":"user","text":"下一条","time":12}"#;
        fs::write(old.join(&file), prompt).unwrap();
        fs::write(old.join(&legacy), prompt).unwrap();
        fs::write(old.join("invalid.jsonl"), prompt).unwrap();
        fs::write(
            history.dir.join(&file),
            r#"{"kind":"user","text":"内容","time":2}
{"kind":"title","text":"正式标题","time":3}
{"kind":"title","text":"后续标题","time":4}
{"kind":"result","time":5}
{"kind":"assistant","time":6"#,
        )
        .unwrap();
        assert_eq!(
            list(&history).unwrap(),
            vec![
                json!({"session":other,"title":"首条提问","time":12}),
                json!({"session":id,"title":"正式标题","time":5}),
            ]
        );
        assert!(!history.dir.join(&legacy).exists());
        fs::remove_file(old.join(legacy)).unwrap();
        assert_eq!(list(&history).unwrap().len(), 1);
    }

    #[test]
    fn hits_do_not_open_logs_and_either_stamp_change_invalidates_them() {
        let root = tempfile::tempdir().unwrap();
        let index = Mutex::new(Index::default());
        let name = "session.jsonl";
        let path = root.path().join(name);
        let other = root.path().join("other_account").join(name);
        let when = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        let write = |p: &Path, text: &str, time| {
            fs::write(p, text).unwrap();
            fs::File::options()
                .write(true)
                .open(p)
                .unwrap()
                .set_modified(time)
                .unwrap();
        };
        let title = |p: &Path| {
            summary(&index, p, fs::metadata(p).unwrap())
                .unwrap()
                .unwrap()
                .title
        };
        write(&path, r#"{"kind":"user","text":"A"}"#, when);
        assert_eq!(title(&path), "A");
        // Hand in the directory snapshot from before removal. A fresh open would fail.
        let snapshot = fs::metadata(&path).unwrap();
        fs::remove_file(&path).unwrap();
        assert_eq!(
            summary(&index, &path, snapshot).unwrap().unwrap().title,
            "A"
        );
        fs::create_dir(other.parent().unwrap()).unwrap();
        write(&other, r#"{"kind":"user","text":"B"}"#, when);
        assert_eq!(title(&other), "B");
        let later = when + Duration::from_secs(60);
        write(&path, r#"{"kind":"user","text":"C"}"#, later);
        assert_eq!(title(&path), "C");
        write(&path, r#"{"kind":"user","text":"CC"}"#, later);
        assert_eq!(title(&path), "CC");
        assert_eq!(index.lock().unwrap().title_bytes, 3);
    }

    #[test]
    fn first_title_skips_long_body_and_recovers_a_long_final_record() {
        struct Counted(Cursor<Vec<u8>>, usize);
        impl Read for Counted {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                let n = self.0.read(buf)?;
                self.1 += n;
                Ok(n)
            }
        }
        impl Seek for Counted {
            fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
                self.0.seek(pos)
            }
        }
        let mut log = format!(
            "{}\n{}\n",
            json!({"kind":"title","text":"标题","time":1}),
            json!({"kind":"assistant","text":"x".repeat(512*1024),"time":2})
        );
        let row = scan(Cursor::new(log.as_bytes()), log.len() as u64)
            .unwrap()
            .unwrap();
        assert_eq!(row.time, 2);
        log.push_str("{\"kind\":\"boundary\",\"time\":3}\n{\"time\":4");
        let len = log.len() as u64;
        let mut reader = Counted(Cursor::new(log.into_bytes()), 0);
        let row = scan(BufReader::new(&mut reader), len).unwrap().unwrap();
        assert_eq!(row.time, 3);
        assert!(reader.1 < 64 * 1024, "read {} bytes", reader.1);
    }

    #[test]
    fn retained_session_count_and_title_bytes_are_bounded() {
        let mut index = Index::default();
        let version = (UNIX_EPOCH, 0);
        for n in 0..=MAX_LOGS {
            index.remember(Path::new(&n.to_string()), version, &None);
        }
        assert_eq!(index.logs.len(), MAX_LOGS);
        let row = Some(Summary {
            title: "x".repeat(MAX_TITLE_BYTES / 2 + 1),
            time: 0,
        });
        index.remember(Path::new("one"), version, &row);
        index.remember(Path::new("two"), version, &row);
        assert_eq!(index.title_bytes, MAX_TITLE_BYTES / 2 + 1);
        assert!(index.logs.contains_key(Path::new("two")));
    }
}
