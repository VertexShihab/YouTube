//! Android Google sign-in WebView setup.
//!
//! `SignInPlugin.kt` (written by `scripts/android-postinit.cjs`)
//! configures the app WebView when it loads: a plain
//! Chrome-on-Android User-Agent (no `; wv)` WebView marker, and not
//! the desktop-Chrome UA from `tauri.conf.json` that Google refused
//! as "not secure" in beta.1), DOM storage, and first- plus
//! third-party cookies, so Google's sign-in page works full-screen
//! in the app and the youtube.com cookie can be handed back.

#[cfg(target_os = "android")]
pub struct SignInState<R: tauri::Runtime>(tauri::plugin::PluginHandle<R>);

/// Mobile-only Tauri plugin that registers `SignInPlugin.kt`.
#[cfg(target_os = "android")]
pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::<R>::new("signin")
        .setup(|app, api| {
            use tauri::Manager;
            let handle = api.register_android_plugin("net.youtube.desktop", "SignInPlugin")?;
            app.manage(SignInState(handle));
            Ok(())
        })
        .build()
}

/// Mirror the session cookie into Android SharedPreferences
/// (SignInPlugin.saveSession). The session file under the Tauri
/// app-data dir did not survive an app restart on the test phone
/// (beta.4/beta.5: login worked, cold start came up signed out,
/// even though the save read back fine in the same process), so
/// the cookie also lives in the platform's own persistent store
/// and startup restores from it when the file is missing.
#[cfg(target_os = "android")]
pub fn mirror_save(app: &tauri::AppHandle, cookie: &str) {
    use tauri::Manager;
    if let Some(state) = app.try_state::<SignInState<tauri::Wry>>() {
        let _: Result<serde_json::Value, _> = state
            .0
            .run_mobile_plugin("saveSession", serde_json::json!({ "cookie": cookie }));
    }
}

#[cfg(target_os = "android")]
pub fn mirror_load(app: &tauri::AppHandle) -> Option<String> {
    use tauri::Manager;
    let state = app.try_state::<SignInState<tauri::Wry>>()?;
    let value: serde_json::Value = state
        .0
        .run_mobile_plugin("loadSession", serde_json::json!({}))
        .ok()?;
    value
        .get("cookie")
        .and_then(|c| c.as_str())
        .filter(|c| !c.is_empty())
        .map(str::to_owned)
}

#[cfg(target_os = "android")]
pub fn mirror_clear(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(state) = app.try_state::<SignInState<tauri::Wry>>() {
        let _: Result<serde_json::Value, _> =
            state.0.run_mobile_plugin("clearSession", serde_json::json!({}));
    }
}
