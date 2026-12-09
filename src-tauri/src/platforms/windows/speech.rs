use super::Worker;
use hm_runtime::platform::*;
use serde_json::json;
use std::sync::Mutex;
const SCRIPT: &str = include_str!("speech.ps1");
pub struct Speech;
fn status(phase: SpeechPhase) -> SpeechSnapshot {
    SpeechSnapshot {
        phase,
        total_seconds: 0.,
        completed_seconds: 0.,
        segments: vec![],
        partial: None,
        error: None,
    }
}
impl SpeechDriver for Speech {
    fn support(&self, language: &str) -> DriverResult<SpeechSupport> {
        let v = super::call(
            SCRIPT,
            json!({"op":"support","language":language}),
            "speech_unavailable",
        )?;
        let available = v["available"] == true;
        Ok(SpeechSupport {
            installed: true,
            on_device: available,
            available,
            authorization: if available { "granted" } else { "unavailable" }.into(),
        })
    }
    fn start(
        &self,
        _: &str,
        audio: &mut dyn Document,
        language: &str,
    ) -> DriverResult<Box<dyn SpeechJob>> {
        let dir = tempfile::tempdir()?;
        let ext = std::path::Path::new(audio.name())
            .extension()
            .and_then(|s| s.to_str())
            .filter(|s| s.len() <= 5 && s.bytes().all(|b| b.is_ascii_alphanumeric()))
            .unwrap_or("audio");
        let path = dir.path().join(format!("source.{ext}"));
        let mut file = std::fs::File::create(&path)?;
        std::io::copy(&mut audio.open()?, &mut file)?;
        drop(file);
        let worker = Worker::start(
            SCRIPT,
            &json!({"op":"recognize","language":language,"source":path,"output":dir.path().join("pcm.wav"),"journal":dir.path().join("recognized.jsonl")}),
        )?;
        Ok(Box::new(Job {
            inner: Mutex::new((Some(worker), status(SpeechPhase::Transcribing))),
            _dir: dir,
        }))
    }
}
struct Job {
    inner: Mutex<(Option<Worker>, SpeechSnapshot)>,
    _dir: tempfile::TempDir,
}
fn progress(dir: &std::path::Path) -> DriverResult<Option<SpeechSnapshot>> {
    let path = dir.join("recognized.jsonl");
    let Ok(file) = std::fs::File::open(path) else {
        return Ok(None);
    };
    if file.metadata()?.len() > 4 * 1024 * 1024 {
        return Err(DriverError::invalid_state("speech_result_invalid"));
    }
    use std::io::{BufRead, BufReader};
    let mut state = status(SpeechPhase::Transcribing);
    let mut reader = BufReader::new(file);
    let mut line = Vec::new();
    while reader.read_until(b'\n', &mut line)? > 0 {
        if !line.ends_with(b"\n") {
            break;
        }
        let part: SpeechSegment = serde_json::from_slice(&line)
            .map_err(|_| DriverError::invalid_state("speech_result_invalid"))?;
        state.completed_seconds = part.end_seconds;
        state.total_seconds = part.end_seconds;
        state.segments.push(part);
        line.clear()
    }
    state.validate()?;
    Ok(Some(state))
}
impl SpeechJob for Job {
    fn snapshot(&self) -> DriverResult<SpeechSnapshot> {
        let mut s = self
            .inner
            .lock()
            .map_err(|_| DriverError::invalid_state("speech_unavailable"))?;
        if let Some(w) = &mut s.0 {
            match w.poll("speech_unavailable") {
                Ok(None) => {
                    if let Some(partial) = progress(self._dir.path())? {
                        s.1 = partial
                    }
                }
                done => {
                    s.0.take();
                    s.1 = match done
                        .and_then(|v| {
                            serde_json::from_value::<SpeechSnapshot>(v.unwrap())
                                .map_err(|_| DriverError::invalid_state("speech_result_invalid"))
                        })
                        .and_then(|v| {
                            v.validate()?;
                            Ok(v)
                        }) {
                        Ok(v) => v,
                        Err(e) => SpeechSnapshot {
                            error: Some(e.code),
                            ..status(SpeechPhase::Failed)
                        },
                    }
                }
            }
        }
        Ok(s.1.clone())
    }
    fn cancel(&mut self) -> DriverResult<SpeechSnapshot> {
        let current = self.snapshot()?;
        let mut s = self.inner.lock().unwrap();
        if s.0.take().is_some() {
            if let Some(partial) = progress(self._dir.path())? {
                s.1 = partial
            }
            s.1.phase = SpeechPhase::Canceled;
            return Ok(s.1.clone());
        }
        Ok(current)
    }
}
