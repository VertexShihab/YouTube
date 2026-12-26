//! Feature 2 (media keys / Windows media overlay) + feature 19
//! (keep screen on while playing), native side.
//!
//! The renderer (yt-media.js) mirrors the live session here through
//! `media_session_update`; on Windows this owns a System Media
//! Transport Controls session (via souvlaki) bound to the main
//! window, so hardware media keys and the volume-flyout overlay
//! show title / channel / artwork / position and answer play,
//! pause, stop, next, previous and seek. Button presses come back
//! to the renderer as `media:key` events
//! `{action, seekSecs, positionSecs}`.
//!
//! `keep_awake_set` holds ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED
//! (SetThreadExecutionState) while playback runs, so the display
//! does not sleep mid-video even when the window is hidden to the
//! tray with the mini player up — the case a page WakeLock cannot
//! cover. It is the native mirror of the renderer's WakeLock.
//!
//! Both live on one dedicated thread: souvlaki's MediaControls is
//! not Send, and an execution state belongs to the thread that set
//! it, so that thread must stay alive while either is held.
//! Commands only send it messages. Off Windows both commands are
//! no-ops reporting `false` (the page Media Session / WakeLock
//! remain in charge there).

use serde::{Deserialize, Serialize};
use std::sync::Mutex;

/// Renderer -> native session snapshot (yt-media.js nativePayload).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaPayload {
    pub title: String,
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default)]
    pub artwork: String,
    #[serde(default)]
    pub duration_secs: f64,
    #[serde(default)]
    pub position_secs: f64,
    #[serde(default)]
    pub playing: bool,
}

/// Native -> renderer media-key event (`media:key`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MediaKeyEvent {
    action: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    seek_secs: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    position_secs: Option<f64>,
}

enum Msg {
    Update(Option<MediaPayload>),
    KeepAwake(bool),
}

/// Managed state: the media thread's sender, spawned lazily on the
/// first command that needs it (it needs the main window's HWND).
#[derive(Default)]
pub struct MediaSessionState {
    tx: Mutex<Option<std::sync::mpsc::Sender<Msg>>>,
}

impl MediaSessionState {
    fn send(&self, app: &tauri::AppHandle, window: &tauri::Window, msg: Msg) -> bool {
        let mut slot = self.tx.lock().unwrap();
        if slot.is_none() {
            *slot = spawn_media_thread(app, window);
        }
        match slot.as_ref() {
            Some(tx) => tx.send(msg).is_ok(),
            None => false,
        }
    }
}

/// Mirror the live session to the OS overlay. `None` clears it
/// (session closed / media-keys pref off). Returns whether a
/// native session is live — the renderer clears its page
/// Media Session when this is true (one owner for the keys).
#[tauri::command]
pub fn media_session_update(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, MediaSessionState>,
    payload: Option<MediaPayload>,
) -> bool {
    state.send(&app, &window, Msg::Update(payload))
}

/// Hold / release the native keep-screen-on state. Returns whether
/// the native side took it (false off Windows).
#[tauri::command]
pub fn keep_awake_set(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, MediaSessionState>,
    on: bool,
) -> bool {
    state.send(&app, &window, Msg::KeepAwake(on))
}

#[cfg(not(target_os = "windows"))]
fn spawn_media_thread(
    _app: &tauri::AppHandle,
    _window: &tauri::Window,
) -> Option<std::sync::mpsc::Sender<Msg>> {
    None
}

#[cfg(target_os = "windows")]
fn spawn_media_thread(
    app: &tauri::AppHandle,
    window: &tauri::Window,
) -> Option<std::sync::mpsc::Sender<Msg>> {
    use tauri::Emitter;

    // HWND as usize so it can cross to the media thread; souvlaki
    // wants it back as *mut c_void.
    let hwnd = window.hwnd().ok()?.0 as usize;
    let (tx, rx) = std::sync::mpsc::channel::<Msg>();
    let app = app.clone();
    std::thread::Builder::new()
        .name("media-session".into())
        .spawn(move || {
            use souvlaki::{
                MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition,
                PlatformConfig, SeekDirection,
            };
            use std::time::Duration;

            let config = PlatformConfig {
                dbus_name: "youtube_desktop",
                display_name: "YouTube",
                hwnd: Some(hwnd as *mut std::ffi::c_void),
            };
            let mut controls = match MediaControls::new(config) {
                Ok(c) => c,
                Err(_) => return, // no SMTC: page session stays owner
            };
            let emit_app = app.clone();
            let _ = controls.attach(move |event: MediaControlEvent| {
                let payload = match event {
                    MediaControlEvent::Play => MediaKeyEvent {
                        action: "play",
                        seek_secs: None,
                        position_secs: None,
                    },
                    MediaControlEvent::Pause => MediaKeyEvent {
                        action: "pause",
                        seek_secs: None,
                        position_secs: None,
                    },
                    MediaControlEvent::Toggle => MediaKeyEvent {
                        action: "toggle",
                        seek_secs: None,
                        position_secs: None,
                    },
                    MediaControlEvent::Next => MediaKeyEvent {
                        action: "nexttrack",
                        seek_secs: None,
                        position_secs: None,
                    },
                    MediaControlEvent::Previous => MediaKeyEvent {
                        action: "previoustrack",
                        seek_secs: None,
                        position_secs: None,
                    },
                    MediaControlEvent::Stop => MediaKeyEvent {
                        action: "stop",
                        seek_secs: None,
                        position_secs: None,
                    },
                    // Seek carries no amount (undetermined): use the
                    // player's standard 10s nudge.
                    MediaControlEvent::Seek(direction) => {
                        let signed = match direction {
                            SeekDirection::Forward => 10.0,
                            SeekDirection::Backward => -10.0,
                        };
                        MediaKeyEvent {
                            action: if signed < 0.0 {
                                "seekbackward"
                            } else {
                                "seekforward"
                            },
                            seek_secs: Some(signed),
                            position_secs: None,
                        }
                    }
                    MediaControlEvent::SeekBy(direction, by) => {
                        let secs = by.as_secs_f64();
                        let signed = match direction {
                            SeekDirection::Forward => secs,
                            SeekDirection::Backward => -secs,
                        };
                        MediaKeyEvent {
                            action: if signed < 0.0 {
                                "seekbackward"
                            } else {
                                "seekforward"
                            },
                            seek_secs: Some(signed),
                            position_secs: None,
                        }
                    }
                    MediaControlEvent::SetPosition(MediaPosition(at)) => MediaKeyEvent {
                        action: "seekto",
                        seek_secs: None,
                        position_secs: Some(at.as_secs_f64()),
                    },
                    // Raise / Quit / OpenUri: nothing to do in-player.
                    _ => return,
                };
                let _ = emit_app.emit_to("main", "media:key", payload);
            });

            // Last metadata pushed, so the ~1s position syncs do not
            // re-upload artwork / reset the overlay tile each time.
            let mut last_meta: Option<(String, String, String, u64)> = None;
            while let Ok(msg) = rx.recv() {
                match msg {
                    Msg::Update(None) => {
                        last_meta = None;
                        let _ = controls.set_playback(MediaPlayback::Stopped);
                        let _ = controls.set_metadata(MediaMetadata::default());
                    }
                    Msg::Update(Some(p)) => {
                        let meta_key = (
                            p.title.clone(),
                            p.artist.clone(),
                            p.artwork.clone(),
                            p.duration_secs.max(0.0) as u64,
                        );
                        if last_meta.as_ref() != Some(&meta_key) {
                            last_meta = Some(meta_key);
                            let _ = controls.set_metadata(MediaMetadata {
                                title: Some(&p.title),
                                artist: Some(&p.artist),
                                album: if p.album.is_empty() {
                                    None
                                } else {
                                    Some(&p.album)
                                },
                                cover_url: if p.artwork.is_empty() {
                                    None
                                } else {
                                    Some(&p.artwork)
                                },
                                duration: if p.duration_secs > 0.0 {
                                    Some(Duration::from_secs_f64(p.duration_secs))
                                } else {
                                    None
                                },
                            });
                        }
                        let progress = Some(MediaPosition(Duration::from_secs_f64(
                            p.position_secs.max(0.0),
                        )));
                        let _ = controls.set_playback(if p.playing {
                            MediaPlayback::Playing { progress }
                        } else {
                            MediaPlayback::Paused { progress }
                        });
                    }
                    Msg::KeepAwake(on) => set_keep_awake(on),
                }
            }
            // Sender dropped (app exit): free the display either way.
            set_keep_awake(false);
        })
        .ok()?;
    Some(tx)
}

/// ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED while
/// playing; plain ES_CONTINUOUS releases it. Must run on the media
/// thread — the state is per-thread.
#[cfg(target_os = "windows")]
fn set_keep_awake(on: bool) {
    use windows::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
    };
    let flags = if on {
        ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED
    } else {
        ES_CONTINUOUS
    };
    unsafe {
        let _ = SetThreadExecutionState(flags);
    }
}
