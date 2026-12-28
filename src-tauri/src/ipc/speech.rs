use crate::AppState;
use hm_application::audio::AudioService;
use hm_runtime::platform::{DriverError, SpeechSnapshot, SpeechSupport};
use tauri::State;

#[tauri::command(async)]
pub fn speech_support(
    state: State<'_, AudioService>,
    language: String,
) -> Result<SpeechSupport, DriverError> {
    state.speech_support(&language)
}
#[tauri::command(async)]
pub fn start_transcription(
    speech: State<'_, AudioService>,
    state: State<'_, AppState>,
    id: String,
    material_id: String,
    language: String,
) -> Result<SpeechSnapshot, DriverError> {
    speech.start_transcription(&state.0, &id, &material_id, &language)
}
#[tauri::command(async)]
pub fn transcription_state(
    state: State<'_, AudioService>,
    id: String,
) -> Result<SpeechSnapshot, DriverError> {
    state.transcription_state(&id)
}
#[tauri::command(async)]
pub fn cancel_transcription(
    state: State<'_, AudioService>,
    id: String,
) -> Result<SpeechSnapshot, DriverError> {
    state.cancel_transcription(&id)
}
#[tauri::command(async)]
pub fn discard_transcription(
    state: State<'_, AudioService>,
    id: String,
) -> Result<(), DriverError> {
    state.discard_transcription(&id)
}
#[tauri::command(async)]
pub fn save_transcription(
    speech: State<'_, AudioService>,
    state: State<'_, AppState>,
    id: String,
    document_id: String,
    name: String,
    body: String,
) -> Result<String, DriverError> {
    speech.save_transcription(&state.0, &id, &document_id, &name, &body)
}
