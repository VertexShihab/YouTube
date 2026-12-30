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
//!
//! Keep-awake must not depend on SMTC succeeding: if the media
//! controls cannot be created (or attaching the button handler
//! fails), the thread still runs and answers keep-awake, and
//! `media_session_update` reports `false` so the renderer keeps
//! its page Media Session as the one owner of the keys. Reporting
//! success before SMTC exists would clear the page session and
//! leave nobody owning the keys.

use serde::Deserialize;
#[cfg(target_os = "windows")]
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// Renderer -> native session snapshot (yt-media.js nativePayload).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
// Fields are read only by the Windows SMTC thread; off Windows the
// payload is accepted and dropped, so they look dead there.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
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
#[cfg(target_os = "windows")]
struct MediaKeyEvent {
    action: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    seek_secs: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    position_secs: Option<f64>,
}

#[derive(Clone)]
// The Update payload is consumed only by the Windows SMTC thread.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
enum Msg {
    Update(Option<MediaPayload>),
    KeepAwake(bool),
}

/// Longest duration/position the overlay is told about. A live
/// stream's `video.duration` is Infinity in the page, and
/// `Duration::from_secs_f64` panics on non-finite or overflowing
/// input — one such payload used to kill the media thread, which
/// also stranded keep-awake in whatever state it was in.
#[cfg(any(target_os = "windows", test))]
const MAX_SECS: f64 = 30.0 * 24.0 * 3600.0;

/// A finite, non-negative, bounded seconds value from whatever
/// the renderer sent (NaN and negatives become 0).
#[cfg(any(target_os = "windows", test))]
fn safe_secs(secs: f64) -> f64 {
    if secs.is_finite() {
        secs.clamp(0.0, MAX_SECS)
    } else {
        0.0
    }
}

/// Position clamped into the duration when the duration is known
/// (SMTC rejects a position past the end); unbounded otherwise.
#[cfg(any(target_os = "windows", test))]
fn safe_position(position_secs: f64, duration_secs: f64) -> f64 {
    let position = safe_secs(position_secs);
    let duration = safe_secs(duration_secs);
    if duration > 0.0 {
        position.min(duration)
    } else {
        position
    }
}

/// Managed state: the media thread's sender, spawned lazily on the
/// first command that needs it (it needs the main window's HWND),
/// plus whether that thread's SMTC session actually came up.
#[derive(Default)]
pub struct MediaSessionState {
    tx: Mutex<Option<std::sync::mpsc::Sender<Msg>>>,
    smtc_live: Arc<AtomicBool>,
    /// Last keep-awake state asked for. The execution state is
    /// per-thread, so a respawned thread starts with it off; the
    /// renderer only sends keep-awake on change, so the respawn
    /// path replays this or the display could sleep mid-video
    /// after a media-thread death.
    keep_awake: AtomicBool,
}

impl MediaSessionState {
    /// Sends one message, spawning (or respawning, after a thread
    /// death) the media thread as needed. `want_live` is for
    /// session updates: they only report success once SMTC is
    /// really up, so the renderer does not clear its page session
    /// for a native session that does not exist. Keep-awake only
    /// needs the thread, SMTC or not.
    fn send(&self, app: &tauri::AppHandle, window: &tauri::Window, msg: Msg, want_live: bool) -> bool {
        if let Msg::KeepAwake(on) = msg {
            self.keep_awake.store(on, Ordering::SeqCst);
        }
        let mut slot = self.tx.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_none() {
            *slot = spawn_media_thread(app, window, Arc::clone(&self.smtc_live));
        }
        let Some(tx) = slot.as_ref() else {
            return false;
        };
        if tx.send(msg.clone()).is_ok() {
            return !want_live || self.smtc_live.load(Ordering::SeqCst);
        }
        // Thread died: drop the stale sender and respawn, then
        // deliver this message to the new thread. Retrying matters
        // for keep-awake, which the renderer only sends on change
        // — a lost "on" would never be re-sent. (The renderer's
        // ~1s session sync would recover an update on its own.)
        *slot = None;
        self.smtc_live.store(false, Ordering::SeqCst);
        *slot = spawn_media_thread(app, window, Arc::clone(&self.smtc_live));
        match slot.as_ref() {
            Some(tx) => {
                if self.keep_awake.load(Ordering::SeqCst)
                    && !matches!(msg, Msg::KeepAwake(_))
                {
                    let _ = tx.send(Msg::KeepAwake(true));
                }
                tx.send(msg).is_ok() && (!want_live || self.smtc_live.load(Ordering::SeqCst))
            }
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
    state.send(&app, &window, Msg::Update(payload), true)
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
    state.send(&app, &window, Msg::KeepAwake(on), false)
}

#[cfg(not(target_os = "windows"))]
fn spawn_media_thread(
    _app: &tauri::AppHandle,
    _window: &tauri::Window,
    _smtc_live: Arc<AtomicBool>,
) -> Option<std::sync::mpsc::Sender<Msg>> {
    None
}

#[cfg(target_os = "windows")]
fn spawn_media_thread(
    app: &tauri::AppHandle,
    window: &tauri::Window,
    smtc_live: Arc<AtomicBool>,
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
            // SMTC failure must not take keep-awake down with it:
            // controls stay None, updates are dropped, and
            // smtc_live stays false so the page session keeps the
            // keys.
            let mut controls = MediaControls::new(config).ok();
            if let Some(c) = controls.as_mut() {
                let emit_app = app.clone();
                let attached = c.attach(move |event: MediaControlEvent| {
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
                if attached.is_err() {
                    // Metadata would show but buttons would do
                    // nothing; the page session is the better owner.
                    controls = None;
                }
            }
            smtc_live.store(controls.is_some(), Ordering::SeqCst);

            // Last metadata pushed, so the ~1s position syncs do not
            // re-upload artwork / reset the overlay tile each time.
            let mut last_meta: Option<(String, String, String, u64)> = None;
            while let Ok(msg) = rx.recv() {
                match msg {
                    Msg::Update(None) => {
                        last_meta = None;
                        if let Some(c) = controls.as_mut() {
                            let _ = c.set_playback(MediaPlayback::Stopped);
                            let _ = c.set_metadata(MediaMetadata::default());
                        }
                    }
                    Msg::Update(Some(p)) => {
                        let Some(c) = controls.as_mut() else { continue };
                        let duration = safe_secs(p.duration_secs);
                        let meta_key = (
                            p.title.clone(),
                            p.artist.clone(),
                            p.artwork.clone(),
                            duration as u64,
                        );
                        if last_meta.as_ref() != Some(&meta_key) {
                            last_meta = Some(meta_key);
                            let _ = c.set_metadata(MediaMetadata {
                                title: if p.title.is_empty() { None } else { Some(&p.title) },
                                artist: if p.artist.is_empty() { None } else { Some(&p.artist) },
                                album: if p.album.is_empty() {
                                    None
                                } else {
                                    Some(&p.album)
                                },
                                // Only a real web URL is artwork SMTC
                                // can fetch; a data: or relative value
                                // would just fail inside souvlaki.
                                cover_url: if p.artwork.starts_with("https://")
                                    || p.artwork.starts_with("http://")
                                {
                                    Some(&p.artwork)
                                } else {
                                    None
                                },
                                duration: if duration > 0.0 {
                                    Some(Duration::from_secs_f64(duration))
                                } else {
                                    None
                                },
                            });
                        }
                        let progress = Some(MediaPosition(Duration::from_secs_f64(
                            safe_position(p.position_secs, p.duration_secs),
                        )));
                        let _ = c.set_playback(if p.playing {
                            MediaPlayback::Playing { progress }
                        } else {
                            MediaPlayback::Paused { progress }
                        });
                    }
                    Msg::KeepAwake(on) => set_keep_awake(on),
                }
            }
            // Sender dropped (app exit): free the display either way.
            smtc_live.store(false, Ordering::SeqCst);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_secs_bounds_non_finite_and_negative() {
        assert_eq!(safe_secs(f64::INFINITY), 0.0);
        assert_eq!(safe_secs(f64::NAN), 0.0);
        assert_eq!(safe_secs(-5.0), 0.0);
        assert_eq!(safe_secs(12.5), 12.5);
        assert_eq!(safe_secs(1e18), MAX_SECS);
        // The values that reach Duration::from_secs_f64 never panic.
        for v in [f64::INFINITY, f64::NAN, -1.0, 1e18, 0.0] {
            let _ = std::time::Duration::from_secs_f64(safe_secs(v));
            let _ = std::time::Duration::from_secs_f64(safe_position(v, v));
        }
    }

    #[test]
    fn safe_position_clamps_to_duration() {
        assert_eq!(safe_position(90.0, 60.0), 60.0);
        assert_eq!(safe_position(30.0, 60.0), 30.0);
        assert_eq!(safe_position(30.0, 0.0), 30.0);
        assert_eq!(safe_position(f64::INFINITY, 60.0), 0.0);
    }
}
