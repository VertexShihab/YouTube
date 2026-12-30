//! Main-window size/position/maximized restore (research item 25).
//!
//! Manual JSON in the app data directory (`window-state.json`) instead of
//! `tauri-plugin-window-state`: the plugin isn't a dependency, and this is
//! all the app needs — one window, logical units, clamped to the monitors
//! that are actually connected at launch.
//!
//! Rules:
//! - The saved rect is the *normal* (unmaximized) rect, and launch always
//!   restores windowed: maximized/fullscreen is never restored (Shihab
//!   2026-12-27: app opening fullscreen is a bug, not a feature).
//! - Fullscreen (F11), maximized and minimized geometry are never saved.
//!   A rect that still covers a whole monitor work area (saved during a
//!   maximize/F11 transition, before the OS flag flipped) is treated as
//!   poisoned on restore and shrunk back to a centered windowed rect.
//! - On restore the rect is clamped to a visible monitor work area: a
//!   window saved on a since-unplugged monitor is recentered on the first
//!   monitor, an oversized one shrinks to fit, and the title bar always
//!   stays reachable.
//! - Saves are debounced (a drag/resize fires a stream of events) and
//!   written via temp file + rename. Close saves immediately.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Window};
#[cfg(desktop)]
use tauri::Manager;

/// File inside the app data directory.
const FILE: &str = "window-state.json";

/// The config window's minimum size (`tauri.conf.json` minWidth/minHeight).
#[cfg(any(desktop, test))]
const MIN_WIDTH: f64 = 940.0;
#[cfg(any(desktop, test))]
const MIN_HEIGHT: f64 = 620.0;

/// How long geometry must settle before it is written.
const DEBOUNCE: Duration = Duration::from_millis(500);

/// A saved main-window placement, in logical units.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct WindowState {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub maximized: bool,
}

impl Default for WindowState {
    /// The config default (1440×900); position is wherever the OS put it.
    fn default() -> Self {
        Self { x: 0.0, y: 0.0, width: 1440.0, height: 900.0, maximized: false }
    }
}

impl WindowState {
    #[cfg(any(desktop, test))]
    fn is_sane(&self) -> bool {
        [self.x, self.y, self.width, self.height].iter().all(|v| v.is_finite()) && self.width > 0.0 && self.height > 0.0
    }
}

/// One monitor's work area, in logical units.
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg(any(desktop, test))]
pub struct MonitorRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Clamps `state` so the window is usable on `monitors` (work areas, first
/// = primary). Pure, so the geometry rules are unit-tested without a GUI.
#[cfg(any(desktop, test))]
pub fn clamp_to_monitors(state: WindowState, monitors: &[MonitorRect]) -> WindowState {
    let mut out = state;
    // Launch is always windowed, whatever an older build saved.
    out.maximized = false;
    out.width = out.width.max(MIN_WIDTH);
    out.height = out.height.max(MIN_HEIGHT);
    let Some(primary) = monitors.first() else {
        return out;
    };
    // The monitor the window overlaps most, if it meaningfully overlaps any.
    let overlap = |m: &MonitorRect| {
        let w = (out.x + out.width).min(m.x + m.width) - out.x.max(m.x);
        let h = (out.y + out.height).min(m.y + m.height) - out.y.max(m.y);
        if w > 0.0 && h > 0.0 {
            w * h
        } else {
            0.0
        }
    };
    let best = monitors.iter().max_by(|a, b| overlap(a).total_cmp(&overlap(b))).unwrap_or(primary);
    // Poisoned rect: covers (nearly) the whole work area — a maximized or
    // F11-fullscreen rect captured mid-transition. Restoring it verbatim
    // is what made the app open fullscreen; shrink to the config size
    // (capped at 90% of the work area) and center it instead.
    if out.width >= best.width * 0.98 && out.height >= best.height * 0.98 {
        out.width = 1440.0_f64.min(best.width * 0.9).max(MIN_WIDTH.min(best.width));
        out.height = 900.0_f64.min(best.height * 0.9).max(MIN_HEIGHT.min(best.height));
        out.x = best.x + ((best.width - out.width) / 2.0).max(0.0);
        out.y = best.y + ((best.height - out.height) / 2.0).max(0.0);
        return out;
    }
    // Not meaningfully visible anywhere (its monitor is gone, or only a
    // sliver shows): recenter on the primary monitor.
    let visible_w = (out.x + out.width).min(best.x + best.width) - out.x.max(best.x);
    let visible_h = (out.y + out.height).min(best.y + best.height) - out.y.max(best.y);
    if visible_w < 160.0 || visible_h < 48.0 {
        out.width = out.width.min(best.width.max(MIN_WIDTH));
        out.height = out.height.min(best.height.max(MIN_HEIGHT));
        out.x = best.x + ((best.width - out.width) / 2.0).max(0.0);
        out.y = best.y + ((best.height - out.height) / 2.0).max(0.0);
        return out;
    }
    // Visible: shrink to the monitor if oversized, then keep at least a
    // grabbable strip on screen and the top edge inside the work area.
    out.width = out.width.min(best.width.max(MIN_WIDTH));
    out.height = out.height.min(best.height.max(MIN_HEIGHT));
    out.x = out.x.clamp(best.x - out.width + 160.0, best.x + best.width - 160.0);
    out.y = out.y.clamp(best.y, best.y + best.height - 48.0);
    out
}

/// Live window geometry, extracted from either a plain `Window` (event
/// handler) or a `WebviewWindow` (restore) — the two share no trait.
struct Geometry {
    fullscreen: bool,
    minimized: bool,
    maximized: bool,
    position: Option<(i32, i32)>,
    size: Option<(u32, u32)>,
    scale: f64,
}

impl Geometry {
    fn of(window: &Window) -> Self {
        Self {
            fullscreen: window.is_fullscreen().unwrap_or(false),
            minimized: window.is_minimized().unwrap_or(false),
            maximized: window.is_maximized().unwrap_or(false),
            position: window.outer_position().ok().map(|p| (p.x, p.y)),
            size: window.inner_size().ok().map(|s| (s.width, s.height)),
            scale: window.scale_factor().unwrap_or(0.0),
        }
    }

    #[cfg(desktop)]
    fn of_webview(window: &tauri::WebviewWindow) -> Self {
        Self {
            fullscreen: window.is_fullscreen().unwrap_or(false),
            minimized: window.is_minimized().unwrap_or(false),
            maximized: window.is_maximized().unwrap_or(false),
            position: window.outer_position().ok().map(|p| (p.x, p.y)),
            size: window.inner_size().ok().map(|s| (s.width, s.height)),
            scale: window.scale_factor().unwrap_or(0.0),
        }
    }
}

/// Tracks the main window's placement and persists it (debounced).
/// Managed by Tauri; the window-event handler feeds it.
pub struct WindowStateTracker {
    path: PathBuf,
    current: Mutex<WindowState>,
    /// Bumped on every geometry change; a debounce thread only writes if
    /// its generation is still the latest when it wakes.
    generation: Arc<AtomicU64>,
}

impl WindowStateTracker {
    fn new(path: PathBuf, current: WindowState) -> Self {
        Self { path, current: Mutex::new(current), generation: Arc::new(AtomicU64::new(0)) }
    }

    /// Records the window's current geometry and schedules a debounced
    /// write. Called on every resize/move of the main window.
    pub fn note(&self, window: &Window) {
        if !self.capture(Geometry::of(window)) {
            return;
        }
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let counter = Arc::clone(&self.generation);
        let path = self.path.clone();
        let snapshot = *self.current.lock().unwrap_or_else(|e| e.into_inner());
        std::thread::spawn(move || {
            std::thread::sleep(DEBOUNCE);
            // A newer geometry change (or an immediate save) superseded
            // this snapshot while it waited.
            if counter.load(Ordering::SeqCst) == generation {
                write_state(&path, &snapshot);
            }
        });
    }

    /// Records the geometry and writes it now (window closing/hiding).
    pub fn save_now(&self, window: &Window) {
        self.capture(Geometry::of(window));
        self.generation.fetch_add(1, Ordering::SeqCst);
        let snapshot = *self.current.lock().unwrap_or_else(|e| e.into_inner());
        write_state(&self.path, &snapshot);
    }

    /// Folds the window's live geometry into `current`. Returns whether
    /// anything worth saving changed. Fullscreen/maximized/minimized
    /// geometry is ignored entirely, keeping the last normal rect, so a
    /// restart always lands windowed at that rect.
    fn capture(&self, geo: Geometry) -> bool {
        if geo.fullscreen || geo.maximized || geo.minimized {
            return false;
        }
        let mut current = self.current.lock().unwrap_or_else(|e| e.into_inner());
        let (Some((pos_x, pos_y)), Some((size_w, size_h)), scale) = (geo.position, geo.size, geo.scale) else {
            return false;
        };
        if scale <= 0.0 || size_w == 0 || size_h == 0 {
            return false;
        }
        let next = WindowState {
            x: pos_x as f64 / scale,
            y: pos_y as f64 / scale,
            width: size_w as f64 / scale,
            height: size_h as f64 / scale,
            maximized: false,
        };
        if *current == next {
            return false;
        }
        *current = next;
        true
    }
}

/// Restores the saved placement onto the main window and returns the
/// tracker to manage. With no saved state the window keeps its config
/// geometry and the tracker seeds from wherever it actually landed.
pub fn restore(app: &AppHandle, app_data: &Path) -> WindowStateTracker {
    let path = app_data.join(FILE);
    // Mobile: the window is the full screen and the OS owns its placement —
    // nothing to restore or persist.
    #[cfg(mobile)]
    {
        let _ = app;
        WindowStateTracker::new(path, WindowState::default())
    }
    #[cfg(desktop)]
    {
        let saved = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<WindowState>(&bytes).ok())
            .filter(WindowState::is_sane);
        let Some(window) = app.get_webview_window("main") else {
            return WindowStateTracker::new(path, saved.unwrap_or_default());
        };
        let Some(saved) = saved else {
            let tracker = WindowStateTracker::new(path, WindowState::default());
            tracker.capture(Geometry::of_webview(&window));
            return tracker;
        };
        let monitors: Vec<MonitorRect> = window
            .available_monitors()
            .unwrap_or_default()
            .iter()
            .map(|m| {
                let area = m.work_area();
                let scale = m.scale_factor().max(0.1);
                MonitorRect {
                    x: area.position.x as f64 / scale,
                    y: area.position.y as f64 / scale,
                    width: area.size.width as f64 / scale,
                    height: area.size.height as f64 / scale,
                }
            })
            .collect();
        let state = clamp_to_monitors(saved, &monitors);
        // Always windowed at the saved normal rect — never maximized or
        // fullscreen on launch.
        let _ = window.set_fullscreen(false);
        let _ = window.unmaximize();
        let _ = window.set_size(tauri::LogicalSize::new(state.width, state.height));
        let _ = window.set_position(tauri::LogicalPosition::new(state.x, state.y));
        // Heal a poisoned/maximized file now, so the next launch reads the
        // windowed rect even if this session never resizes or moves.
        if state != saved {
            write_state(&path, &state);
        }
        WindowStateTracker::new(path, state)
    }
}

/// Writes the state file (temp file + rename). Best-effort: a failed write
/// only means the next launch uses the config geometry.
fn write_state(path: &Path, state: &WindowState) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let Ok(bytes) = serde_json::to_vec(state) else { return };
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, bytes).is_ok() {
        let _ = std::fs::rename(&tmp, path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor(x: f64, y: f64, w: f64, h: f64) -> MonitorRect {
        MonitorRect { x, y, width: w, height: h }
    }

    fn state(x: f64, y: f64, w: f64, h: f64) -> WindowState {
        WindowState { x, y, width: w, height: h, maximized: false }
    }

    #[test]
    fn visible_window_is_kept_as_saved() {
        let monitors = [monitor(0.0, 0.0, 1920.0, 1040.0)];
        assert_eq!(clamp_to_monitors(state(100.0, 50.0, 1440.0, 900.0), &monitors), state(100.0, 50.0, 1440.0, 900.0));
    }

    #[test]
    fn window_on_unplugged_monitor_recenters_on_primary() {
        // Saved on a second monitor to the right; only the primary remains.
        let monitors = [monitor(0.0, 0.0, 1920.0, 1040.0)];
        let out = clamp_to_monitors(state(2100.0, 100.0, 1440.0, 900.0), &monitors);
        assert_eq!(out.x, 240.0);
        assert_eq!(out.y, 70.0);
        assert_eq!((out.width, out.height), (1440.0, 900.0));
    }

    #[test]
    fn second_monitor_window_stays_when_monitor_present() {
        let monitors = [monitor(0.0, 0.0, 1920.0, 1040.0), monitor(1920.0, 0.0, 2560.0, 1400.0)];
        let saved = state(2200.0, 100.0, 1440.0, 900.0);
        assert_eq!(clamp_to_monitors(saved, &monitors), saved);
    }

    #[test]
    fn oversized_and_below_minimum_sizes_are_clamped() {
        let monitors = [monitor(0.0, 0.0, 1366.0, 728.0)];
        // Oversized beyond the whole work area reads as a poisoned
        // fullscreen rect: windowed at 90% of the work area, centered.
        let out = clamp_to_monitors(state(0.0, 0.0, 2560.0, 1440.0), &monitors);
        assert_eq!((out.width, out.height), (1366.0 * 0.9, 728.0 * 0.9));
        let out = clamp_to_monitors(state(10.0, 10.0, 400.0, 300.0), &monitors);
        assert_eq!((out.width, out.height), (MIN_WIDTH, MIN_HEIGHT));
    }

    #[test]
    fn mostly_offscreen_window_keeps_a_grabbable_strip() {
        let monitors = [monitor(0.0, 0.0, 1920.0, 1040.0)];
        // Hanging off the left with a usable strip showing, title bar above
        // the work area: x is kept, the top is pulled back into reach.
        let out = clamp_to_monitors(state(-1200.0, -200.0, 1440.0, 900.0), &monitors);
        assert_eq!(out.x, -1200.0);
        assert_eq!(out.y, 0.0);
        // Only a sliver showing (bottom-right corner): recentered instead
        // of leaving an un-grabbable window.
        let out = clamp_to_monitors(state(1850.0, 1000.0, 1440.0, 900.0), &monitors);
        assert_eq!(out.x, 240.0);
        assert_eq!(out.y, 70.0);
    }

    #[test]
    fn maximized_flag_is_never_restored() {
        let mut saved = state(2100.0, 100.0, 1440.0, 900.0);
        saved.maximized = true;
        let out = clamp_to_monitors(saved, &[]);
        assert!(!out.maximized);
        assert_eq!((out.x, out.width), (2100.0, 1440.0));
        let monitors = [monitor(0.0, 0.0, 1920.0, 1040.0)];
        assert!(!clamp_to_monitors(saved, &monitors).maximized);
    }

    #[test]
    fn fullscreen_sized_rect_restores_windowed_and_centered() {
        // F11 rect (full 1920x1080 screen) saved mid-transition, and a
        // maximized rect (full work area): both must come back windowed.
        let monitors = [monitor(0.0, 0.0, 1920.0, 1040.0)];
        for saved in [state(0.0, 0.0, 1920.0, 1080.0), state(0.0, 0.0, 1920.0, 1040.0)] {
            let out = clamp_to_monitors(saved, &monitors);
            assert_eq!((out.width, out.height), (1440.0, 900.0));
            assert_eq!((out.x, out.y), (240.0, 70.0));
            assert!(!out.maximized);
        }
        // Small monitor: 90% cap keeps margins on every side.
        let monitors = [monitor(0.0, 0.0, 1366.0, 728.0)];
        let out = clamp_to_monitors(state(0.0, 0.0, 1366.0, 768.0), &monitors);
        assert!(out.width < 1366.0 && out.height < 728.0);
        assert!(out.x > 0.0 && out.y > 0.0);
    }

    #[test]
    fn maximized_and_fullscreen_geometry_is_never_captured() {
        let tracker = WindowStateTracker::new(PathBuf::from("unused.json"), state(100.0, 50.0, 1440.0, 900.0));
        for (fullscreen, maximized) in [(true, false), (false, true)] {
            let geo = Geometry {
                fullscreen,
                minimized: false,
                maximized,
                position: Some((0, 0)),
                size: Some((1920, 1080)),
                scale: 1.0,
            };
            assert!(!tracker.capture(geo));
        }
        let current = *tracker.current.lock().unwrap();
        assert_eq!(current, state(100.0, 50.0, 1440.0, 900.0));
    }

    #[test]
    fn state_file_round_trip() {
        let dir = std::env::temp_dir().join(format!("yt-window-state-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join(FILE);
        let saved = WindowState { x: 12.5, y: -30.0, width: 1280.0, height: 800.0, maximized: true };
        write_state(&path, &saved);
        let loaded: WindowState = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(loaded, saved);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
