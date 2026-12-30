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
