use crate::AppState;
use hm_application::audio::{AudioService, CaptureBackends};
use hm_core::MaterialTarget;
use hm_runtime::platform::{DriverError, RecordingState as CaptureState};
use tauri::State;

#[tauri::command]
pub fn native_recording_support(
    state: State<'_, AudioService>,
) -> Result<CaptureBackends, DriverError> {
    state.capture_backends()
}
#[tauri::command(async)]
pub fn start_native_recording(state: State<'_, AudioService>) -> Result<(), DriverError> {
    state.start_recording()
}
#[tauri::command(async)]
pub fn pause_native_recording(state: State<'_, AudioService>) -> Result<(), DriverError> {
    state.pause_recording()
}
#[tauri::command(async)]
pub fn resume_native_recording(state: State<'_, AudioService>) -> Result<(), DriverError> {
    state.resume_recording()
}
#[tauri::command(async)]
pub fn finish_native_recording(state: State<'_, AudioService>) -> Result<String, DriverError> {
    state.finish_recording()
}
#[tauri::command(async)]
pub fn cancel_native_recording(state: State<'_, AudioService>) -> Result<(), DriverError> {
    state.cancel_recording()
}
#[tauri::command(async)]
pub fn native_recording_state(
    state: State<'_, AudioService>,
) -> Result<Option<CaptureState>, DriverError> {
    state.recording_state()
}
#[tauri::command(async)]
pub fn archive_native_recording(
    recording: State<'_, AudioService>,
    state: State<'_, AppState>,
    target: MaterialTarget,
    name: String,
) -> Result<String, DriverError> {
    recording.archive_recording(&state.0, &target, &name)
}

#[tauri::command(async)]
pub fn save_recording(
    audio: State<'_, AudioService>,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<String, DriverError> {
    let headers = request.headers();
    let target: MaterialTarget = serde_json::from_str(
        headers
            .get("x-hm-target")
            .ok_or_else(|| DriverError::invalid_state("recording_target_missing"))?
            .to_str()
            .map_err(|_| DriverError::invalid_state("recording_target_invalid"))?,
    )
    .map_err(|_| DriverError::invalid_state("recording_target_invalid"))?;
    let encoded = headers
        .get("x-hm-name")
        .ok_or_else(|| DriverError::invalid_state("recording_name_missing"))?
        .to_str()
        .map_err(|_| DriverError::invalid_state("recording_name_invalid"))?;
    let name: String = serde_json::from_str(encoded)
        .map_err(|_| DriverError::invalid_state("recording_name_invalid"))?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(DriverError::invalid_state("recording_data_invalid"));
    };
    audio.save_recording(&state.0, target, &name, bytes)
}
