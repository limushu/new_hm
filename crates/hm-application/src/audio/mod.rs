//! Shared audio sessions for recording, dictation, transcription and workspace
//! replacement. Lock order: dictation, recording, speech, then the workspace.
pub mod dictation;
pub mod recording;
pub mod speech;

use crate::{
    dictation::{DictationService, DictationSnapshot},
    recording::RecordingService,
    speech::{audio_source, SpeechService},
    workspace::WorkspaceCell,
};
use hm_core::MaterialTarget;
use hm_runtime::{
    platform::{
        DriverError, DriverResult, RecordingDriver, RecordingState, RecordingSupport, SpeechDriver,
        SpeechSnapshot, SpeechSupport,
    },
    Capability, RuntimeManifest,
};
use std::sync::{Arc, Mutex, MutexGuard};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureBackends {
    native: RecordingSupport,
    webview_fallback: bool,
}
pub struct AudioService {
    manifest: Arc<RuntimeManifest>,
    webview_fallback: bool,
    recording: Mutex<RecordingService>,
    speech: Mutex<SpeechService>,
    dictation: Mutex<DictationService>,
}

impl AudioService {
    pub fn new(
        manifest: Arc<RuntimeManifest>,
        recording: Box<dyn RecordingDriver>,
        speech: Box<dyn SpeechDriver>,
        webview_fallback: bool,
    ) -> Self {
        Self {
            manifest,
            webview_fallback,
            recording: Mutex::new(RecordingService::new(recording)),
            speech: Mutex::new(SpeechService::new(speech)),
            dictation: Mutex::default(),
        }
    }
    fn capture(&self) -> DriverResult<MutexGuard<'_, RecordingService>> {
        self.recording
            .lock()
            .map_err(|_| DriverError::invalid_state("recording_unavailable"))
    }
    fn speech(&self) -> DriverResult<MutexGuard<'_, SpeechService>> {
        self.speech
            .lock()
            .map_err(|_| DriverError::invalid_state("speech_unavailable"))
    }
    fn input<T>(
        &self,
        action: impl FnOnce(
            &mut DictationService,
            &mut RecordingService,
            &mut SpeechService,
        ) -> DriverResult<T>,
    ) -> DriverResult<T> {
        let mut input = self
            .dictation
            .lock()
            .map_err(|_| DriverError::invalid_state("dictation_unavailable"))?;
        let mut capture = self.capture()?;
        let mut speech = self.speech()?;
        action(&mut input, &mut capture, &mut speech)
    }
    pub(crate) fn while_idle<T>(
        &self,
        busy: &str,
        action: impl FnOnce() -> DriverResult<T>,
    ) -> DriverResult<T> {
        // Preserve the exclusion until commit. A separate is_idle() check would
        // allow a new recording to start between the check and replacement.
        let capture = self
            .recording
            .try_lock()
            .map_err(|_| DriverError::invalid_state(busy))?;
        let speech = self
            .speech
            .try_lock()
            .map_err(|_| DriverError::invalid_state(busy))?;
        if capture.state().is_some() || speech.has_pending() {
            return Err(DriverError::invalid_state(busy));
        }
        action()
    }

    pub fn capture_backends(&self) -> DriverResult<CaptureBackends> {
        Ok(CaptureBackends {
            native: self.capture()?.support(),
            webview_fallback: self.webview_fallback,
        })
    }
    pub fn start_recording(&self) -> DriverResult<()> {
        self.capture()?.start()
    }
    pub fn pause_recording(&self) -> DriverResult<()> {
        self.capture()?.pause()
    }
    pub fn resume_recording(&self) -> DriverResult<()> {
        self.capture()?.resume()
    }
    pub fn finish_recording(&self) -> DriverResult<String> {
        self.capture()?.finish()
    }
    pub fn cancel_recording(&self) -> DriverResult<()> {
        self.capture()?.cancel()
    }
    pub fn recording_state(&self) -> DriverResult<Option<RecordingState>> {
        Ok(self.capture()?.state())
    }
    pub fn archive_recording(
        &self,
        workspace: &WorkspaceCell,
        target: &MaterialTarget,
        name: &str,
    ) -> DriverResult<String> {
        let mut capture = self.capture()?;
        let store = workspace.lock()?;
        capture.archive(&store, target, name)
    }
    pub fn save_recording(
        &self,
        workspace: &WorkspaceCell,
        target: MaterialTarget,
        name: &str,
        bytes: &[u8],
    ) -> DriverResult<String> {
        self.manifest.require(Capability::RecordAudio)?;
        workspace
            .lock()?
            .save_recording(target, name, bytes)
            .map_err(crate::errors::core_error)
    }

    pub fn speech_support(&self, language: &str) -> DriverResult<SpeechSupport> {
        self.speech()?.support(language)
    }
    pub fn start_transcription(
        &self,
        workspace: &WorkspaceCell,
        id: &str,
        material: &str,
        language: &str,
    ) -> DriverResult<SpeechSnapshot> {
        let mut speech = self.speech()?;
        let source = {
            let store = workspace.lock()?;
            audio_source(&store, material)?
        };
        speech.start(id, source, language)
    }
    pub fn transcription_state(&self, id: &str) -> DriverResult<SpeechSnapshot> {
        self.speech()?.snapshot(id)
    }
    pub fn cancel_transcription(&self, id: &str) -> DriverResult<SpeechSnapshot> {
        self.speech()?.cancel(id)
    }
    pub fn discard_transcription(&self, id: &str) -> DriverResult<()> {
        self.speech()?.discard(id)
    }
    pub fn save_transcription(
        &self,
        workspace: &WorkspaceCell,
        id: &str,
        document: &str,
        name: &str,
        body: &str,
    ) -> DriverResult<String> {
        let speech = self.speech()?;
        let store = workspace.lock()?;
        speech.archive(&store, id, document, name, body)
    }

    pub fn start_dictation(&self, id: &str, language: &str) -> DriverResult<DictationSnapshot> {
        self.input(|d, r, s| d.start(r, s, id, language))
    }
    pub fn finish_dictation(&self, id: &str) -> DriverResult<DictationSnapshot> {
        self.input(|d, r, s| d.finish(r, s, id))
    }
    pub fn dictation_state(&self, id: &str) -> DriverResult<DictationSnapshot> {
        self.input(|d, r, s| d.snapshot(r, s, id))
    }
    pub fn stop_dictation_transcription(&self, id: &str) -> DriverResult<DictationSnapshot> {
        self.input(|d, _, s| d.stop(s, id))
    }
    pub fn discard_dictation(&self, id: &str) -> DriverResult<()> {
        self.input(|d, r, s| d.discard(r, s, id))
    }
}
