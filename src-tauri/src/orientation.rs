//! Android screen orientation for fullscreen video.
//!
//! Fullscreen video turns the phone sideways (landscape), like the
//! YouTube app; leaving fullscreen puts the app back to portrait.
//! `OrientationPlugin.kt` (written by `scripts/android-postinit.cjs`)
//! sets the Activity's `requestedOrientation`. Desktop has no phone to
//! turn, so the command answers `{ "supported": false }` there.

#[cfg(target_os = "android")]
pub struct OrientationState<R: tauri::Runtime>(tauri::plugin::PluginHandle<R>);

/// Mobile-only Tauri plugin that registers `OrientationPlugin.kt`.
#[cfg(target_os = "android")]
pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::<R>::new("orientation")
        .setup(|app, api| {
            use tauri::Manager;
            let handle = api.register_android_plugin("net.youtube.desktop", "OrientationPlugin")?;
            app.manage(OrientationState(handle));
            Ok(())
        })
        .build()
}

/// "landscape" = fullscreen video (sensor landscape), "portrait" = back
/// to the app, "auto" = the device's own rotation setting.
#[tauri::command]
pub fn set_orientation(
    app: tauri::AppHandle,
    orientation: String,
) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let state = app
            .try_state::<OrientationState<tauri::Wry>>()
            .ok_or_else(|| "orientation plugin is not registered".to_string())?;
        let value: serde_json::Value = state
            .0
            .run_mobile_plugin(
                "setOrientation",
                serde_json::json!({ "orientation": orientation }),
            )
            .map_err(|e| e.to_string())?;
        Ok(value)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (&app, &orientation);
        Ok(serde_json::json!({ "supported": false, "orientation": orientation }))
    }
}
