//! YouTube Android (Phase 1) — Tauri v2 mobile shell.
//!
//! Desktop does NOT use this library: `main.rs` is the full desktop
//! app (tray/menu/single-instance/PiP window/cast/updates) and stays
//! untouched apart from nothing at all. This lib exists so the
//! Android activity can load the backend as a cdylib via
//! `mobile_entry_point` (VertexTV precedent). It registers the
//! Phase 1 `yt_*` commands from `yt_commands.rs` (the same module
//! desktop compiles into `main.rs`) plus `app_version` and
//! `open_external`, and stamps the native flags the mobile frontend
//! (`src/renderer/mobile.html`, loaded via `tauri.android.conf.json`)
//! keys off — never UA sniffing alone.
//!
//! Native bridge contract for the frontend (Kotlin side:
//! `gen/android/.../MainActivity.kt`, JavascriptInterface name
//! `VertexNativeNative`; the init script below wraps it as
//! `window.__vertexNative` so the frontend has one stable surface
//! and safe no-ops when the native side is absent, e.g. desktop
//! preview of mobile.html):
//!
//! ```js
//! window.__YOUTUBE_ANDROID__ === true
//! window.__vertexNative.pip()                          // -> bool
//! window.__vertexNative.setPipState(active, playing, videoW, videoH)
//! window.__vertexNative.applyBranding({                // -> bool
//!   name, icon, splashSize, useSystemSplash, disableSystemSplash })
//!   // name: "youtube"|"vertex"|"music"|"tube"|"play"
//!   // icon: "classic"|"dark"|"white"|"vertex"|"music"
//!   // (launcher alias swap; takes effect on the home screen,
//!   //  the running activity is not restarted)
//! window.__vertexNative.setBrightness(0..1)            // -1 = system
//! window.__vertexNative.setVolume(0..1)
//! window.__vertexNative.getVolume()                    // -> 0..1
//! window.__vertexNative.setPlayerFullscreen(bool)      // rotate+immersive
//! window.__vertexNative.requestNotificationPermission()
//! window.__vertexNative.startBackgroundPlayback(title, artist)
//! window.__vertexNative.updateBackgroundPlayback(title, artist, playing)
//! window.__vertexNative.stopBackgroundPlayback()
//! window.__vertexNative.isColdLaunch()                 // -> bool
//! // Kotlin -> JS callbacks (frontend defines these):
//! window.__vertexPipMode(inPip)
//! window.__vertexPipToggle()       // PiP pause/play RemoteAction
//! window.__vertexPipClose()        // PiP dismissed: stop playback
//! window.__vertexMediaAction(a)    // "play"|"pause"|"next"|"previous"
//! window.__vertexNativeBack()      // -> "handled" | "exit"
//! ```
//!
//! Sign-in on Android is a stub in Phase 1: desktop spawns
//! `<exe> --yt-login <profile>` (a WebView2 child process), which
//! has no Android equivalent here. `yt_login_start` returns
//! `login_not_supported_on_android: ...`; browsing/playback work
//! signed-out, and a session file placed in app-data still loads.
//! The real flow (embedded WebView cookie handover) is Phase 1
//! follow-up work — see docs/android-rvx-plan.md. Feature toggles
//! for all of this live in the frontend's "Vertex Settings" section.

mod yt_commands;

use tauri::Manager;

/// Android versionName. Keep in sync with `version` in
/// `tauri.android.conf.json` (the desktop/Cargo line is 1.3.x and
/// is deliberately not what the phone reports).
#[cfg(target_os = "android")]
const ANDROID_VERSION: &str = "0.1.0";

/// The app's own version for the mobile frontend.
#[tauri::command]
fn app_version() -> String {
    #[cfg(target_os = "android")]
    {
        ANDROID_VERSION.to_string()
    }
    #[cfg(not(target_os = "android"))]
    {
        env!("CARGO_PKG_VERSION").to_string()
    }
}

/// Open an external URL in the system browser. http(s) only.
#[tauri::command]
fn open_external(app: tauri::AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("only http(s) URLs can be opened".to_string());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

/// Compile-time Android flag + `window.__vertexNative` wrapper.
///
/// Mechanism (proven in VertexTV): a Tauri plugin's
/// `js_init_script` runs before the HTML document is parsed and
/// before any page script; `on_page_load` re-evals it on Started
/// and Finished, and `setup()` evals it once more, as
/// belt-and-braces (idempotent). The wrapper delegates to the
/// Kotlin JavascriptInterface (`window.VertexNativeNative`,
/// installed in `onWebViewCreate`) at call time, so it works even
/// though the interface is attached after the init script runs.
#[cfg(target_os = "android")]
const ANDROID_FLAG_SCRIPT: &str = r#"
    window.__YOUTUBE_ANDROID__ = true;
    window.__vertexNative = window.__vertexNative || (function () {
      function n() { return window.VertexNativeNative || null; }
      return {
        pip: function () { var b = n(); return !!(b && b.pip()); },
        setPipState: function (active, playing, w, h) {
          var b = n(); if (b) b.setPipState(!!active, !!playing, w|0, h|0);
        },
        applyBranding: function (opts) {
          var b = n(); if (!b) return false;
          try { return !!b.applyBranding(JSON.stringify(opts || {})); }
          catch (e) { return false; }
        },
        setBrightness: function (v) { var b = n(); if (b) b.setBrightness(+v); },
        setVolume: function (v) { var b = n(); if (b) b.setVolume(+v); },
        getVolume: function () { var b = n(); return b ? b.getVolume() : 0; },
        setPlayerFullscreen: function (on) {
          var b = n(); if (b) b.setPlayerFullscreen(!!on);
        },
        requestNotificationPermission: function () {
          var b = n(); if (b) b.requestNotificationPermission();
        },
        startBackgroundPlayback: function (title, artist) {
          var b = n(); if (b) b.startBackgroundPlayback(String(title||''), String(artist||''));
        },
        updateBackgroundPlayback: function (title, artist, playing) {
          var b = n(); if (b) b.updateBackgroundPlayback(String(title||''), String(artist||''), !!playing);
        },
        stopBackgroundPlayback: function () { var b = n(); if (b) b.stopBackgroundPlayback(); },
        isColdLaunch: function () { var b = n(); return !!(b && b.isColdLaunch()); },
        signIn: function () { var b = n(); if (b && b.signIn) b.signIn(); },
        exit: function () { var b = n(); if (b && b.exitApp) b.exitApp(); }
      };
    })();
    (function () {
      function mark() {
        if (document.body) document.body.classList.add('mobile');
      }
      mark();
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', mark);
      }
    })();
"#;

#[cfg(target_os = "android")]
fn android_flag_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::<tauri::Wry>::new("youtube-android-flag")
        .js_init_script(ANDROID_FLAG_SCRIPT)
        .on_page_load(|webview, payload| {
            use tauri::webview::PageLoadEvent;
            if matches!(
                payload.event(),
                PageLoadEvent::Started | PageLoadEvent::Finished
            ) {
                let _ = webview.eval(ANDROID_FLAG_SCRIPT);
            }
        })
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    #[cfg(target_os = "android")]
    {
        builder = builder.plugin(android_flag_plugin());
    }
    builder
        .setup(|app| {
            // Real per-app data dir (identifier net.youtube.desktop,
            // kept on Android per the VertexTV precedent so the
            // applicationId matches the desktop identifier).
            let app_data = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("youtube"));
            let _ = std::fs::create_dir_all(&app_data);
            match yt_commands::YtState::create(&app_data) {
                Ok(yt_state) => {
                    yt_state.spawn_warmup();
                    yt_commands::grant_downloads_asset_scope(
                        app.handle(),
                        &yt_state.downloads_dir(),
                    );
                    app.manage(yt_state);
                }
                Err(e) => {
                    eprintln!("[youtube] backend unavailable: {e}");
                }
            }
            #[cfg(target_os = "android")]
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.eval(ANDROID_FLAG_SCRIPT);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_version,
            open_external,
            yt_commands::yt_status,
            yt_commands::yt_login_start,
            yt_commands::yt_login_cookie,
            yt_commands::yt_login_cancel,
            yt_commands::yt_logout,
            yt_commands::yt_set_incognito,
            yt_commands::yt_home,
            yt_commands::yt_home_continue,
            yt_commands::yt_account,
            yt_commands::yt_switch_channel,
            yt_commands::yt_history,
            yt_commands::yt_preview,
            yt_commands::yt_search,
            yt_commands::yt_suggest,
            yt_commands::yt_watch,
            yt_commands::yt_stream,
            yt_commands::yt_stream_invalidate,
            yt_commands::yt_comments,
            yt_commands::yt_replies,
            yt_commands::yt_comment_post,
            yt_commands::yt_subscriptions,
            yt_commands::yt_subscriptions_feed,
            yt_commands::yt_subscribed_channels,
            yt_commands::yt_library,
            yt_commands::yt_library_section,
            yt_commands::yt_history_remove,
            yt_commands::yt_playlist,
            yt_commands::yt_playlists,
            yt_commands::yt_channel,
            yt_commands::yt_action,
            yt_commands::yt_shorts_feed,
            yt_commands::yt_shorts_item,
            yt_commands::yt_dearrow,
            yt_commands::yt_stream_proxy,
            yt_commands::yt_proxy_base,
            yt_commands::yt_sponsorblock,
            yt_commands::yt_download_start,
            yt_commands::yt_download_list,
            yt_commands::yt_download_remove,
            yt_commands::yt_download_cancel,
            yt_commands::yt_download_pause,
            yt_commands::yt_download_resume,
            yt_commands::yt_data_dir,
            yt_commands::yt_storage_info,
            yt_commands::yt_clear_cache,
            yt_commands::yt_downloads_folder_change,
            yt_commands::yt_downloads_folder_reset,
        ])
        .run(tauri::generate_context!())
        .expect("error while running YouTube");
}
