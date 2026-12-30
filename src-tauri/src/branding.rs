//! RVX Theme settings — Android launcher icon switcher.
//!
//! The Android manifest generated at CI time carries one
//! `<activity-alias>` per branding icon (`scripts/android-postinit.cjs`),
//! each pointing at `.MainActivity` with its own `@mipmap/branding_<id>`
//! icon. `BrandingPlugin.kt` (written by the same post-init script) flips
//! the enabled alias through PackageManager. Desktop has no launcher icon
//! to swap, so the command answers `{ "supported": false }` there.

#[cfg(target_os = "android")]
pub struct BrandingState<R: tauri::Runtime>(tauri::plugin::PluginHandle<R>);

/// Mobile-only Tauri plugin that registers `BrandingPlugin.kt`.
#[cfg(target_os = "android")]
pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::<R>::new("branding")
        .setup(|app, api| {
            use tauri::Manager;
            let handle = api.register_android_plugin("net.youtube.desktop", "BrandingPlugin")?;
            app.manage(BrandingState(handle));
            Ok(())
        })
        .build()
}

/// Set the launcher icon (an RVX branding icon id, or "original" for the
/// stock icon). Called by branding.js at every boot and whenever the icon
/// changes in Settings > Theme settings.
#[tauri::command]
pub fn branding_set_icon(
    app: tauri::AppHandle,
    icon: String,
) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let state = app
            .try_state::<BrandingState<tauri::Wry>>()
            .ok_or_else(|| "branding plugin is not registered".to_string())?;
        let value: serde_json::Value = state
            .0
            .run_mobile_plugin("setIcon", serde_json::json!({ "icon": icon }))
            .map_err(|e| e.to_string())?;
        Ok(value)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (&app, &icon);
        Ok(serde_json::json!({ "supported": false, "icon": icon }))
    }
}
