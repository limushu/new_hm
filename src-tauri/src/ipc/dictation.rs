use hm_application::{audio::AudioService, dictation::DictationSnapshot};
use hm_runtime::platform::DriverResult;
use tauri::State;
#[tauri::command(async)]
pub fn start_dictation(
    audio: State<'_, AudioService>,
    id: String,
    language: String,
) -> DriverResult<DictationSnapshot> {
    audio.start_dictation(&id, &language)
}
#[tauri::command(async)]
pub fn finish_dictation(
    audio: State<'_, AudioService>,
    id: String,
) -> DriverResult<DictationSnapshot> {
    audio.finish_dictation(&id)
}
#[tauri::command(async)]
pub fn dictation_state(
    audio: State<'_, AudioService>,
    id: String,
) -> DriverResult<DictationSnapshot> {
    audio.dictation_state(&id)
}
#[tauri::command(async)]
pub fn stop_dictation_transcription(
    audio: State<'_, AudioService>,
    id: String,
) -> DriverResult<DictationSnapshot> {
    audio.stop_dictation_transcription(&id)
}
#[tauri::command(async)]
pub fn discard_dictation(audio: State<'_, AudioService>, id: String) -> DriverResult<()> {
    audio.discard_dictation(&id)
}
