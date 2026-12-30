//! Android playback helpers for the player settings sheet:
//! Picture-in-picture (minimize into the system PiP window) and
//! On-the-go (foreground service so background audio keeps playing).
//!
//! `PlaybackPlugin.kt` (written by `scripts/android-postinit.cjs`)
//! does the native work; desktop answers `{ "supported": false }`.

#[cfg(target_os = "android")]
pub struct PlaybackState<R: tauri::Runtime>(tauri::plugin::PluginHandle<R>);

/// Mobile-only Tauri plugin that registers `PlaybackPlugin.kt`.
#[cfg(target_os = "android")]
pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::<R>::new("playback")
        .setup(|app, api| {
            use tauri::Manager;
            let handle = api.register_android_plugin("net.youtube.desktop", "PlaybackPlugin")?;
            app.manage(PlaybackState(handle));
            Ok(())
        })
        .build()
}

#[cfg(target_os = "android")]
fn run(
    app: &tauri::AppHandle,
    command: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    use tauri::Manager;
    let state = app
        .try_state::<PlaybackState<tauri::Wry>>()
        .ok_or_else(|| "playback plugin is not registered".to_string())?;
    state
        .0
        .run_mobile_plugin(command, payload)
        .map_err(|e| e.to_string())
}

/// Enter the system picture-in-picture window (Android only).
#[tauri::command]
pub fn enter_pip(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "android")]
    {
        run(&app, "enterPip", serde_json::json!({}))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = &app;
        Ok(serde_json::json!({ "supported": false }))
    }
}

/// On-the-go: start/stop the media-playback foreground service that
/// keeps background audio alive (Android only).
#[tauri::command]
pub fn set_on_the_go(
    app: tauri::AppHandle,
    on: bool,
    title: String,
) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "android")]
    {
        run(
            &app,
            "setOnTheGo",
            serde_json::json!({ "on": on, "title": title }),
        )
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (&app, on, &title);
        Ok(serde_json::json!({ "supported": false, "on": on }))
    }
}
