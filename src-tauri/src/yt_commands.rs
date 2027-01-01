//! YouTube backend commands for the renderer (`window.youtube.*`).
//!
//! Each command wraps one `youtube_core::youtube` function. State is created once in
//! [`YtState::create`] and managed by Tauri. Errors are turned into a string
//! with the `YtError` code prefix (`"sign_in_required: ..."` etc.) so the
//! renderer can branch on it.
//!
//! Sign-in: on desktop `yt_login_start` spawns `<exe> --yt-login <profile dir>`
//! (the WebView2 Google sign-in window, `youtube_core::youtube::login`) and
//! waits for its one-line outcome; `yt_login_cancel` kills the child. On
//! Android navigates the app's own WebView to Google's sign-in page
//! full-screen (Aeri style, no code/popup) and hands the youtube.com
//! cookie back once the flow lands there. The WebView carries a plain
//! Chrome-on-Android UA plus DOM storage and
//! third-party cookies (SignInPlugin.kt, written by android-postinit); the desktop-Chrome UA it had
//! before is what Google refused as "not secure".

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, State};
#[cfg(desktop)]
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use youtube_core::youtube::clients::{VISIONOS, WEB};
use youtube_core::youtube::innertube::InnertubeClient;
use youtube_core::youtube::jsc::{Script, Solver};
use youtube_core::youtube::login::Outcome;
#[cfg(desktop)]
use youtube_core::youtube::login::FLAG as LOGIN_FLAG;
use youtube_core::youtube::models::{
    AccountInfo, ChannelPage, Comment, CommentsPage, DearrowBranding, HomePage,
    LibraryPage, LibrarySectionPage, NotificationPreferenceResult, Playlist, PlaylistPage, SearchFilters, SearchPage,
    ShortItem, ShortsFeed, SponsorSegment, StreamChoice, StreamResolution, SubscribedChannelsPage, SubscriptionsExport,
    SubscriptionsFeed, SubscriptionsImport, Video, WatchPage, YtStatus,
};
use youtube_core::youtube::probe_report::ProbeReport;
use youtube_core::youtube::proxy::MediaProxy;
use youtube_core::youtube::session::Session;
use youtube_core::youtube::YtError;

/// Timeout for the sign-in window (10 minutes).
const LOGIN_TIMEOUT: Duration = Duration::from_secs(600);

/// Shared YouTube backend state.
pub struct YtState {
    pub client: Arc<InnertubeClient>,
    pub http: reqwest::Client,
    /// Large media transfers (player script, downloads): no total timeout,
    /// only connect/read timeouts, so a long stream is not cut off.
    pub stream_http: reqwest::Client,
    pub solver: Arc<Solver>,
    pub session: Mutex<Option<Session>>,
    pub proxy: Arc<MediaProxy>,
    /// Directory of the saved session: `<app_data>/youtube`.
    pub session_dir: PathBuf,
    /// The app-data directory itself (storage sizes, cache, config).
    pub app_data_dir: PathBuf,
    /// Default offline-downloads directory:
    /// `<app_data>/youtube-downloads`.
    pub default_downloads_dir: PathBuf,
    /// Directory of offline downloads. The user can move it in
    /// Settings (feature 5); the choice persists in
    /// `<app_data>/downloads-folder.json` and applies live, so this
    /// sits behind a lock instead of being fixed at startup.
    pub downloads_dir_current: Mutex<PathBuf>,
    /// The saved custom folder when it could not be used at startup
    /// (drive unplugged, permissions): downloads fall back to the
    /// default for this run, the saved choice is kept for next time,
    /// and Settings says so instead of silently forgetting it.
    pub unavailable_downloads_dir: Mutex<Option<PathBuf>>,
    /// True while a downloads-folder change is moving files.
    /// `yt_download_start` checks it under the same lock that
    /// claims it, so a download cannot start into the old folder
    /// mid-move (or two changes run at once).
    pub downloads_folder_changing: Mutex<bool>,
    /// Set by `yt_login_cancel` to stop a running sign-in window.
    pub login_cancel: Mutex<Option<Arc<AtomicBool>>>,
    /// Pending Android device-code sign-in: (device_code, poll interval secs).
    pub pending_device: Mutex<Option<(String, u64)>>,
    /// Bumped whenever the session changes (sign in / sign out), to drop stale caches.
    pub session_epoch: Arc<AtomicBool>,
    /// Pause/cancel controls for in-flight offline downloads, keyed
    /// by video id (AniFam port: DL_RUN/DL_PAUSE/DL_CANCEL; pause
    /// keeps the `.part` files for a Range resume).
    pub download_cancels: Arc<Mutex<HashMap<String, Arc<AtomicU8>>>>,
    /// At most two transfers at once, FIFO queue for the rest.
    pub download_gate: Arc<youtube_core::youtube::downloads::DownloadGate>,
    /// Last progress payload per active download (pause restatement
    /// and the Downloads list live-state overlay).
    pub download_progress: Arc<Mutex<HashMap<String, serde_json::Value>>>,
}

impl YtState {
    /// Creates the state under `app_data` (usually Tauri's app data dir).
    pub fn create(app_data: &Path) -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(15))
            .pool_idle_timeout(Duration::from_secs(90))
            .tcp_keepalive(Duration::from_secs(60))
            .user_agent(youtube_core::youtube::clients::WEB_UA)
            .build()
            .map_err(|e| format!("http client: {e}"))?;
        let stream_http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(60))
            .pool_idle_timeout(Duration::from_secs(90))
            // Parallel download segments: up to 2 downloads x
            // (4 segment workers + audio) connections at once.
            .pool_max_idle_per_host(16)
            .tcp_keepalive(Duration::from_secs(60))
            .tcp_nodelay(true)
            .build()
            .map_err(|e| format!("stream http client: {e}"))?;
        let session_dir = app_data.join("youtube");
        let session = Session::load(&session_dir);
        let client = Arc::new(InnertubeClient::new(http.clone()));
        // Visitor data minted last launch, so the first play doesn't pay
        // the refused-then-retried VISIONOS round trip. Updates persist
        // back to the same directory.
        client.load_visitor_store(&session_dir);
        let solver = Arc::new(Solver::new(app_data));
        let proxy = Arc::new(MediaProxy::start_with_cache(media_cache_dir(app_data)).map_err(|e| format!("media proxy: {e}"))?);
        let default_downloads_dir = app_data.join("youtube-downloads");
        let (downloads_dir, unavailable_downloads_dir) =
            resolve_downloads_dir(app_data, &default_downloads_dir);
        Ok(YtState {
            client,
            http,
            stream_http,
            solver,
            session: Mutex::new(session),
            proxy,
            session_dir,
            app_data_dir: app_data.to_path_buf(),
            default_downloads_dir,
            downloads_dir_current: Mutex::new(downloads_dir),
            unavailable_downloads_dir: Mutex::new(unavailable_downloads_dir),
            downloads_folder_changing: Mutex::new(false),
            login_cancel: Mutex::new(None),
            pending_device: Mutex::new(None),
            session_epoch: Arc::new(AtomicBool::new(false)),
            download_cancels: Arc::new(Mutex::new(HashMap::new())),
            download_gate: Arc::new(youtube_core::youtube::downloads::DownloadGate::new(
                youtube_core::youtube::downloads::MAX_CONCURRENT_DOWNLOADS,
            )),
            download_progress: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    /// A copy of the current session, if signed in.
    pub fn session(&self) -> Option<Session> {
        self.session.lock().ok().and_then(|g| g.clone())
    }

    /// The session for content browsing (home/search/watch/shorts/
    /// channel/playlist/comments/preview/stream). In incognito this
    /// is `None`: those calls go anonymous with a throwaway visitor
    /// (see `InnertubeClient::set_incognito`), so YouTube records no
    /// watch/search history on the account. Account surfaces
    /// (library, subscriptions, actions, downloads) keep the real
    /// session — opening them is an explicit account action.
    pub fn browse_session(&self) -> Option<Session> {
        if self.client.incognito() {
            None
        } else {
            self.session()
        }
    }

    /// The folder offline downloads currently live in.
    pub fn downloads_dir(&self) -> PathBuf {
        self.downloads_dir_current
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| self.default_downloads_dir.clone())
    }

    /// True while a download is in flight (folder changes wait).
    fn download_running(&self) -> bool {
        self.download_cancels.lock().map(|g| !g.is_empty()).unwrap_or(false)
    }

    fn unavailable_downloads_dir(&self) -> Option<PathBuf> {
        self.unavailable_downloads_dir.lock().ok().and_then(|g| g.clone())
    }

    /// Replaces and saves the session (or clears it when `None`).
    ///
    /// Signing out, or signing in as a different Google account, also
    /// forgets the persisted visitor data: the WEB visitor can be tied to
    /// the account that minted it. A channel switch (same account) keeps
    /// it, and so does a first sign-in after browsing signed out.
    pub fn set_session(&self, next: Option<Session>) {
        let previous = self.session();
        let forget_visitors = match (&previous, &next) {
            (Some(_), None) => true,
            (Some(old), Some(new)) => !old.same_account(new),
            _ => false,
        };
        if let Ok(mut g) = self.session.lock() {
            match &next {
                Some(s) => {
                    s.save(&self.session_dir);
                }
                None => Session::remove(&self.session_dir),
            }
            *g = next;
        }
        if forget_visitors {
            self.client.clear_visitors();
        }
        // Resolved stream URLs are account-bound; never serve the
        // previous account's (or signed-out) URLs after a change.
        youtube_core::youtube::player::stream_cache().clear();
        self.session_epoch.fetch_xor(true, Ordering::SeqCst);
    }

    /// Fold cookies Google rotated in `Set-Cookie` headers (noted on
    /// the shared session by the InnerTube client) back into the
    /// saved session. Without this the file keeps the sign-in day's
    /// PSIDTS values; once Google rotates them the stored cookie is
    /// stale and the next cold start comes up signed out even though
    /// sign-in itself saved fine. No epoch bump: same account, same
    /// login, only fresher cookie values.
    pub fn fold_rotated_cookies(&self) {
        let Some(session) = self.session() else { return };
        let replaced = session.take_replaced();
        if replaced.is_empty() {
            return;
        }
        let Some(next) = session.updated(replaced.iter().map(String::as_str)) else { return };
        if let Ok(mut g) = self.session.lock() {
            // Only fold into the same login that noted the rotation;
            // a sign-out / account switch in between wins.
            if g.as_ref().is_some_and(|cur| cur.same_login(&session)) {
                next.save(&self.session_dir);
                *g = Some(next);
            }
        }
    }

    /// Background warm-up, spawned once at app start: prepare the EJS
    /// solver's web player (download/preprocess only when the player
    /// version rolled) and mint any visitor data that isn't already
    /// persisted, so the first play goes straight to a stream instead of
    /// paying solver preparation plus a refused-then-retried player call.
    ///
    /// Delayed a moment so it doesn't compete with first paint and the
    /// home feed; the WEB browse below is the home call itself, so if the
    /// feed is still in flight the InnerTube de-duplication merges them
    /// into one request. Everything is best-effort: a failure here only
    /// means the first play does the work itself, as before.
    pub fn spawn_warmup(&self) {
        let client = Arc::clone(&self.client);
        let solver = Arc::clone(&self.solver);
        let http = self.stream_http.clone();
        let session = self.session();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(1200)).await;
            let mint_visitors = async {
                let session = if client.incognito() { None } else { session };
                if client.visionos_visitor_data().is_empty() {
                    // Any VISIONOS answer carries the visitor it minted in
                    // responseContext; the call stores and persists it.
                    let _ = client
                        .call(&VISIONOS, "browse", serde_json::json!({"browseId": "FEwhat_to_watch"}), None)
                        .await;
                }
                if client.visitor_data().is_empty() {
                    let _ = client
                        .call(&WEB, "browse", serde_json::json!({"browseId": "FEwhat_to_watch"}), session.as_ref())
                        .await;
                }
            };
            let warm_solver = async {
                if let Err(e) = solver.warm(&http, Script::Web).await {
                    eprintln!("[youtube] solver warm-up skipped: {e:#}");
                }
            };
            tokio::join!(mint_visitors, warm_solver);
        });
    }
}

/// Turns a [`YtError`] into the string the renderer sees: `"<code>: <message>"`.
pub fn err_string(e: YtError) -> String {
    format!("{}: {}", e.code(), e)
}

/// Runs the sign-in window child process and returns its outcome.
///
/// The child is `<exe> --yt-login <profile dir>`; a reader thread collects its
/// stdout, and this loop waits for the process to exit, polling the cancel flag
/// and a 10-minute timeout.
#[cfg(desktop)]
async fn run_login_child(profile_dir: PathBuf, cancel: Arc<AtomicBool>) -> Outcome {
    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => return Outcome::Failed(format!("could not find the app executable: {e}")),
    };
    let mut cmd = std::process::Command::new(&exe);
    cmd.arg(LOGIN_FLAG).arg(&profile_dir).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: no console for the child.
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return Outcome::Failed(format!("could not start the sign-in window: {e}")),
    };
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        return Outcome::Failed("no stdout from the sign-in window".to_owned());
    };
    let collector = std::thread::spawn(move || {
        use std::io::Read;
        let mut stdout = stdout;
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        text
    });
    let started = std::time::Instant::now();
    loop {
        if cancel.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = collector.join();
            return Outcome::Cancelled;
        }
        if started.elapsed() >= LOGIN_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            let _ = collector.join();
            return Outcome::Failed("sign-in timed out".to_owned());
        }
        match child.try_wait() {
            Ok(Some(_status)) => {
                let text = collector.join().unwrap_or_default();
                return Outcome::from_output(&text);
            }
            Ok(None) => {
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            Err(e) => {
                let _ = child.kill();
                let _ = collector.join();
                return Outcome::Failed(format!("waiting for the sign-in window: {e}"));
            }
        }
    }
}

/// Mobile sign-in: there is no child-process window and no second webview
/// (wry's Android backend has one WebView per activity), so the app's own
/// WebView is navigated to Google's normal sign-in page instead.
///
/// SignInPlugin.kt sets a plain Chrome-on-Android User-Agent (no
/// `; wv)` WebView marker) and turns on DOM storage + third-party
/// cookies on this WebView. The
/// old desktop-Chrome UA inside an Android WebView is what made
/// Google refuse the page as "not secure" in beta.1. Once the flow lands on
/// youtube.com and the cookie store holds a SAPISID cookie, the cookies
/// are read from the platform cookie store (`CookieManager.getCookie`,
/// exposed by wry as `cookies_for_url`) and returned for the caller to
/// verify and save. Android's Back button walks the WebView history back
/// to the app page; seeing the app origin again ends the wait as
/// cancelled.
///
/// Returns the outcome and the URL to navigate back to (None when the
/// WebView is already back on the app page).
#[cfg(mobile)]
async fn run_login_mobile(app: &AppHandle, cancel: Arc<AtomicBool>) -> (Outcome, Option<tauri::Url>) {
    let Some(window) = app.get_webview_window("main") else {
        return (Outcome::Failed("the main window is not available".to_owned()), None);
    };
    let Ok(app_url) = window.url() else {
        return (Outcome::Failed("could not read the current page URL".to_owned()), None);
    };
    let return_url = Some(app_url.clone());
    let Ok(start) = tauri::Url::parse(youtube_core::youtube::login::START_URL) else {
        return (Outcome::Failed("the sign-in URL could not be parsed".to_owned()), return_url);
    };
    let Ok(home) = tauri::Url::parse(youtube_core::youtube::login::HOME_URL) else {
        return (Outcome::Failed("the YouTube home URL could not be parsed".to_owned()), return_url);
    };
    if let Err(e) = window.navigate(start) {
        return (Outcome::Failed(format!("could not open Google sign-in: {e}")), return_url);
    }
    let app_origin = app_url.origin();
    let began = std::time::Instant::now();
    let mut on_youtube_since: Option<std::time::Instant> = None;
    let mut left_app = false;
    let outcome = loop {
        if cancel.load(Ordering::SeqCst) {
            break Outcome::Cancelled;
        }
        if began.elapsed() >= LOGIN_TIMEOUT {
            break Outcome::Failed("sign-in timed out".to_owned());
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
        let current = window.url().ok();
        if let Some(url) = current.as_ref() {
            if url.origin() == app_origin {
                if left_app {
                    // The Back button brought the WebView back to the app
                    // page (which reloaded the renderer): the user cancelled.
                    break Outcome::Cancelled;
                }
            } else {
                left_app = true;
            }
        }
        // Edge-to-edge: the app page pads itself with the CSS
        // safe-area inset, Google's page does not, so its header
        // slides under the status bar. Push the external page down
        // by the inset (28px floor for pages whose viewport meta
        // reports no inset). Idempotent; re-applied each poll
        // because navigation replaces the document.
        if current.as_ref().is_some_and(|u| u.origin() != app_origin) {
            let _ = window.eval(
                "if(!document.getElementById('yt-safe-area')){var s=document.createElement('style');s.id='yt-safe-area';s.textContent='body{padding-top:max(env(safe-area-inset-top,0px),28px)!important;box-sizing:border-box}';document.documentElement.appendChild(s)}",
            );
        }
        // Mobile UA: www.youtube.com redirects to m.youtube.com, so
        // accepting only www left the WebView on the official web
        // interface forever and the session was never captured
        // (beta.7 phone test). Any youtube.com host counts.
        let on_youtube = current.as_ref().is_some_and(|u| {
            u.host_str()
                .is_some_and(|h| h == "youtube.com" || h.ends_with(".youtube.com"))
        });
        if !on_youtube {
            continue;
        }
        // Capture the google.com account cookies alongside the
        // youtube.com ones: youtube.com alone holds short-lived
        // minted cookies, and once they rotate the saved session
        // came up signed out on the next cold start. The long-lived
        // SID family lives on .google.com. YouTube values win on a
        // name clash (they are the ones InnerTube signs with).
        let mut pairs: Vec<(String, String)> = Vec::new();
        for url in [
            home.clone(),
            tauri::Url::parse("https://m.youtube.com/").unwrap(),
            tauri::Url::parse("https://www.google.com/").unwrap(),
            tauri::Url::parse("https://accounts.google.com/").unwrap(),
        ] {
            match window.cookies_for_url(url) {
                Ok(cookies) => {
                    for c in cookies {
                        if !c.value().is_empty() && !pairs.iter().any(|(n, _)| n == c.name()) {
                            pairs.push((c.name().to_owned(), c.value().to_owned()));
                        }
                    }
                }
                Err(e) => eprintln!("[youtube] could not read sign-in cookies: {e}"),
            }
        }
        let header = pairs.iter().map(|(n, v)| format!("{n}={v}")).collect::<Vec<_>>().join("; ");
        // SAPISID alone can appear before YouTube mints LOGIN_INFO;
        // capturing then saved a session YouTube answered as signed
        // out. Wait for LOGIN_INFO too, with a 20s fallback so a
        // flow that never mints it still hands over what it has.
        let since = *on_youtube_since.get_or_insert_with(std::time::Instant::now);
        let minted = header.split(';').any(|kv| kv.trim().starts_with("LOGIN_INFO=") && kv.trim().len() > "LOGIN_INFO=".len());
        if youtube_core::youtube::login::has_sapisid(&header)
            && (minted || since.elapsed() >= Duration::from_secs(20))
        {
            break Outcome::Cookie(header);
        }
    };
    let still_away = window
        .url()
        .ok()
        .is_some_and(|u| u.origin() != app_origin);
    (outcome, if still_away { return_url } else { None })
}

// ---------------------------------------------------------------- commands

fn status_of(state: &YtState) -> YtStatus {
    let session_file = state.session_dir.join("session.json").exists();
    let session_dir = state.session_dir.to_string_lossy().into_owned();
    match state.session() {
        Some(s) => YtStatus { signed_in: true, channel: s.channel().map(str::to_owned), session_file, session_dir },
        None => YtStatus { signed_in: false, channel: None, session_file, session_dir },
    }
}

/// Sign-in state.
#[tauri::command]
pub fn yt_status(state: State<'_, YtState>) -> YtStatus {
    state.fold_rotated_cookies();
    status_of(&state)
}

/// Opens the Google sign-in flow and saves the session on success:
/// desktop runs the child-process sign-in window, Android navigates
/// the app WebView full-screen (see [`run_login_mobile`]).
#[tauri::command]
pub async fn yt_login_start(app: AppHandle, state: State<'_, YtState>) -> Result<YtStatus, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    if let Ok(mut g) = state.login_cancel.lock() {
        *g = Some(Arc::clone(&cancel));
    }
    let profile_dir = state.session_dir.join("login-profile");

    #[cfg(desktop)]
    let result = {
        let _ = &app;
        let outcome = run_login_child(profile_dir.clone(), Arc::clone(&cancel)).await;
        if let Ok(mut g) = state.login_cancel.lock() {
            *g = None;
        }
        // The profile holds Google's cookies: forget it after the sign-in.
        youtube_core::youtube::login::forget_profile(&profile_dir);
        match outcome {
            Outcome::Cookie(cookie) => {
                let session = Session::new(cookie, 0, None);
                if !session.has_auth_cookie() {
                    return Err("sign_in_required: the sign-in did not return a YouTube session cookie".to_owned());
                }
                state.set_session(Some(session));
                Ok(status_of(&state))
            }
            Outcome::Cancelled => Err("cancelled: sign-in was cancelled".to_owned()),
            Outcome::Failed(e) => Err(format!("login_failed: {e}")),
        }
    };

    #[cfg(mobile)]
    let result = {
        let _ = &profile_dir;
        let (outcome, return_url) = run_login_mobile(&app, Arc::clone(&cancel)).await;
        if let Ok(mut g) = state.login_cancel.lock() {
            *g = None;
        }
        let result = match outcome {
            Outcome::Cookie(cookie) => save_login_cookie(&app, &state, cookie).await,
            Outcome::Cancelled => Err("cancelled: sign-in was cancelled".to_owned()),
            Outcome::Failed(e) => Err(format!("login_failed: {e}")),
        };
        // Send the WebView back to the app page only once the session is
        // stored, so the reloaded renderer's yt_status already sees it.
        if let (Some(win), Some(url)) = (app.get_webview_window("main"), return_url) {
            let _ = win.navigate(url);
        }
        result
    };

    result
}

/// Android sign-in cookie handover: the native WebView signs in
/// and passes the cookie string here; same storage as the desktop
/// child-process flow. Cookie is never logged.
#[tauri::command]
pub async fn yt_login_cookie(app: AppHandle, state: State<'_, YtState>, cookie: String) -> Result<YtStatus, String> {
    save_login_cookie(&app, &state, cookie).await
}

/// Android sign-in, step 1: ask Google for a device code. The renderer
/// shows `userCode` and opens `verificationUrl` in the system browser;
/// the device code itself never leaves the backend.
#[tauri::command]
pub async fn yt_login_device_code(state: State<'_, YtState>) -> Result<serde_json::Value, String> {
    let dc = youtube_core::youtube::login::request_device_code(&state.http)
        .await
        .map_err(|e| format!("login_failed: {e}"))?;
    if let Ok(mut g) = state.pending_device.lock() {
        *g = Some((dc.device_code.clone(), dc.interval_secs));
    }
    Ok(serde_json::json!({
        "userCode": dc.user_code,
        "verificationUrl": dc.verification_url,
        "expiresIn": dc.expires_in_secs,
    }))
}

/// Android sign-in, step 2: poll Google until the user approves the code
/// (or cancels / it expires), then save the OAuth session.
#[tauri::command]
pub async fn yt_login_device_poll(app: AppHandle, state: State<'_, YtState>) -> Result<YtStatus, String> {
    let (device_code, interval) = state
        .pending_device
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| "login_failed: no sign-in code is pending".to_owned())?;
    let cancel = Arc::new(AtomicBool::new(false));
    if let Ok(mut g) = state.login_cancel.lock() {
        *g = Some(Arc::clone(&cancel));
    }
    let began = std::time::Instant::now();
    let result = loop {
        if cancel.load(Ordering::SeqCst) {
            break Err("cancelled: sign-in was cancelled".to_owned());
        }
        if began.elapsed() >= LOGIN_TIMEOUT {
            break Err("login_failed: sign-in timed out; try again".to_owned());
        }
        match youtube_core::youtube::login::poll_device_token(&state.http, &device_code).await {
            Ok(Some(tokens)) => {
                let session = Session::new_oauth(tokens.refresh_token, tokens.access_token, tokens.expires_in_secs);
                break save_oauth_session(&app, &state, session).await;
            }
            Ok(None) => tokio::time::sleep(Duration::from_secs(interval.max(1))).await,
            Err(e) => break Err(format!("login_failed: {e}")),
        }
    };
    if let Ok(mut g) = state.login_cancel.lock() {
        *g = None;
    }
    if let Ok(mut g) = state.pending_device.lock() {
        *g = None;
    }
    result
}

/// Saves a device-code OAuth session after checking YouTube answers
/// account calls for it (same definitive-signed-out rule as cookies).
async fn save_oauth_session(app: &AppHandle, state: &YtState, session: Session) -> Result<YtStatus, String> {
    match youtube_core::youtube::account::account(&state.client, Some(&session)).await {
        Ok(info)
            if info.name.is_none()
                && info.handle.is_none()
                && info.email.is_none()
                && info.photo.is_none()
                && info.channel_id.is_none()
                && info.channels.is_empty() =>
        {
            return Err("sign_in_required: Google approved the code but YouTube returned no account for the session".to_owned());
        }
        Err(YtError::Http(401, _)) => {
            return Err("sign_in_required: YouTube rejected the sign-in session (HTTP 401)".to_owned());
        }
        _ => {}
    }
    let cookie_saved = session.cookie().to_owned();
    state.set_session(Some(session));
    // Exact readback: an older session file must not mask a failed
    // save of this login.
    match Session::load(&state.session_dir) {
        Some(loaded) if loaded.cookie() == cookie_saved => {}
        _ => {
            return Err("login_failed: signed in but the session could not be saved on this device".to_owned());
        }
    }
    // Mirror into Android SharedPreferences: the file alone did
    // not survive restart on the test phone (beta.4/beta.5).
    #[cfg(target_os = "android")]
    crate::signin::mirror_save(app, &cookie_saved);
    let _ = app;
    Ok(status_of(state))
}

/// Verifies a handed-over cookie online and saves the session (the
/// Android sign-in path and `yt_login_cookie` both end here).
///
/// Unlike desktop (whose child only reports after landing on
/// youtube.com with its cookies minted), the Android handover is
/// verified online before saving: a google-domain-only cookie
/// carries SAPISID yet YouTube answers account calls as signed
/// out (HTTP 200, no account header — probed live), which used to
/// save a session that looked signed in but was not. Only a
/// definitive signed-out answer rejects; a network failure keeps
/// the session, like desktop. The save is then read back, so a
/// session that could not persist on the device is reported
/// instead of silently vanishing on restart.
async fn save_login_cookie(app: &AppHandle, state: &YtState, cookie: String) -> Result<YtStatus, String> {
    let session = Session::new(cookie, 0, None);
    // Diagnostics carry cookie NAMES only, never values, so the
    // exact handover gap is visible in the app (You > Sign-in
    // diagnostics) instead of a bare "try again".
    let received = session.cookie_names().join(", ");
    if !session.has_auth_cookie() {
        return Err(format!(
            "sign_in_required: the sign-in did not return a YouTube session cookie (cookies received: {received})"
        ));
    }
    // Verify online, with one retry: the youtube.com cookies are
    // seconds old at handover and a single empty/401 answer can
    // be mint lag rather than a dead session. Only a definitive
    // signed-out answer on BOTH tries rejects; a network failure
    // keeps the session, like desktop.
    let mut verdict = String::new();
    for attempt in 0..2 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(1500)).await;
        }
        match youtube_core::youtube::account::account(&state.client, Some(&session)).await {
            Ok(info)
                if info.name.is_none()
                    && info.handle.is_none()
                    && info.email.is_none()
                    && info.photo.is_none()
                    && info.channel_id.is_none()
                    && info.channels.is_empty() =>
            {
                verdict = "YouTube returned no account for the session".to_owned();
            }
            Err(YtError::Http(401, _)) => {
                verdict = "YouTube rejected the session (HTTP 401)".to_owned();
            }
            Ok(_) => {
                verdict.clear();
                break;
            }
            Err(e) => {
                // Not definitive (network/5xx/parse): keep the
                // session; the renderer's account check reports
                // the outcome either way.
                eprintln!("[youtube] sign-in verification inconclusive, keeping session: {e}");
                verdict.clear();
                break;
            }
        }
    }
    if !verdict.is_empty() {
        return Err(format!(
            "sign_in_required: Google sign-in finished but {verdict}; please try sign-in again \
             (cookies received: {received}; LOGIN_INFO {})",
            if session.has_cookie("LOGIN_INFO") { "present" } else { "missing" }
        ));
    }
    let cookie_saved = session.cookie().to_owned();
    state.set_session(Some(session));
    if Session::load(&state.session_dir).is_none() {
        return Err("login_failed: signed in but the session could not be saved on this device".to_owned());
    }
    // Mirror into Android SharedPreferences: the file alone did
    // not survive restart on the test phone (beta.4/beta.5).
    #[cfg(target_os = "android")]
    crate::signin::mirror_save(app, &cookie_saved);
    let _ = app;
    Ok(status_of(state))
}

/// Stops a running sign-in window.
#[tauri::command]
pub fn yt_login_cancel(state: State<'_, YtState>) {
    if let Ok(g) = state.login_cancel.lock() {
        if let Some(flag) = g.as_ref() {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

/// Signs out and deletes the saved session.
#[tauri::command]
pub fn yt_logout(app: AppHandle, state: State<'_, YtState>) -> YtStatus {
    state.set_session(None);
    #[cfg(target_os = "android")]
    crate::signin::mirror_clear(&app);
    let _ = &app;
    // A login profile left by a crashed sign-in still holds Google
    // cookies; sign-out forgets it too (login already does).
    youtube_core::youtube::login::forget_profile(&state.session_dir.join("login-profile"));
    status_of(&state)
}

/// Incognito on/off. While on, content calls go anonymous (no
/// session cookie, throwaway visitor) so no account history is
/// recorded server-side; resolved stream URLs from the other mode
/// are dropped either way.
#[tauri::command]
pub fn yt_set_incognito(state: State<'_, YtState>, on: bool) -> bool {
    state.client.set_incognito(on);
    youtube_core::youtube::player::stream_cache().clear();
    state.client.incognito()
}

/// Disk playback cache on/off (`playbackCache` pref, default on):
/// capped media spans are kept on disk so a seek back or replay is
/// served locally instead of re-downloading. Off = no cache reads,
/// no cache writes; existing files stay until Clear cache.
#[tauri::command]
pub fn yt_set_playback_cache(state: State<'_, YtState>, enabled: bool) -> bool {
    state.proxy.set_cache_enabled(enabled);
    state.proxy.cache_enabled()
}

#[tauri::command]
pub fn yt_set_locale(state: State<'_, YtState>, language: String) -> bool {
    let hl = language.trim().to_lowercase();
    let hl = if hl.is_empty() { "en".to_owned() } else { hl };
    state.client.set_locale(&hl, "US");
    youtube_core::youtube::player::stream_cache().clear();
    true
}

#[tauri::command]
pub fn yt_set_viewer_discretion(state: State<'_, YtState>, on: bool) -> bool {
    state.client.set_viewer_discretion(on);
    youtube_core::youtube::player::stream_cache().clear();
    state.client.viewer_discretion()
}

/// The home feed.
#[tauri::command]
pub async fn yt_home(state: State<'_, YtState>) -> Result<HomePage, String> {
    let session = state.browse_session();
    let page = youtube_core::youtube::home::home(&state.client, session.as_ref()).await.map_err(err_string);
    state.fold_rotated_cookies();
    page
}

/// The next page of the home feed (also filter-chip tokens). Returns a full
/// `HomePage`: shelves in feed order, next continuation, chips when present.
#[tauri::command]
pub async fn yt_home_continue(state: State<'_, YtState>, token: String) -> Result<HomePage, String> {
    let session = state.browse_session();
    youtube_core::youtube::home::home_continue(&state.client, &token, session.as_ref()).await.map_err(err_string)
}

/// The signed-in profile (name, handle, photo, channels). Signed out returns
/// `signedIn: false`, not an error.
#[tauri::command]
pub async fn yt_account(state: State<'_, YtState>) -> Result<AccountInfo, String> {
    let session = state.session();
    let info = youtube_core::youtube::account::account(&state.client, session.as_ref()).await.map_err(err_string);
    state.fold_rotated_cookies();
    info
}

/// Switches the channel the session acts as (`None`: the Google account's
/// own channel), saves it, and returns the refreshed profile.
#[tauri::command]
pub async fn yt_switch_channel(state: State<'_, YtState>, page_id: Option<String>) -> Result<AccountInfo, String> {
    let session = state.session().ok_or_else(|| err_string(YtError::NotSignedIn))?;
    let page_id = page_id.filter(|p| !p.trim().is_empty());
    let next = session.on_channel(page_id);
    state.set_session(Some(next.clone()));
    youtube_core::youtube::account::account(&state.client, Some(&next)).await.map_err(err_string)
}

/// The account's watch history (Continue Watching), newest first.
#[tauri::command]
pub async fn yt_history(state: State<'_, YtState>) -> Result<Vec<Video>, String> {
    let session = state.session();
    youtube_core::youtube::library::history(&state.client, session.as_ref()).await.map_err(err_string)
}

/// A muted hover-preview stream for a video (lowest dash pair without audio,
/// else lowest progressive, else HLS).
#[tauri::command]
pub async fn yt_preview(state: State<'_, YtState>, video_id: String) -> Result<StreamChoice, String> {
    let session = state.browse_session();
    youtube_core::youtube::player::preview_stream(&state.client, &state.stream_http, &state.solver, &video_id, session.as_ref())
        .await
        .map_err(err_string)
}

/// YouTube search. `filters` (optional): `{sort, uploadDate, type,
/// duration}` — see `SearchFilters` for accepted values; omitted/null
/// is the plain relevance search.
#[tauri::command]
pub async fn yt_search(state: State<'_, YtState>, query: String, continuation: Option<String>, filters: Option<SearchFilters>) -> Result<SearchPage, String> {
    let session = state.browse_session();
    youtube_core::youtube::search::search_filtered(&state.client, &query, continuation.as_deref(), filters.as_ref(), session.as_ref()).await.map_err(err_string)
}

/// Search suggestions for the search box.
#[tauri::command]
pub async fn yt_suggest(state: State<'_, YtState>, query: String) -> Result<Vec<String>, String> {
    youtube_core::youtube::search::suggestions(&state.client, &query).await.map_err(err_string)
}

/// The watch page: details, streams, subtitles, related, comments
/// (first page + token), SponsorBlock, audio tracks, storyboard,
/// chapters and the most-replayed heatmap. `audioTrackId` picks a
/// dubbed/descriptive track (default: original); `refresh: true`
/// bypasses the stream cache (403 recovery).
#[tauri::command]
pub async fn yt_watch(state: State<'_, YtState>, video_id: String, max_height: Option<u32>, sponsorblock: Option<bool>, audio_track_id: Option<String>, refresh: Option<bool>) -> Result<WatchPage, String> {
    let session = state.browse_session();
    let options = youtube_core::youtube::watch::WatchOptions {
        audio_track_id: audio_track_id.filter(|id| !id.is_empty()),
        refresh_stream: refresh.unwrap_or(false),
    };
    youtube_core::youtube::watch::watch_with_options(&state.client, &state.stream_http, &state.solver, &video_id, session.as_ref(), max_height.unwrap_or(0), sponsorblock.unwrap_or(true), &options)
        .await
        .map_err(err_string)
}

/// Fresh streams for a video — the audio-track switch and the
/// 403/expired-URL recovery (`refresh: true`) without reloading the
/// whole watch page. Returns `{videoId, streams, audioTracks,
/// storyboard, subtitles}`; each dash_pair stream carries
/// `audioTrackId`/`audioLanguage`.
#[tauri::command]
pub async fn yt_stream(state: State<'_, YtState>, video_id: String, max_height: Option<u32>, audio_track_id: Option<String>, refresh: Option<bool>) -> Result<StreamResolution, String> {
    let session = state.browse_session();
    let info = youtube_core::youtube::player::resolve_stream_with_audio(
        &state.client,
        &state.stream_http,
        &state.solver,
        &video_id,
        session.as_ref(),
        max_height.unwrap_or(0).max(youtube_core::youtube::player::OFFER_MAX_HEIGHT),
        audio_track_id.as_deref().filter(|id| !id.is_empty()),
        refresh.unwrap_or(false),
    )
    .await
    .map_err(err_string)?;
    Ok(StreamResolution {
        video_id,
        streams: info.streams,
        audio_tracks: info.audio_tracks,
        storyboard: info.storyboard,
        subtitles: info.subtitles,
    })
}

/// Drops cached stream URLs for one video (all qualities/tracks), so
/// the next resolve asks YouTube again. The 403 recovery can also
/// just pass `refresh: true` to `yt_stream`/`yt_watch`.
#[tauri::command]
pub fn yt_stream_invalidate(video_id: String) {
    youtube_core::youtube::player::stream_cache().invalidate_video(&video_id);
}

/// A page of comments by continuation token.
#[tauri::command]
pub async fn yt_comments(state: State<'_, YtState>, continuation: String) -> Result<CommentsPage, String> {
    let session = state.browse_session();
    youtube_core::youtube::comments::comments(&state.client, &continuation, session.as_ref()).await.map_err(err_string)
}

/// A comment's replies by continuation token.
#[tauri::command]
pub async fn yt_replies(state: State<'_, YtState>, continuation: String) -> Result<CommentsPage, String> {
    let session = state.browse_session();
    youtube_core::youtube::comments::replies(&state.client, &continuation, session.as_ref()).await.map_err(err_string)
}

/// Posts a top-level comment; returns the created comment. Either
/// `createCommentParams` (from the first comments page:
/// `comments.createCommentParams` on the watch payload /
/// `yt_comments`) or just `videoId` (params are fetched first).
#[tauri::command]
pub async fn yt_comment_post(state: State<'_, YtState>, create_comment_params: Option<String>, video_id: Option<String>, text: String) -> Result<Comment, String> {
    let session = state.session();
    match create_comment_params.filter(|p| !p.trim().is_empty()) {
        Some(params) => youtube_core::youtube::comments::post_comment(&state.client, session.as_ref(), &params, &text).await.map_err(err_string),
        None => {
            let video_id = video_id.unwrap_or_default();
            youtube_core::youtube::comments::post_comment_for_video(&state.client, session.as_ref(), &video_id, &text).await.map_err(err_string)
        }
    }
}

/// The signed-in account's playlists (playlist picker).
#[tauri::command]
pub async fn yt_playlists(state: State<'_, YtState>) -> Result<Vec<Playlist>, String> {
    let session = state.session();
    youtube_core::youtube::library::user_playlists(&state.client, session.as_ref()).await.map_err(err_string)
}

/// Creates a playlist (`privacy`: public|unlisted|private, default
/// private), optionally seeded with `videoId`. Returns the playlist.
#[tauri::command]
pub async fn yt_playlist_create(state: State<'_, YtState>, title: String, privacy: Option<String>, video_id: Option<String>) -> Result<Playlist, String> {
    let session = state.session();
    youtube_core::youtube::library::create_playlist(&state.client, session.as_ref(), &title, privacy.as_deref().unwrap_or("private"), video_id.as_deref())
        .await
        .map_err(err_string)
}

/// Adds a video to a playlist (same as `yt_action` addToPlaylist).
#[tauri::command]
pub async fn yt_playlist_add(state: State<'_, YtState>, video_id: String, playlist_id: String) -> Result<(), String> {
    let session = state.session();
    let action = youtube_core::youtube::actions::Action::AddToPlaylist { video_id, playlist_id };
    youtube_core::youtube::actions::act(&state.client, session.as_ref(), &action).await.map_err(err_string)
}

/// Removes a video from a playlist (`setVideoId` when the playlist
/// page provided one).
#[tauri::command]
pub async fn yt_playlist_remove(state: State<'_, YtState>, video_id: String, playlist_id: String, set_video_id: Option<String>) -> Result<(), String> {
    let session = state.session();
    let action = youtube_core::youtube::actions::Action::RemoveFromPlaylist { video_id, playlist_id, set_video_id };
    youtube_core::youtube::actions::act(&state.client, session.as_ref(), &action).await.map_err(err_string)
}

/// Deletes one of the account's playlists (not WL/LL).
#[tauri::command]
pub async fn yt_playlist_delete(state: State<'_, YtState>, playlist_id: String) -> Result<(), String> {
    let session = state.session();
    youtube_core::youtube::library::delete_playlist(&state.client, session.as_ref(), &playlist_id).await.map_err(err_string)
}

/// Subscribed channels as an export document `{exportedAt, channels:
/// [{channelId, title, handle, url}]}` for the frontend to save.
#[tauri::command]
pub async fn yt_subscriptions_export(state: State<'_, YtState>) -> Result<SubscriptionsExport, String> {
    let session = state.session();
    youtube_core::youtube::subscriptions::export_subscriptions(&state.client, session.as_ref()).await.map_err(err_string)
}

/// Subscribes to every id in `channelIds`; returns `{subscribed,
/// failedChannelIds}`.
#[tauri::command]
pub async fn yt_subscriptions_import(state: State<'_, YtState>, channel_ids: Vec<String>) -> Result<SubscriptionsImport, String> {
    let session = state.session();
    youtube_core::youtube::subscriptions::import_subscriptions(&state.client, session.as_ref(), &channel_ids).await.map_err(err_string)
}

/// DeArrow community title/thumbnail for a video (opt-in setting
/// only; the frontend decides when to call this).
#[tauri::command]
pub async fn yt_dearrow(state: State<'_, YtState>, video_id: String) -> Result<DearrowBranding, String> {
    youtube_core::youtube::dearrow::branding(&state.http, &video_id).await.map_err(err_string)
}

/// Return YouTube Dislike votes for a video (opt-in setting
/// only; the frontend decides when to call this).
#[tauri::command]
pub async fn yt_return_dislike(state: State<'_, YtState>, video_id: String) -> Result<youtube_core::youtube::ryd::DislikeVotes, String> {
    youtube_core::youtube::ryd::votes(&state.http, &video_id).await.map_err(err_string)
}

/// The subscriptions feed.
#[tauri::command]
pub async fn yt_subscriptions(state: State<'_, YtState>) -> Result<Vec<Video>, String> {
    let session = state.session();
    youtube_core::youtube::subscriptions::subscriptions(&state.client, session.as_ref()).await.map_err(err_string)
}

/// One page of subscription videos (`{videos, continuation}`).
#[tauri::command]
pub async fn yt_subscriptions_feed(state: State<'_, YtState>, continuation: Option<String>) -> Result<SubscriptionsFeed, String> {
    let session = state.session();
    youtube_core::youtube::subscriptions::subscriptions_feed(&state.client, session.as_ref(), continuation.as_deref())
        .await
        .map_err(err_string)
}

/// Notifications inbox videos, signed in only.
#[tauri::command]
pub async fn yt_notifications(state: State<'_, YtState>) -> Result<Vec<Video>, String> {
    let session = state.session();
    youtube_core::youtube::subscriptions::notifications(&state.client, session.as_ref()).await.map_err(err_string)
}

/// One page of subscribed channels with bell state (`{channels:
/// [{id, title, handle, thumbnails, subscribers, notificationLevel,
/// notificationParams}], continuation}`).
#[tauri::command]
pub async fn yt_subscribed_channels(state: State<'_, YtState>, continuation: Option<String>) -> Result<SubscribedChannelsPage, String> {
    let session = state.session();
    youtube_core::youtube::subscriptions::subscribed_channels(&state.client, session.as_ref(), continuation.as_deref())
        .await
        .map_err(err_string)
}

/// Sets a channel's bell level (`all`/`personalized`/`none`) using
/// the served `params` for that level. Returns `{channelId, level,
/// verified}`; errors honestly when no params were served.
#[tauri::command]
pub async fn yt_subscription_notification(
    state: State<'_, YtState>,
    channel_id: String,
    level: String,
    params: String,
) -> Result<NotificationPreferenceResult, String> {
    let session = state.session();
    youtube_core::youtube::subscriptions::set_notification_preference(
        &state.client,
        session.as_ref(),
        &channel_id,
        &level,
        &params,
    )
    .await
    .map_err(err_string)
}

/// The Shorts player feed: seedless (sidebar), seeded by a clicked
/// Short (`seedVideoId` leads), or the next sequence batch
/// (`continuation`). Returns `{items, continuation}`.
#[tauri::command]
pub async fn yt_shorts_feed(
    state: State<'_, YtState>,
    seed_video_id: Option<String>,
    continuation: Option<String>,
) -> Result<ShortsFeed, String> {
    let session = state.browse_session();
    youtube_core::youtube::shorts::shorts_feed(
        &state.client,
        session.as_ref(),
        seed_video_id.as_deref(),
        continuation.as_deref(),
    )
    .await
    .map_err(err_string)
}

/// Overlay detail for one Short (handle, like/comment counts,
/// subscribe state, search chip, comments token).
#[tauri::command]
pub async fn yt_shorts_item(state: State<'_, YtState>, video_id: String) -> Result<ShortItem, String> {
    let session = state.browse_session();
    youtube_core::youtube::shorts::shorts_item(&state.client, session.as_ref(), &video_id).await.map_err(err_string)
}

/// The signed-in library.
#[tauri::command]
pub async fn yt_library(state: State<'_, YtState>) -> Result<LibraryPage, String> {
    let session = state.session();
    youtube_core::youtube::library::library(&state.client, session.as_ref()).await.map_err(err_string)
}

/// One library section's page (`history` | `playlists` | `liked` |
/// `watchLater` | `yourVideos`), first page or continuation page.
#[tauri::command]
pub async fn yt_library_section(state: State<'_, YtState>, section: String, continuation: Option<String>) -> Result<LibrarySectionPage, String> {
    let session = state.session();
    youtube_core::youtube::library::library_section(&state.client, session.as_ref(), &section, continuation.as_deref())
        .await
        .map_err(err_string)
}

/// Removes one history entry by the feedback token it carried.
#[tauri::command]
pub async fn yt_history_remove(state: State<'_, YtState>, feedback_token: String) -> Result<(), String> {
    let session = state.session();
    youtube_core::youtube::library::remove_from_history(&state.client, session.as_ref(), &feedback_token)
        .await
        .map_err(err_string)
}

/// A playlist's items.
#[tauri::command]
pub async fn yt_playlist(state: State<'_, YtState>, playlist_id: String, continuation: Option<String>) -> Result<PlaylistPage, String> {
    let session = state.browse_session();
    youtube_core::youtube::library::playlist(&state.client, &playlist_id, continuation.as_deref(), session.as_ref()).await.map_err(err_string)
}

/// A channel page.
#[tauri::command]
pub async fn yt_channel(state: State<'_, YtState>, channel_id: String, tab: Option<String>, continuation: Option<String>) -> Result<ChannelPage, String> {
    let session = state.browse_session();
    youtube_core::youtube::channel::channel(&state.client, &channel_id, tab.as_deref(), continuation.as_deref(), session.as_ref()).await.map_err(err_string)
}

/// An account action (like, subscribe, watch later, add to playlist,
/// likeComment/unlikeComment, postComment, createPlaylist...).
/// Returns the created comment / playlist for those two kinds,
/// `null` for the rest.
#[tauri::command]
pub async fn yt_action(state: State<'_, YtState>, action: serde_json::Value) -> Result<serde_json::Value, String> {
    let session = state.session();
    let kind = action.get("kind").and_then(serde_json::Value::as_str).unwrap_or_default();
    let text_of = |keys: &[&str]| keys.iter().find_map(|k| action.get(k).and_then(serde_json::Value::as_str)).unwrap_or_default().to_owned();
    match kind {
        "postComment" => {
            let text = text_of(&["text"]);
            let params = text_of(&["createCommentParams", "params"]);
            let comment = if params.trim().is_empty() {
                youtube_core::youtube::comments::post_comment_for_video(&state.client, session.as_ref(), &text_of(&["videoId"]), &text).await
            } else {
                youtube_core::youtube::comments::post_comment(&state.client, session.as_ref(), &params, &text).await
            }
            .map_err(err_string)?;
            serde_json::to_value(comment).map_err(|e| e.to_string())
        }
        "createPlaylist" => {
            let title = text_of(&["title", "name"]);
            let privacy = text_of(&["privacy"]);
            let video_id = text_of(&["videoId"]);
            let playlist = youtube_core::youtube::library::create_playlist(
                &state.client,
                session.as_ref(),
                &title,
                if privacy.is_empty() { "private" } else { &privacy },
                Some(video_id.as_str()).filter(|v| !v.is_empty()),
            )
            .await
            .map_err(err_string)?;
            serde_json::to_value(playlist).map_err(|e| e.to_string())
        }
        _ => {
            youtube_core::youtube::actions::act_json(&state.client, session.as_ref(), &action).await.map_err(err_string)?;
            Ok(serde_json::Value::Null)
        }
    }
}

/// Registers a stream on the loopback media proxy and returns the proxy URLs.
#[tauri::command]
pub fn yt_stream_proxy(state: State<'_, YtState>, stream: StreamChoice) -> serde_json::Value {
    let (video_url, audio_url, hls_url) = state.proxy.register_stream(&stream);
    serde_json::json!({ "videoUrl": video_url, "audioUrl": audio_url, "hlsUrl": hls_url, "base": state.proxy.base_url() })
}

/// The loopback media proxy's base URL.
#[tauri::command]
pub fn yt_proxy_base(state: State<'_, YtState>) -> String {
    state.proxy.base_url()
}

/// SponsorBlock segments for a video.
#[tauri::command]
pub async fn yt_sponsorblock(state: State<'_, YtState>, video_id: String) -> Result<Vec<SponsorSegment>, String> {
    youtube_core::youtube::sponsorblock::segments(&state.http, &video_id).await.map_err(|e| format!("sponsorblock: {e:#}"))
}

/// The APK probe report (for the About screen).
#[tauri::command]
pub fn yt_probe_report() -> ProbeReport {
    youtube_core::youtube::probe_report::report_json()
}

/// Starts an offline download in the background (AniFam port:
/// at most two transfers at once, FIFO queue, pause/resume with
/// Range, retry, audio-only and a saved subtitle track).
/// `subtitle_lang`: `None` = default track (English/manual first),
/// `Some("")` = no subtitles, `Some(lang)` = that language.
/// `audio_itag`/`audio_track_id` are the modal's exact audio
/// rendition/track pick; omitted means the playback default.
#[tauri::command]
pub async fn yt_download_start(
    app: AppHandle,
    state: State<'_, YtState>,
    video_id: String,
    max_height: Option<u32>,
    audio_only: Option<bool>,
    subtitle_lang: Option<String>,
    audio_itag: Option<u32>,
    audio_track_id: Option<String>,
    subtitle_langs: Option<Vec<String>>,
    subtitle_format: Option<String>,
    save_thumbnail: Option<bool>,
    video_codec: Option<String>,
    allowed_codecs: Option<Vec<String>>,
    mark_watched: Option<bool>,
) -> Result<String, String> {
    start_download(
        &app,
        &state,
        video_id,
        max_height.unwrap_or(0),
        audio_only.unwrap_or(false),
        subtitle_lang,
        DownloadPick {
            audio_itag: audio_itag.filter(|i| *i > 0),
            audio_track_id: audio_track_id.filter(|id| !id.is_empty() && id != "default"),
            subtitle_langs: subtitle_langs.unwrap_or_default(),
            subtitle_format: subtitle_format.unwrap_or_else(|| "vtt".into()),
            save_thumbnail: save_thumbnail.unwrap_or(true),
            video_codec: video_codec.unwrap_or_else(|| "Auto".into()),
            allowed_codecs: allowed_codecs.unwrap_or_default(),
            mark_watched: mark_watched.unwrap_or(false),
        },
    )
}

/// The exact audio rendition/track a download was started with.
#[derive(Clone)]
struct DownloadPick {
    audio_itag: Option<u32>,
    audio_track_id: Option<String>,
    subtitle_langs: Vec<String>,
    subtitle_format: String,
    save_thumbnail: bool,
    video_codec: String,
    allowed_codecs: Vec<String>,
    mark_watched: bool,
}
impl Default for DownloadPick {
    fn default() -> Self { Self { audio_itag: None, audio_track_id: None, subtitle_langs: Vec::new(), subtitle_format: "vtt".into(), save_thumbnail: true, video_codec: "Auto".into(), allowed_codecs: Vec::new(), mark_watched: false } }
}

/// Resumes a parked (paused / failed / interrupted) download from
/// its saved partials at the stored quality/mode. Fresh stream URLs
/// are resolved, so an expired URL never blocks a resume.
#[tauri::command]
pub async fn yt_download_resume(app: AppHandle, state: State<'_, YtState>, id: String) -> Result<bool, String> {
    let dir = state.downloads_dir();
    let Some(meta) = youtube_core::youtube::downloads::load_meta(&dir, &id) else {
        return Ok(false);
    };
    if meta.state == "complete" {
        return Ok(false);
    }
    let subtitle_lang = if meta.subtitle_none {
        Some(String::new())
    } else if meta.subtitle_lang.is_empty() {
        None
    } else {
        Some(meta.subtitle_lang.clone())
    };
    let pick = DownloadPick {
        audio_itag: (meta.audio_itag > 0).then_some(meta.audio_itag),
        audio_track_id: (!meta.audio_track_id.is_empty()).then(|| meta.audio_track_id.clone()),
        subtitle_langs: meta.subtitle_langs.clone(),
        subtitle_format: if meta.subtitle_format.is_empty() { "vtt".into() } else { meta.subtitle_format.clone() },
        save_thumbnail: meta.save_thumbnail,
        ..Default::default()
    };
    start_download(&app, &state, id, meta.quality, meta.audio_only, subtitle_lang, pick)?;
    Ok(true)
}

fn start_download(
    app: &AppHandle,
    state: &YtState,
    video_id: String,
    max_height: u32,
    audio_only: bool,
    subtitle_lang: Option<String>,
    pick: DownloadPick,
) -> Result<String, String> {
    use youtube_core::youtube::downloads as dl;
    let session = state.session();
    let http = state.stream_http.clone();
    let client = Arc::clone(&state.client);
    let solver = Arc::clone(&state.solver);
    let gate = Arc::clone(&state.download_gate);
    let progress_map = Arc::clone(&state.download_progress);
    let control = Arc::new(AtomicU8::new(dl::DL_RUN));
    // Claim the folder for this download under the folder-change
    // lock: either the change sees this download running, or this
    // download sees the change in progress and waits.
    let dir = {
        let changing_guard = state.downloads_folder_changing.lock();
        if changing_guard.as_ref().map(|g| **g).unwrap_or(false) {
            return Err("The downloads folder is changing. Wait for it to finish, then download.".to_owned());
        }
        let dir = state.downloads_dir();
        match state.download_cancels.lock() {
            Ok(mut g) => {
                // A second start for the same video would race the
                // first on the same files and overwrite its control.
                if g.contains_key(&video_id) {
                    return Err("That video is already downloading.".to_owned());
                }
                g.insert(video_id.clone(), Arc::clone(&control));
            }
            Err(_) => return Err("download state unavailable".to_owned()),
        }
        dir
    };
    let cancels = Arc::clone(&state.download_cancels);
    let id = video_id.clone();
    let return_id = video_id.clone();
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let result = run_download(
            &app2, &client, &http, &solver, &gate, &progress_map, &video_id,
            max_height, audio_only, subtitle_lang, pick, session.as_ref(), &dir, &control,
        )
        .await;
        if let Ok(mut g) = cancels.lock() {
            g.remove(&video_id);
        }
        if let Ok(mut g) = progress_map.lock() {
            g.remove(&video_id);
        }
        match result {
            Ok(item) => {
                let _ = app2.emit("yt-download-done", item);
            }
            Err(e) if dl::is_pause_error(&e) => {
                // The core already emitted the paused progress
                // restatement; a pause is not a failure toast.
            }
            Err(e) if dl::is_cancel_error(&e) => {
                let _ = app2.emit(
                    "yt-download-error",
                    serde_json::json!({ "videoId": id, "error": "cancelled", "cancelled": true }),
                );
            }
            Err(e) => {
                let _ = app2.emit(
                    "yt-download-error",
                    serde_json::json!({ "videoId": id, "error": err_string(e) }),
                );
            }
        }
    });
    Ok(return_id)
}

/// Picks the subtitle track to save: the requested language, else
/// English manual, else the default track, else manual, else ASR.
/// Never an auto-translated variant when an original exists.
fn pick_subtitle<'a>(
    subs: &'a [youtube_core::youtube::models::Subtitle],
    want: Option<&str>,
) -> Option<&'a youtube_core::youtube::models::Subtitle> {
    let lang = want?;
    if lang.is_empty() {
        return None;
    }
    if lang != "auto" {
        if let Some(s) = subs.iter().find(|s| s.language_code == lang && s.kind != "asr-translated") {
            return Some(s);
        }
    }
    subs.iter()
        .find(|s| s.language_code.starts_with("en") && !s.is_auto_generated && s.kind != "asr-translated")
        .or_else(|| subs.iter().find(|s| s.is_default && s.kind != "asr-translated"))
        .or_else(|| subs.iter().find(|s| !s.is_auto_generated && s.kind != "asr-translated"))
        .or_else(|| subs.iter().find(|s| s.kind != "asr-translated"))
        .or_else(|| subs.first())
}

#[allow(clippy::too_many_arguments)]
async fn run_download(
    app: &AppHandle,
    client: &InnertubeClient,
    http: &reqwest::Client,
    solver: &Solver,
    gate: &Arc<youtube_core::youtube::downloads::DownloadGate>,
    progress_map: &Arc<Mutex<HashMap<String, serde_json::Value>>>,
    video_id: &str,
    max_height: u32,
    audio_only: bool,
    subtitle_lang: Option<String>,
    pick: DownloadPick,
    session: Option<&Session>,
    dir: &Path,
    control: &Arc<AtomicU8>,
) -> Result<youtube_core::youtube::downloads::DownloadListItem, YtError> {
    use youtube_core::youtube::downloads as dl;
    let quality = if max_height == 0 { 1080 } else { max_height };
    let existing = dl::load_meta(dir, video_id);
    // Same pick = same quality/mode and, when the modal named an
    // exact rendition/track, the same itag/track. A different
    // bitrate is a different download, not "already downloaded",
    // and its partials must not resume into the new rendition.
    let same_pick = |m: &dl::DownloadMeta| {
        m.quality == quality
            && m.audio_only == audio_only
            && pick.audio_itag.is_none_or(|itag| m.audio_itag == 0 || m.audio_itag == itag)
            && match &pick.audio_track_id {
                Some(track) => &m.audio_track_id == track,
                None => m.audio_track_id.is_empty(),
            }
    };
    // Already complete at this quality/mode/pick: nothing to fetch.
    if let Some(m) = &existing {
        if m.state == "complete" && same_pick(m) {
            if let Some(item) = dl::list_all_downloads(dir).into_iter().find(|i| i.id == video_id) {
                return Ok(item);
            }
        }
    }
    let resume = existing
        .as_ref()
        .map(|m| m.state != "complete" && same_pick(m))
        .unwrap_or(false);

    // Resolve first (fresh URLs), so the queued entry already has
    // its title/channel/quality persisted before it waits. The
    // exact audio itag/track resolves here, not the AAC default.
    let info = youtube_core::youtube::player::resolve_stream_with_audio_format(
        client,
        http,
        solver,
        video_id,
        session,
        quality,
        pick.audio_track_id.as_deref(),
        pick.audio_itag,
        false,
    )
    .await?;
    // Prefer the best H.264 dash_pair (the ladder now leads with VP9
    // WebM per height, which must not land in an .mp4 download),
    // else any dash_pair, else progressive.
    let codec_of = |mime: &str| -> &'static str {
        let m = mime.to_lowercase();
        if m.contains("vp9") || m.contains("vp09") || m.contains("webm") { "vp9" }
        else if m.contains("av01") || m.contains("av1") { "av1" } else { "h264" }
    };
    let allowed = |s: &youtube_core::youtube::models::StreamChoice| {
        pick.allowed_codecs.is_empty() || pick.allowed_codecs.iter().any(|c| c == codec_of(&s.mime))
    };
    let preferred = match pick.video_codec.as_str() {
        "H.264" => Some("h264"), "VP9" => Some("vp9"), "AV1" => Some("av1"), _ => None,
    };
    let stream = preferred
        .and_then(|want| info.streams.iter().find(|s| s.kind == "dash_pair" && allowed(s) && codec_of(&s.mime) == want))
        .or_else(|| info.streams.iter().find(|s| s.kind == "dash_pair" && allowed(s) && s.mime.contains("avc1")))
        .or_else(|| info.streams.iter().find(|s| s.kind == "dash_pair" && allowed(s)))
        .or_else(|| info.streams.iter().find(|s| s.kind == "progressive" && allowed(s)))
        .cloned()
        .ok_or_else(|| YtError::NoPlayableFormat("no downloadable stream for the enabled codecs".into()))?;
    let details = info.details.clone().unwrap_or_default();
    let want_lang = subtitle_lang.as_deref().map(|l| if l.is_empty() { "" } else { l }).unwrap_or("auto");
    let subtitle = pick_subtitle(&info.subtitles, Some(want_lang)).map(|s| dl::SubtitleChoice {
        url: s.url.clone(),
        language_code: s.language_code.clone(),
        name: s.name.clone(),
    });
    let subtitles: Vec<dl::SubtitleChoice> = if want_lang.is_empty() { Vec::new() } else if pick.subtitle_langs.is_empty() {
        subtitle.clone().into_iter().collect()
    } else {
        pick.subtitle_langs.iter().filter_map(|lang| pick_subtitle(&info.subtitles, Some(lang))).map(|s| dl::SubtitleChoice {
            url: s.url.clone(), language_code: s.language_code.clone(), name: s.name.clone(),
        }).collect()
    };
    let mut meta = dl::DownloadMeta {
        id: video_id.to_owned(),
        title: details.title.clone(),
        channel: details.channel_name.clone(),
        duration_secs: details.duration_secs,
        audio: stream.audio_url.is_some(),
        thumbnail_url: best_thumb_url(&details.thumbnails),
        downloaded_at: existing.as_ref().map(|m| m.downloaded_at).unwrap_or(0),
        quality,
        state: "queued".into(),
        error: String::new(),
        total_bytes: existing.as_ref().map(|m| m.total_bytes).unwrap_or(0),
        done_bytes: existing.as_ref().map(|m| m.done_bytes).unwrap_or(0),
        audio_only,
        audio_itag: stream.audio_itag.unwrap_or(0),
        audio_bitrate: stream.audio_bitrate.unwrap_or(0),
        audio_mime: stream.audio_mime.clone().unwrap_or_default(),
        audio_track_id: stream.audio_track_id.clone().unwrap_or_default(),
        subtitle_lang: subtitle.as_ref().map(|s| s.language_code.clone()).unwrap_or_default(),
        subtitle_name: subtitle.as_ref().map(|s| s.name.clone()).unwrap_or_default(),
        subtitle_none: want_lang.is_empty(),
        subtitle_langs: subtitles.iter().map(|s| s.language_code.clone()).collect(),
        subtitle_format: pick.subtitle_format.clone(),
        save_thumbnail: pick.save_thumbnail,
    };
    dl::write_meta(dir, &meta);

    let emit = |app: &AppHandle, map: &Arc<Mutex<HashMap<String, serde_json::Value>>>, p: &dl::DownloadProgress| {
        let payload = serde_json::json!({
            "videoId": p.video_id,
            "done": p.done,
            "total": p.total,
            "speedBps": p.speed_bps,
            "state": p.state,
            "queuePos": p.queue_pos,
            "title": meta.title,
            "channel": meta.channel,
            "quality": quality,
            "audioOnly": audio_only,
            "audioItag": meta.audio_itag,
            "audioBitrate": meta.audio_bitrate,
            "audioMime": meta.audio_mime,
            "audioTrackId": meta.audio_track_id,
        });
        if let Ok(mut g) = map.lock() {
            g.insert(p.video_id.clone(), payload.clone());
        }
        let _ = app.emit("yt-download-progress", payload);
    };

    // FIFO queue: at most two transfers at once.
    let app_q = app.clone();
    let map_q = Arc::clone(progress_map);
    let meta_q = meta.clone();
    let permit = gate
        .acquire(video_id, control, move |pos| {
            let payload = serde_json::json!({
                "videoId": video_id,
                "done": meta_q.done_bytes,
                "total": meta_q.total_bytes,
                "speedBps": 0,
                "state": "queued",
                "queuePos": pos,
                "title": meta_q.title,
                "channel": meta_q.channel,
                "quality": quality,
                "audioOnly": audio_only,
                "audioItag": meta_q.audio_itag,
                "audioBitrate": meta_q.audio_bitrate,
                "audioMime": meta_q.audio_mime,
                "audioTrackId": meta_q.audio_track_id,
            });
            if let Ok(mut g) = map_q.lock() {
                g.insert(video_id.to_owned(), payload.clone());
            }
            let _ = app_q.emit("yt-download-progress", payload);
        })
        .await;
    let Some(_permit) = permit else {
        // Paused or cancelled while queued.
        let s = control.load(Ordering::Relaxed);
        if s == dl::DL_PAUSE {
            meta.state = "paused".into();
            dl::write_meta(dir, &meta);
            emit(app, progress_map, &dl::DownloadProgress {
                video_id: video_id.to_owned(),
                done: meta.done_bytes,
                total: meta.total_bytes,
                speed_bps: 0,
                state: "paused".into(),
                queue_pos: 0,
            });
            return Err(YtError::Other("download paused".into()));
        }
        dl::remove_partial(dir, video_id);
        return Err(YtError::Other("download cancelled".into()));
    };

    let app2 = app.clone();
    let map2 = Arc::clone(progress_map);
    let meta2 = meta.clone();
    let progress = move |p: dl::DownloadProgress| {
        let payload = serde_json::json!({
            "videoId": p.video_id,
            "done": p.done,
            "total": p.total,
            "speedBps": p.speed_bps,
            "state": p.state,
            "queuePos": p.queue_pos,
            "title": meta2.title,
            "channel": meta2.channel,
            "quality": quality,
            "audioOnly": audio_only,
            "audioItag": meta2.audio_itag,
            "audioBitrate": meta2.audio_bitrate,
            "audioMime": meta2.audio_mime,
            "audioTrackId": meta2.audio_track_id,
        });
        if let Ok(mut g) = map2.lock() {
            g.insert(p.video_id.clone(), payload.clone());
        }
        let _ = app2.emit("yt-download-progress", payload);
    };
    let options = dl::DownloadOptions { audio_only, subtitle, subtitles, subtitle_format: pick.subtitle_format.clone(), save_thumbnail: pick.save_thumbnail, resume };
    let path = dl::download_video_ex(http, video_id, &stream, meta, dir, Arc::clone(control), options, progress).await?;
    if pick.mark_watched {
        // Opening the signed-in watch page is what records history
        // (actions::save_to_history documents there is no separate
        // history endpoint); best-effort, download already landed.
        let _ = youtube_core::youtube::watch::fetch_next(client, video_id, session).await;
    }
    dl::list_all_downloads(dir)
        .into_iter()
        .find(|i| i.id == video_id)
        .ok_or_else(|| YtError::Other(format!("download finished but {video_id} was not listed ({})", path.display())))
}

/// Picks the thumbnail closest to 720 px wide, or the last one.
pub fn best_thumb_url(thumbs: &[youtube_core::youtube::models::Thumbnail]) -> String {
    if thumbs.is_empty() {
        return String::new();
    }
    thumbs
        .iter()
        .min_by_key(|t| (t.width as i64 - 720).abs())
        .map(|t| t.url.clone())
        .unwrap_or_default()
}

/// Lists offline downloads, complete and parked, with live state
/// overlaid for downloads actually running/queued.
#[tauri::command]
pub fn yt_download_list(state: State<'_, YtState>) -> Vec<youtube_core::youtube::downloads::DownloadListItem> {
    let mut items = youtube_core::youtube::downloads::list_all_downloads(&state.downloads_dir());
    if let Ok(progress) = state.download_progress.lock() {
        for item in &mut items {
            if let Some(p) = progress.get(&item.id) {
                if let Some(s) = p.get("state").and_then(|v| v.as_str()) {
                    item.state = s.to_owned();
                    item.complete = false;
                }
                if let Some(done) = p.get("done").and_then(|v| v.as_u64()) {
                    item.bytes = done;
                }
                if let Some(total) = p.get("total").and_then(|v| v.as_u64()) {
                    if total > 0 {
                        item.total_bytes = total;
                    }
                }
            }
        }
    }
    items
}

/// Removes an offline download (all files). A running download
/// must be cancelled first, so a delete cannot race its writer.
#[tauri::command]
pub fn yt_download_remove(state: State<'_, YtState>, id: String) -> Result<(), String> {
    if state.download_cancels.lock().map(|g| g.contains_key(&id)).unwrap_or(false) {
        return Err("Cancel the download first, then delete it.".to_owned());
    }
    youtube_core::youtube::downloads::remove_download(&state.downloads_dir(), &id).map_err(err_string)
}

/// Pauses an in-flight download: the transfer stops, partials and
/// state stay on disk for a Range resume. Returns whether a running
/// download was found.
#[tauri::command]
pub fn yt_download_pause(app: AppHandle, state: State<'_, YtState>, id: String) -> bool {
    use youtube_core::youtube::downloads as dl;
    let found = match state.download_cancels.lock() {
        Ok(g) => match g.get(&id) {
            Some(flag) => {
                flag.store(dl::DL_PAUSE, Ordering::SeqCst);
                true
            }
            None => false,
        },
        Err(_) => false,
    };
    if found {
        // Restate the last progress as paused at once (AniFam), so
        // the card flips before the transfer winds down.
        if let Ok(progress) = state.download_progress.lock() {
            if let Some(mut p) = progress.get(&id).cloned() {
                p["state"] = serde_json::json!("paused");
                p["speedBps"] = serde_json::json!(0);
                let _ = app.emit("yt-download-progress", p);
            }
        }
    }
    found
}

/// Cancels a download: a running one stops and its partials are
/// removed; a parked one loses its partials/state (a completed copy
/// from before survives). Returns whether anything was cancelled.
#[tauri::command]
pub fn yt_download_cancel(state: State<'_, YtState>, id: String) -> bool {
    use youtube_core::youtube::downloads as dl;
    let running = match state.download_cancels.lock() {
        Ok(g) => match g.get(&id) {
            Some(flag) => {
                flag.store(dl::DL_CANCEL, Ordering::SeqCst);
                true
            }
            None => false,
        },
        Err(_) => false,
    };
    if running {
        return true;
    }
    let dir = state.downloads_dir();
    if dl::load_meta(&dir, &id).is_some() {
        dl::remove_partial(&dir, &id);
        return true;
    }
    false
}

/// Opens the offline downloads folder in the OS file manager
/// (round 7), via the opener plugin like `dl_reveal`.
#[tauri::command]
pub fn yt_download_reveal(app: AppHandle, state: State<'_, YtState>) -> Result<(), String> {
    let dir = state.downloads_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("downloads folder: {e}"))?;
    app.opener()
        .open_path(dir.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|e| format!("open downloads folder: {e}"))
}

/* ------------- downloads folder, storage size, cache ------------- */
// Feature 5 (change the downloads folder) + feature 8 (storage
// sizes and clear cache in Settings > My data).
//
// The folder choice persists in `<app_data>/downloads-folder.json`
// (`{"path": "..."}`; no file = the default
// `<app_data>/youtube-downloads`). Changing it moves the existing
// download files to the new folder — only files in the download
// naming scheme (`<video-id>.video.mp4` and friends), never
// anything else the user keeps there — and grants the asset
// protocol read access to the new folder (direct children only,
// downloads are flat) so offline playback keeps working outside
// app-data. The static scope in tauri.conf.json only covers the
// default folder.
//
// "Cache" is the prepared-player cache (`<app_data>/ejs`, rebuilt
// on the next play) plus the in-memory stream cache here, and the
// renderer's page/disk caches on its side. Sign-in, settings,
// history and downloads are never touched by a cache clear.

const DOWNLOADS_FOLDER_FILE: &str = "downloads-folder.json";

fn downloads_folder_config(app_data: &Path) -> PathBuf {
    app_data.join(DOWNLOADS_FOLDER_FILE)
}

/// The saved custom downloads folder, if one was chosen.
fn load_saved_downloads_dir(app_data: &Path) -> Option<PathBuf> {
    let text = std::fs::read_to_string(downloads_folder_config(app_data)).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let path = value.get("path")?.as_str()?.trim();
    if path.is_empty() {
        return None;
    }
    let dir = PathBuf::from(path);
    dir.is_absolute().then_some(dir)
}

/// Persists the folder choice (`None` = back to the default).
fn save_downloads_dir(app_data: &Path, dir: Option<&Path>) -> Result<(), String> {
    let config = downloads_folder_config(app_data);
    match dir {
        Some(dir) => {
            std::fs::create_dir_all(app_data).map_err(|e| format!("app data folder: {e}"))?;
            let text = serde_json::json!({ "path": dir.to_string_lossy() }).to_string();
            // Write-then-rename, so a crash mid-write cannot leave a
            // half-written choice behind.
            let tmp = config.with_extension("json.tmp");
            std::fs::write(&tmp, text).map_err(|e| format!("save downloads folder: {e}"))?;
            std::fs::rename(&tmp, &config).map_err(|e| format!("save downloads folder: {e}"))
        }
        None => match std::fs::remove_file(&config) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("save downloads folder: {e}")),
        },
    }
}

/// Startup resolution: the saved folder when it is usable, else the
/// default — with the saved one reported as unavailable (kept on
/// disk for a later launch, e.g. when the drive is plugged back in).
fn resolve_downloads_dir(app_data: &Path, default_dir: &Path) -> (PathBuf, Option<PathBuf>) {
    match load_saved_downloads_dir(app_data) {
        Some(saved) if !same_path(&saved, default_dir) => {
            match validate_downloads_dir(&saved, app_data, &app_data.join("youtube")) {
                Ok(dir) => (dir, None),
                Err(_) => (default_dir.to_path_buf(), Some(saved)),
            }
        }
        _ => (default_dir.to_path_buf(), None),
    }
}

/// Path comparison for folder identity: trailing separators
/// ignored, case-insensitive on Windows.
fn same_path(a: &Path, b: &Path) -> bool {
    fn norm(p: &Path) -> String {
        let s = p.to_string_lossy().trim_end_matches(['/', '\\']).to_owned();
        if cfg!(windows) { s.to_lowercase() } else { s }
    }
    norm(a) == norm(b)
}

fn path_inside(child: &Path, parent: &Path) -> bool {
    let child = child.to_string_lossy().trim_end_matches(['/', '\\']).to_owned();
    let parent = parent.to_string_lossy().trim_end_matches(['/', '\\']).to_owned();
    let (child, parent) = if cfg!(windows) {
        (child.to_lowercase(), parent.to_lowercase())
    } else {
        (child, parent)
    };
    child.len() > parent.len()
        && child.starts_with(&parent)
        && matches!(child.as_bytes().get(parent.len()), Some(b'/') | Some(b'\\'))
}

/// Checks a candidate downloads folder and creates it: absolute,
/// not a drive root, not the app-data/session folders themselves,
/// and actually writable (probed, not assumed).
fn validate_downloads_dir(candidate: &Path, app_data: &Path, session_dir: &Path) -> Result<PathBuf, String> {
    if !candidate.is_absolute() {
        return Err("Choose an absolute folder path.".to_owned());
    }
    if candidate.parent().is_none() {
        return Err("Choose a folder, not a whole drive.".to_owned());
    }
    if same_path(candidate, app_data) || same_path(candidate, session_dir) || path_inside(candidate, session_dir) {
        return Err("That is the app's own data folder. Choose another folder for downloads.".to_owned());
    }
    // A parent of the app data (home folder and the like) would
    // grant the webview asset access to everything directly inside
    // it; downloads belong in a folder of their own.
    if path_inside(app_data, candidate) {
        return Err("Choose a folder of its own for downloads, not a parent of the app data.".to_owned());
    }
    std::fs::create_dir_all(candidate)
        .map_err(|e| format!("That folder cannot be used for downloads: {e}"))?;
    if !candidate.is_dir() {
        return Err("That is not a folder.".to_owned());
    }
    // Unique probe name with create_new: a fixed name would
    // overwrite (then delete) a user's own file of that name,
    // and two validations of one folder would race on it.
    let probe = candidate.join(format!(
        ".youtube-downloads-write-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    {
        use std::io::Write;
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&probe)
            .map_err(|e| format!("That folder is not writable: {e}"))?;
        file.write_all(b"ok")
            .map_err(|e| format!("That folder is not writable: {e}"))?;
    }
    let _ = std::fs::remove_file(&probe);
    Ok(candidate.to_path_buf())
}

/// One of this app's download files (`<video-id>.<suffix>`), as
/// written by `youtube_core::youtube::downloads`. The id-shaped
/// stem keeps a folder change from sweeping up unrelated files
/// that happen to share a suffix.
fn is_download_file(name: &str) -> bool {
    const SUFFIXES: [&str; 9] = [
        ".video.mp4", ".audio.m4a", ".audio.webm", ".thumb.jpg", ".video.part", ".audio.part",
        ".json", ".sub.vtt", ".sub.part",
    ];
    for suffix in SUFFIXES {
        if let Some(stem) = name.strip_suffix(suffix) {
            return (6..=32).contains(&stem.len())
                && stem.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        }
    }
    false
}

/// Moves the download files from one folder to another. Files that
/// already exist at the destination, or fail to move, stay where
/// they are and are counted as left behind — nothing is overwritten
/// or deleted. Returns (moved, left).
fn move_download_files(from: &Path, to: &Path) -> (u64, u64) {
    let (mut moved, mut left) = (0u64, 0u64);
    let Ok(entries) = std::fs::read_dir(from) else { return (0, 0) };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !is_download_file(&name) {
            continue;
        }
        let src = entry.path();
        if !src.is_file() {
            continue;
        }
        let dst = to.join(&name);
        if dst.exists() {
            left += 1;
            continue;
        }
        // Rename is instant on one volume; across volumes it fails
        // and the copy+remove fallback does the work.
        let done = std::fs::rename(&src, &dst).is_ok()
            || (std::fs::copy(&src, &dst).is_ok() && std::fs::remove_file(&src).is_ok());
        if done {
            moved += 1;
        } else {
            let _ = std::fs::remove_file(&dst);
            left += 1;
        }
    }
    (moved, left)
}

/// Total size of a directory tree. Symlinks are not followed, so a
/// linked folder cannot inflate (or loop) the count.
fn dir_size(path: &Path) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![path.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let Ok(meta) = entry.metadata() else { continue };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                stack.push(entry.path());
            } else {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

/// Bytes of download files in a folder (top level only — downloads
/// are flat, and a custom folder may hold other things).
fn downloads_bytes(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    entries
        .flatten()
        .filter(|e| is_download_file(&e.file_name().to_string_lossy()))
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .fold(0u64, u64::saturating_add)
}

/// The prepared-player cache directory (`Solver`'s home).
fn cache_dir(app_data: &Path) -> PathBuf {
    app_data.join("ejs")
}

/// The disk playback cache directory (media proxy span files).
fn media_cache_dir(app_data: &Path) -> PathBuf {
    app_data.join("media-cache")
}

/// Deletes the on-disk caches (prepared player + playback spans);
/// returns how many bytes they held. The solver and the media proxy
/// recreate their directories on next use.
fn clear_backend_cache(app_data: &Path) -> u64 {
    let mut freed = 0;
    for dir in [cache_dir(app_data), media_cache_dir(app_data)] {
        let bytes = dir_size(&dir);
        if dir.exists() {
            let _ = std::fs::remove_dir_all(&dir);
        }
        // Report what actually went: a locked file (solver mid-play,
        // a span being served) survives remove_dir_all, and claiming
        // its bytes as freed made Settings announce space that was
        // never reclaimed.
        freed += bytes.saturating_sub(dir_size(&dir));
    }
    freed
}

/// Lets the webview read download files from `dir` over the asset
/// protocol (offline playback). Direct children only: downloads
/// are flat files, subfolders stay private. Runtime grants are not
/// persisted, so this runs at startup and on every folder change.
pub fn grant_downloads_asset_scope(app: &AppHandle, dir: &Path) {
    let _ = std::fs::create_dir_all(dir);
    if let Err(e) = app.asset_protocol_scope().allow_directory(dir, false) {
        eprintln!("[youtube] downloads asset scope for {}: {e}", dir.display());
    }
}

fn data_dir_value(state: &YtState) -> serde_json::Value {
    let dir = state.downloads_dir();
    serde_json::json!({
        "sessionDir": state.session_dir.to_string_lossy(),
        "appDataDir": state.app_data_dir.to_string_lossy(),
        "downloadsDir": dir.to_string_lossy(),
        "defaultDownloadsDir": state.default_downloads_dir.to_string_lossy(),
        "isCustomDownloadsDir": !same_path(&dir, &state.default_downloads_dir),
        "unavailableDownloadsDir": state.unavailable_downloads_dir().as_ref().map(|p| p.to_string_lossy().into_owned()),
    })
}

/// The app's data directories for YouTube files (Settings screen).
#[tauri::command]
pub fn yt_data_dir(state: State<'_, YtState>) -> serde_json::Value {
    data_dir_value(&state)
}

/// Storage sizes for Settings > My data. `cacheBytes` is the
/// backend cache only; the renderer adds its local disk caches.
#[tauri::command]
pub async fn yt_storage_info(state: State<'_, YtState>) -> Result<serde_json::Value, String> {
    // Directory walks can be slow on a big downloads folder; keep
    // them off the async runtime's workers.
    let app_data = state.app_data_dir.clone();
    let dir = state.downloads_dir();
    let default_dir = state.default_downloads_dir.clone();
    let session_dir = state.session_dir.clone();
    let unavailable = state.unavailable_downloads_dir();
    tauri::async_runtime::spawn_blocking(move || {
        let count = youtube_core::youtube::downloads::list_downloads(&dir).len();
        serde_json::json!({
            "downloadsDir": dir.to_string_lossy(),
            "defaultDownloadsDir": default_dir.to_string_lossy(),
            "isCustomDownloadsDir": !same_path(&dir, &default_dir),
            "unavailableDownloadsDir": unavailable.as_ref().map(|p| p.to_string_lossy().into_owned()),
            "downloadsBytes": downloads_bytes(&dir),
            "downloadsCount": count,
            "cacheBytes": dir_size(&cache_dir(&app_data)) + dir_size(&media_cache_dir(&app_data)),
            "appDataDir": app_data.to_string_lossy(),
            "appDataBytes": dir_size(&app_data),
            "sessionDir": session_dir.to_string_lossy(),
        })
    })
    .await
    .map_err(|e| e.to_string())
}

/// Clears the backend cache: prepared-player files on disk and the
/// in-memory stream cache. Returns the bytes freed on disk. The
/// renderer clears its own page/disk caches alongside this.
#[tauri::command]
pub async fn yt_clear_cache(state: State<'_, YtState>) -> Result<serde_json::Value, String> {
    youtube_core::youtube::player::stream_cache().clear();
    // The prepared-player files are about to go; the solver must
    // not keep pointing at them from its in-memory slots.
    state.solver.forget_prepared();
    let app_data = state.app_data_dir.clone();
    let cleared = tauri::async_runtime::spawn_blocking(move || clear_backend_cache(&app_data))
        .await
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "clearedBytes": cleared }))
}

/// Applies a downloads-folder change: moves the download files,
/// persists the choice, grants asset access, swaps the live folder.
/// `target: None` resets to the default folder.
async fn apply_downloads_dir(
    app: &AppHandle,
    state: &YtState,
    target: Option<PathBuf>,
) -> Result<serde_json::Value, String> {
    // Claim the change under the same lock `yt_download_start`
    // checks, so no download can start into the old folder while
    // files move, and two changes cannot run at once.
    {
        let mut changing = state
            .downloads_folder_changing
            .lock()
            .map_err(|_| "downloads folder state unavailable".to_owned())?;
        if *changing {
            return Err("The downloads folder is already changing.".to_owned());
        }
        if state.download_running() {
            return Err("A download is running. Wait for it to finish, then change the folder.".to_owned());
        }
        *changing = true;
    }
    let result = apply_downloads_dir_inner(app, state, target).await;
    if let Ok(mut changing) = state.downloads_folder_changing.lock() {
        *changing = false;
    }
    result
}

async fn apply_downloads_dir_inner(
    app: &AppHandle,
    state: &YtState,
    target: Option<PathBuf>,
) -> Result<serde_json::Value, String> {
    let current = state.downloads_dir();
    let next = match &target {
        Some(dir) => validate_downloads_dir(dir, &state.app_data_dir, &state.session_dir)?,
        None => {
            std::fs::create_dir_all(&state.default_downloads_dir)
                .map_err(|e| format!("downloads folder: {e}"))?;
            state.default_downloads_dir.clone()
        }
    };
    if same_path(&next, &current) {
        let mut value = data_dir_value(state);
        value["changed"] = serde_json::json!(false);
        value["movedFiles"] = serde_json::json!(0);
        value["leftFiles"] = serde_json::json!(0);
        return Ok(value);
    }
    // Moving can copy gigabytes across drives; off the async workers.
    let (from, to) = (current.clone(), next.clone());
    let (moved, left) = tauri::async_runtime::spawn_blocking(move || move_download_files(&from, &to))
        .await
        .map_err(|e| format!("moving downloads: {e}"))?;
    if let Err(e) = save_downloads_dir(
        &state.app_data_dir,
        if same_path(&next, &state.default_downloads_dir) { None } else { Some(next.as_path()) },
    ) {
        // The choice could not be persisted: put the files back so
        // the folder the app still points at keeps its downloads.
        let (back_from, back_to) = (next.clone(), current.clone());
        let _ = tauri::async_runtime::spawn_blocking(move || {
            move_download_files(&back_from, &back_to)
        })
        .await;
        return Err(e);
    }
    if let Ok(mut g) = state.downloads_dir_current.lock() {
        *g = next.clone();
    }
    // A folder that works now supersedes any unavailable choice
    // from startup; Settings must not keep warning about it.
    if let Ok(mut g) = state.unavailable_downloads_dir.lock() {
        *g = None;
    }
    grant_downloads_asset_scope(app, &next);
    let mut value = data_dir_value(state);
    value["changed"] = serde_json::json!(true);
    value["movedFiles"] = serde_json::json!(moved);
    value["leftFiles"] = serde_json::json!(left);
    Ok(value)
}

/// Feature 5: pick a new downloads folder with the native dialog
/// (Rust side, so the renderer needs no dialog permission), move
/// the downloads there and persist the choice. Cancelling the
/// dialog returns `changed: false` with the current folder.
#[tauri::command]
pub async fn yt_downloads_folder_change(
    app: AppHandle,
    state: State<'_, YtState>,
) -> Result<serde_json::Value, String> {
    if state.download_running() {
        return Err("A download is running. Wait for it to finish, then change the folder.".to_owned());
    }
    // Mobile: no native folder picker here — downloads stay in the app folder.
    #[cfg(mobile)]
    {
        let _ = (&app, &state);
        return Err("Changing the downloads folder is not available on this platform".to_owned());
    }
    #[cfg(desktop)]
    {
        let current = state.downloads_dir();
        let mut builder = app.dialog().file().set_title("Choose the downloads folder");
        if current.is_dir() {
            builder = builder.set_directory(&current);
        }
        let Some(picked) = builder.blocking_pick_folder() else {
            let mut value = data_dir_value(&state);
            value["changed"] = serde_json::json!(false);
            value["cancelled"] = serde_json::json!(true);
            return Ok(value);
        };
        let dir = picked
            .into_path()
            .map_err(|_| "That folder cannot be used for downloads.".to_owned())?;
        apply_downloads_dir(&app, &state, Some(dir)).await
    }
}

/// Back to the default downloads folder, moving the files back.
#[tauri::command]
pub async fn yt_downloads_folder_reset(
    app: AppHandle,
    state: State<'_, YtState>,
) -> Result<serde_json::Value, String> {
    apply_downloads_dir(&app, &state, None).await
}

/// Runs the `--yt-login` child mode when the binary was started for sign-in.
/// Returns true when it was (the caller then exits).
#[cfg(desktop)]
pub fn maybe_run_login_child() -> bool {
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() == Some(LOGIN_FLAG) {
        let profile = args.next().map(PathBuf::from).unwrap_or_else(|| std::env::temp_dir().join("yt-login-profile"));
        youtube_core::youtube::login::child_main(profile);
        true
    } else {
        false
    }
}

/// Mobile: there is no `--yt-login` child process; sign-in uses the
/// platform WebView cookie handover (`yt_login_cookie`).
#[cfg(mobile)]
pub fn maybe_run_login_child() -> bool {
    false
}

#[cfg(test)]
mod storage_tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "yt-storage-test-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn folder_choice_persists_and_resolves() {
        let app_data = temp_dir("persist-app");
        let custom = temp_dir("persist-custom");
        let default = app_data.join("youtube-downloads");
        // No choice saved: default.
        let (dir, unavailable) = resolve_downloads_dir(&app_data, &default);
        assert_eq!(dir, default);
        assert!(unavailable.is_none());
        // Saved choice resolves on the next launch.
        save_downloads_dir(&app_data, Some(&custom)).unwrap();
        assert_eq!(load_saved_downloads_dir(&app_data).as_deref(), Some(custom.as_path()));
        let (dir, unavailable) = resolve_downloads_dir(&app_data, &default);
        assert_eq!(dir, custom);
        assert!(unavailable.is_none());
        // Reset removes the choice.
        save_downloads_dir(&app_data, None).unwrap();
        assert!(load_saved_downloads_dir(&app_data).is_none());
        let _ = std::fs::remove_dir_all(&app_data);
        let _ = std::fs::remove_dir_all(&custom);
    }

    #[test]
    fn unavailable_saved_folder_falls_back_but_is_kept() {
        let app_data = temp_dir("unavail-app");
        let default = app_data.join("youtube-downloads");
        // A saved folder inside the session dir is rejected by
        // validation, standing in for an unplugged drive.
        let bad = app_data.join("youtube").join("downloads");
        save_downloads_dir(&app_data, Some(&bad)).unwrap();
        let (dir, unavailable) = resolve_downloads_dir(&app_data, &default);
        assert_eq!(dir, default);
        assert_eq!(unavailable.as_deref(), Some(bad.as_path()));
        // The choice stays on disk for a later launch.
        assert_eq!(load_saved_downloads_dir(&app_data).as_deref(), Some(bad.as_path()));
        let _ = std::fs::remove_dir_all(&app_data);
    }

    #[test]
    fn move_only_download_files_and_never_overwrite() {
        let from = temp_dir("move-from");
        let to = temp_dir("move-to");
        std::fs::write(from.join("dQw4w9WgXcQ.video.mp4"), b"video-bytes").unwrap();
        std::fs::write(from.join("dQw4w9WgXcQ.audio.m4a"), b"audio").unwrap();
        std::fs::write(from.join("dQw4w9WgXcQ.json"), b"{}").unwrap();
        std::fs::write(from.join("holiday.mp4"), b"mine").unwrap();
        std::fs::write(from.join("notes.json"), b"mine too").unwrap();
        // A same-named file already at the destination stays put.
        std::fs::write(to.join("dQw4w9WgXcQ.audio.m4a"), b"existing").unwrap();
        let (moved, left) = move_download_files(&from, &to);
        assert_eq!((moved, left), (2, 1));
        assert_eq!(std::fs::read(to.join("dQw4w9WgXcQ.video.mp4")).unwrap(), b"video-bytes");
        assert_eq!(std::fs::read(to.join("dQw4w9WgXcQ.audio.m4a")).unwrap(), b"existing");
        assert!(from.join("dQw4w9WgXcQ.audio.m4a").exists());
        assert!(from.join("holiday.mp4").exists());
        assert!(from.join("notes.json").exists());
        assert_eq!(downloads_bytes(&to), 11 + 8 + 2);
        let _ = std::fs::remove_dir_all(&from);
        let _ = std::fs::remove_dir_all(&to);
    }

    #[test]
    fn dir_size_and_cache_clear_numbers() {
        let app_data = temp_dir("cache-app");
        let ejs = cache_dir(&app_data).join("v1");
        std::fs::create_dir_all(&ejs).unwrap();
        std::fs::write(ejs.join("player.js"), vec![0u8; 1000]).unwrap();
        std::fs::write(cache_dir(&app_data).join("player.qbc"), vec![0u8; 234]).unwrap();
        let span = media_cache_dir(&app_data).join("abc123");
        std::fs::create_dir_all(&span).unwrap();
        std::fs::write(span.join("0-99.bin"), vec![0u8; 100]).unwrap();
        std::fs::write(app_data.join("keep.txt"), b"keep").unwrap();
        assert_eq!(dir_size(&cache_dir(&app_data)), 1234);
        assert_eq!(clear_backend_cache(&app_data), 1334);
        assert!(!cache_dir(&app_data).exists());
        assert!(!media_cache_dir(&app_data).exists());
        assert_eq!(dir_size(&cache_dir(&app_data)), 0);
        assert_eq!(clear_backend_cache(&app_data), 0);
        assert!(app_data.join("keep.txt").exists());
        let _ = std::fs::remove_dir_all(&app_data);
    }

    #[test]
    fn validate_rejects_root_app_data_and_session() {
        let app_data = temp_dir("validate-app");
        let session = app_data.join("youtube");
        assert!(validate_downloads_dir(Path::new("/"), &app_data, &session).is_err());
        assert!(validate_downloads_dir(&app_data, &app_data, &session).is_err());
        assert!(validate_downloads_dir(&session.join("x"), &app_data, &session).is_err());
        assert!(validate_downloads_dir(Path::new("relative/path"), &app_data, &session).is_err());
        let parent = app_data.parent().unwrap().to_path_buf();
        assert!(validate_downloads_dir(&parent, &app_data, &session).is_err());
        let good = app_data.join("elsewhere");
        assert_eq!(validate_downloads_dir(&good, &app_data, &session).unwrap(), good);
        assert!(good.is_dir());
        let _ = std::fs::remove_dir_all(&app_data);
    }
}
