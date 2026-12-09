use hm_runtime::platform::*;
use std::io::Read;
use std::sync::mpsc::{channel, Sender};
/// MCI device ownership stays on one OS thread across Tauri's worker pool.
struct Device(Sender<(String, Sender<DriverResult<()>>)>);
impl Device {
    fn new() -> DriverResult<Self> {
        let (tx, rx) = channel::<(String, Sender<DriverResult<()>>)>();
        std::thread::Builder::new()
            .name("anjian-wave-capture".into())
            .spawn(move || {
                let mut opened = false;
                for (cmd, reply) in rx {
                    let result = mci(&cmd);
                    if result.is_ok() {
                        if cmd.starts_with("open ") {
                            opened = true
                        } else if cmd.starts_with("close ") {
                            opened = false
                        }
                    }
                    let _ = reply.send(result);
                }
                if opened {
                    let _ = mci("close anjianCapture");
                }
            })?;
        Ok(Self(tx))
    }
    fn send(&self, cmd: &str) -> DriverResult<()> {
        let (tx, rx) = channel();
        self.0
            .send((cmd.into(), tx))
            .map_err(|_| DriverError::invalid_state("windows_microphone_unavailable"))?;
        rx.recv()
            .map_err(|_| DriverError::invalid_state("windows_microphone_unavailable"))?
    }
}
use windows_sys::Win32::Media::{Audio::waveInGetNumDevs, Multimedia::mciSendStringW};
pub struct Microphone;
fn mci(cmd: &str) -> DriverResult<()> {
    let wide: Vec<u16> = cmd.encode_utf16().chain(Some(0)).collect();
    if unsafe { mciSendStringW(wide.as_ptr(), std::ptr::null_mut(), 0, std::ptr::null_mut()) } == 0
    {
        Ok(())
    } else {
        Err(DriverError::invalid_state("windows_microphone_unavailable"))
    }
}
impl RecordingDriver for Microphone {
    fn support(&self) -> RecordingSupport {
        RecordingSupport {
            capture: unsafe { waveInGetNumDevs() } > 0,
            pause: true,
        }
    }
    fn start(&self) -> DriverResult<Box<dyn RecordingSession>> {
        let dir = tempfile::tempdir()?;
        let device = Device::new()?;
        device.send("open new type waveaudio alias anjianCapture")?;
        let session = Capture {
            device,
            dir,
            state: RecordingState::Recording,
            open: true,
        };
        session.device.send("set anjianCapture time format milliseconds bitspersample 16 channels 1 samplespersec 16000 bytespersec 32000 alignment 2")?;
        session.device.send("record anjianCapture")?;
        Ok(Box::new(session))
    }
}
struct Capture {
    device: Device,
    dir: tempfile::TempDir,
    state: RecordingState,
    open: bool,
}
struct Audio(tempfile::NamedTempFile);
impl Document for Audio {
    fn name(&self) -> &str {
        "recording.wav"
    }
    fn open(&mut self) -> DriverResult<Box<dyn Read + '_>> {
        Ok(Box::new(self.0.reopen()?))
    }
}
impl RecordingSession for Capture {
    fn state(&self) -> RecordingState {
        self.state
    }
    fn pause(&mut self) -> DriverResult<()> {
        self.device.send("pause anjianCapture")?;
        self.state = RecordingState::Paused;
        Ok(())
    }
    fn resume(&mut self) -> DriverResult<()> {
        self.device.send("record anjianCapture")?;
        self.state = RecordingState::Recording;
        Ok(())
    }
    fn finish(&mut self) -> DriverResult<Box<dyn Document>> {
        if matches!(self.state, RecordingState::Recording) {
            self.pause()?
        }
        let path = self.dir.path().join("capture.wav");
        self.device
            .send(&format!("save anjianCapture \"{}\"", path.display()))?;
        let mut file = tempfile::NamedTempFile::new()?;
        std::io::copy(&mut std::fs::File::open(path)?, &mut file)?;
        self.cancel()?;
        Ok(Box::new(Audio(file)))
    }
    fn cancel(&mut self) -> DriverResult<()> {
        if self.open {
            self.device.send("close anjianCapture")?;
            self.open = false
        }
        self.state = RecordingState::Finished;
        Ok(())
    }
}
impl Drop for Capture {
    fn drop(&mut self) {
        let _ = self.cancel();
    }
}
