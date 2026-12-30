// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// The app itself (Tauri commands, mobile entry point) lives in lib.rs:
// desktop runs it through `youtube_tauri::run()`, Android loads the
// library as a cdylib and calls the generated mobile entry point.
fn main() {
    youtube_tauri::run();
}
