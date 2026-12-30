//! "Sign in with Google": a WebView2 window (on Windows) that opens Google's
//! normal sign-in page, waits until the flow lands on youtube.com with a
//! `SAPISID` cookie, and reports the cookie header for [`crate::youtube::session::Session`].
//!
//! Ported from `ytm-rs/src/login.rs` (and the Windows browser-args helper from
//! `ytm-rs/src/proxy.rs`). The window runs in a child process of the app
//! (`<exe> --yt-login <profile_dir>`), because tao and winit crash when both pump
//! windows in one process, and so the webview's memory returns to the OS once
//! sign-in ends.
//!
//! The child prints one line on stdout: `cookie <cookies>` | `cancelled` |
//! `failed <reason>`.

use std::path::PathBuf;
use std::time::Duration;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tao::event::{Event, WindowEvent};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tao::event_loop::{ControlFlow, EventLoopBuilder};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tao::platform::run_return::EventLoopExtRunReturn;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tao::window::WindowBuilder;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use wry::{PageLoadEvent, WebContext, WebViewBuilder};

/// Command-line flag that makes the binary run only the sign-in window.
pub const FLAG: &str = "--yt-login";

/// The Google sign-in page for YouTube.
pub const START_URL: &str = "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F";

/// Where the sign-in flow lands once done.
pub const HOME_URL: &str = "https://www.youtube.com/";

/// The cookie that only a signed-in session has.
pub const SESSION_COOKIE: &str = "SAPISID";

/// Chrome on Windows user agent for the sign-in window.
pub const LOGIN_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

/// How the sign-in window ended.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// The `Cookie` header value for youtube.com.
    Cookie(String),
    Cancelled,
    Failed(String),
}

impl Outcome {
    /// The single stdout line the child process reports.
    pub fn line(&self) -> String {
        match self {
            Outcome::Cookie(c) => format!("cookie {c}"),
            Outcome::Cancelled => "cancelled".to_owned(),
            Outcome::Failed(e) => format!("failed {e}"),
        }
    }

    /// Parses the child process's stdout.
    pub fn from_output(stdout: &str) -> Outcome {
        let line = stdout.lines().last().unwrap_or_default();
        if let Some(c) = line.strip_prefix("cookie ") {
            Outcome::Cookie(c.to_owned())
        } else if let Some(e) = line.strip_prefix("failed ") {
            Outcome::Failed(e.to_owned())
        } else if line == "cancelled" {
            Outcome::Cancelled
        } else {
            Outcome::Failed("sign-in window exited unexpectedly".to_owned())
        }
    }
}

/// Entry point of the `--yt-login` child process: runs the window and prints
/// its one-line outcome.
pub fn child_main(profile_dir: PathBuf) {
    let outcome = match run(profile_dir) {
        Ok(o) => o,
        Err(e) => Outcome::Failed(format!("{e:#}")),
    };
    println!("{}", outcome.line());
}

/// Whether a `Cookie` header value carries a non-empty `SAPISID` cookie.
pub fn has_sapisid(header: &str) -> bool {
    header.split(';').any(|kv| {
        let kv = kv.trim();
        kv.strip_prefix(&format!("{SESSION_COOKIE}=")).is_some_and(|v| !v.is_empty())
    })
}

/// The cookies the browser would send to `url`, as one `Cookie` header value.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn cookie_header(webview: &wry::WebView, url: &str) -> wry::Result<String> {
    let cookies = webview.cookies_for_url(url)?;
    Ok(cookies.iter().map(|c| format!("{}={}", c.name(), c.value())).collect::<Vec<_>>().join("; "))
}

/// The webview builder with the browser arguments the sign-in needs: on
/// Windows, those turn off Google's device-bound sessions, which would bind the
/// sign-in to a key only that webview holds, so the copied cookies stop working
/// after some hours (ytm-rs `proxy::webview`).
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn webview_builder(b: WebViewBuilder<'_>) -> WebViewBuilder<'_> {
    #[cfg(windows)]
    {
        use wry::WebViewBuilderExtWindows;
        // wry's own defaults, which these arguments replace.
        const DEFAULT: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";
        let features = format!("{DEFAULT},DeviceBoundSessions,EnableBoundSessionCredentials");
        b.with_additional_browser_args(features)
    }
    #[cfg(not(windows))]
    {
        b
    }
}

/// Deletes the webview profile folder so the next sign-in starts fresh. The
/// browser processes can hold its files for a moment after the window closes,
/// so it retries for a few seconds; blocks meanwhile.
pub fn forget_profile(profile_dir: &std::path::Path) {
    for tries in 1..=10 {
        match std::fs::remove_dir_all(profile_dir) {
            Ok(()) => return,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
            Err(e) if tries == 10 => log::warn!("couldn't delete the sign-in profile {}: {e}", profile_dir.display()),
            Err(_) => std::thread::sleep(Duration::from_millis(500)),
        }
    }
}

/// Opens the sign-in window and blocks until the flow finishes, is cancelled
/// (window closed), or fails.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn run(profile_dir: PathBuf) -> anyhow::Result<Outcome> {
    let mut event_loop = EventLoopBuilder::<()>::with_user_event().build();
    let window = WindowBuilder::new().with_title("Sign in with Google").with_inner_size(tao::dpi::LogicalSize::new(480.0, 720.0)).build(&event_loop)?;

    let proxy = event_loop.create_proxy();
    let mut context = WebContext::new(Some(profile_dir));
    let builder = WebViewBuilder::new_with_web_context(&mut context)
        .with_user_agent(LOGIN_UA)
        .with_url(START_URL)
        .with_on_page_load_handler(move |ev, url| {
            if matches!(ev, PageLoadEvent::Finished) && url.starts_with(HOME_URL) {
                let _ = proxy.send_event(());
            }
        });
    let webview = webview_builder(builder).build(&window)?;

    let mut outcome = Outcome::Cancelled;
    event_loop.run_return(|event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(()) => match cookie_header(&webview, HOME_URL) {
                Ok(header) => {
                    // Landing on youtube.com while signed out also fires; only a
                    // signed-in session has the SAPISID cookie.
                    if has_sapisid(&header) {
                        outcome = Outcome::Cookie(header);
                        *flow = ControlFlow::Exit;
                    }
                }
                Err(e) => {
                    outcome = Outcome::Failed(format!("could not read cookies: {e}"));
                    *flow = ControlFlow::Exit;
                }
            },
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => *flow = ControlFlow::Exit,
            _ => {}
        }
    });
    drop(webview);
    Ok(outcome)
}

/// Android/iOS: there is no tao/wry sign-in child window on mobile, and
/// Google blocks sign-in inside an embedded WebView, so the APK uses the
/// device-code flow above instead; this entry point is unused there.
#[cfg(any(target_os = "android", target_os = "ios"))]
pub fn run(_profile_dir: PathBuf) -> anyhow::Result<Outcome> {
    Ok(Outcome::Failed("Google sign-in is not available on this platform yet".to_owned()))
}

/// Maximum time the parent waits for the child process's stdout line.
pub const CHILD_TIMEOUT: Duration = Duration::from_secs(600);

/// Android sign-in: Google refuses its sign-in page inside an embedded
/// Android WebView ("Couldn't sign you in / This browser or app may not
/// be secure"), and a system browser/Custom Tab cannot hand its cookies
/// back to the app. So the APK signs in the way a TV does: the app shows
/// a short code, the user approves it on Google's own page in the system
/// browser (youtube.com/activate), and the app polls for OAuth tokens.
/// Personalized InnerTube calls then carry `Authorization: Bearer ...`
/// as the TV client (see `innertube::call`).
///
/// The client id/secret are the public YouTube TV client credentials
/// (the same pair SmartTube and YouTube.js ship); they identify the TV
/// app, not a user, and are not a secret in any meaningful sense.
pub const TV_CLIENT_ID: &str = "861556708454-d6dlm3lh05idd8npek18k6be8ba3oc68.apps.googleusercontent.com";
pub const TV_CLIENT_SECRET: &str = "SboVhoG9s0rNafixCSGGKXAT";
const TV_SCOPE: &str = "http://gdata.youtube.com https://www.googleapis.com/auth/youtube-paid-content";
const DEVICE_CODE_URL: &str = "https://oauth2.googleapis.com/device/code";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";

/// A pending device-code sign-in. `device_code` stays in the app;
/// `user_code` is what the user types on Google's page.
#[derive(Debug, Clone)]
pub struct DeviceCode {
    pub device_code: String,
    pub user_code: String,
    pub verification_url: String,
    pub interval_secs: u64,
    pub expires_in_secs: u64,
}

/// Tokens from a finished device-code sign-in.
#[derive(Debug, Clone)]
pub struct OAuthTokens {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_in_secs: u64,
}

fn parse_device_code(v: &serde_json::Value) -> Result<DeviceCode, String> {
    let get = |k: &str| v.get(k).and_then(|x| x.as_str()).map(str::to_owned);
    Ok(DeviceCode {
        device_code: get("device_code").ok_or("Google did not return a device code")?,
        user_code: get("user_code").ok_or("Google did not return a sign-in code")?,
        verification_url: get("verification_url").unwrap_or_else(|| "https://www.youtube.com/activate".to_owned()),
        interval_secs: v.get("interval").and_then(|x| x.as_u64()).unwrap_or(5).max(1),
        expires_in_secs: v.get("expires_in").and_then(|x| x.as_u64()).unwrap_or(1800),
    })
}

/// One token poll: `Ok(None)` while the user has not approved yet.
fn parse_token_poll(v: &serde_json::Value) -> Result<Option<OAuthTokens>, String> {
    if let Some(err) = v.get("error").and_then(|x| x.as_str()) {
        return match err {
            "authorization_pending" | "slow_down" => Ok(None),
            "access_denied" => Err("sign-in was denied on Google's page".to_owned()),
            "expired_token" => Err("the sign-in code expired; try again".to_owned()),
            other => Err(format!("Google sign-in failed ({other})")),
        };
    }
    let access = v.get("access_token").and_then(|x| x.as_str()).ok_or("Google did not return an access token")?;
    let refresh = v.get("refresh_token").and_then(|x| x.as_str()).ok_or("Google did not return a refresh token")?;
    Ok(Some(OAuthTokens {
        access_token: access.to_owned(),
        refresh_token: refresh.to_owned(),
        expires_in_secs: v.get("expires_in").and_then(|x| x.as_u64()).unwrap_or(3600),
    }))
}

async fn post_form(http: &reqwest::Client, url: &str, form: &[(&str, &str)]) -> Result<serde_json::Value, String> {
    // One retry on a transport failure: phone networks drop the
    // first connection often enough that a single attempt read as
    // an instant "Sign-in failed" (beta.2 phone test). The error
    // keeps Google's status/description so the sheet can show the
    // real reason instead of a bare failure toast.
    let mut last_err = String::new();
    for attempt in 0..2 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(800)).await;
        }
        let resp = match http.post(url).form(form).send().await {
            Ok(r) => r,
            Err(e) => { last_err = e.without_url().to_string(); continue; }
        };
        let status = resp.status();
        let text = match resp.text().await {
            Ok(t) => t,
            Err(e) => { last_err = e.without_url().to_string(); continue; }
        };
        let v: serde_json::Value = serde_json::from_str(&text)
            .map_err(|_| format!("Google returned an unreadable sign-in answer (HTTP {})", status.as_u16()))?;
        if !status.is_success() && v.get("error").is_none() {
            return Err(format!("Google sign-in request failed (HTTP {})", status.as_u16()));
        }
        return Ok(v);
    }
    Err(format!("could not reach Google sign-in: {last_err}"))
}

/// Start a device-code sign-in: ask Google for the code to show.
pub async fn request_device_code(http: &reqwest::Client) -> Result<DeviceCode, String> {
    let v = post_form(http, DEVICE_CODE_URL, &[("client_id", TV_CLIENT_ID), ("scope", TV_SCOPE)]).await?;
    if let Some(err) = v.get("error").and_then(|x| x.as_str()) {
        let desc = v.get("error_description").and_then(|x| x.as_str()).unwrap_or("");
        return Err(if desc.is_empty() {
            format!("could not start Google sign-in ({err})")
        } else {
            format!("could not start Google sign-in ({err}: {desc})")
        });
    }
    parse_device_code(&v)
}

/// Poll once for the tokens of a pending device-code sign-in.
pub async fn poll_device_token(http: &reqwest::Client, device_code: &str) -> Result<Option<OAuthTokens>, String> {
    let v = post_form(
        http,
        TOKEN_URL,
        &[
            ("client_id", TV_CLIENT_ID),
            ("client_secret", TV_CLIENT_SECRET),
            ("device_code", device_code),
            ("grant_type", "http://oauth.net/grant_type/device/1.0"),
        ],
    )
    .await?;
    parse_token_poll(&v)
}

/// Mint a fresh access token from a stored refresh token.
pub async fn refresh_access_token(http: &reqwest::Client, refresh_token: &str) -> Result<(String, u64), String> {
    let v = post_form(
        http,
        TOKEN_URL,
        &[
            ("client_id", TV_CLIENT_ID),
            ("client_secret", TV_CLIENT_SECRET),
            ("refresh_token", refresh_token),
            ("grant_type", "refresh_token"),
        ],
    )
    .await?;
    if let Some(err) = v.get("error").and_then(|x| x.as_str()) {
        return Err(format!("Google refused the stored sign-in ({err}); sign in again"));
    }
    let access = v.get("access_token").and_then(|x| x.as_str()).ok_or("Google did not return an access token")?;
    Ok((access.to_owned(), v.get("expires_in").and_then(|x| x.as_u64()).unwrap_or(3600)))
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outcome_line_round_trip() {
        assert_eq!(Outcome::Cookie("SID=a; SAPISID=k".into()).line(), "cookie SID=a; SAPISID=k");
        assert_eq!(Outcome::from_output("cookie SID=a; SAPISID=k\n"), Outcome::Cookie("SID=a; SAPISID=k".into()));
        assert_eq!(Outcome::Cancelled.line(), "cancelled");
        assert_eq!(Outcome::from_output("cancelled"), Outcome::Cancelled);
        assert_eq!(Outcome::from_output("failed boom"), Outcome::Failed("boom".into()));
        assert!(matches!(Outcome::from_output(""), Outcome::Failed(_)));
    }

    #[test]
    fn start_and_home_urls_are_youtube_google() {
        assert!(START_URL.starts_with("https://accounts.google.com/ServiceLogin?service=youtube"));
        assert!(HOME_URL.starts_with("https://www.youtube.com/"));
        assert_eq!(SESSION_COOKIE, "SAPISID");
    }

    #[test]
    fn device_code_and_token_poll_parse() {
        let dc = parse_device_code(&serde_json::json!({
            "device_code": "d", "user_code": "ABC-DEF-GHI",
            "verification_url": "https://www.google.com/device",
            "interval": 5, "expires_in": 1800
        })).unwrap();
        assert_eq!(dc.user_code, "ABC-DEF-GHI");
        assert_eq!(dc.interval_secs, 5);
        assert!(parse_token_poll(&serde_json::json!({"error": "authorization_pending"})).unwrap().is_none());
        assert!(parse_token_poll(&serde_json::json!({"error": "access_denied"})).is_err());
        let t = parse_token_poll(&serde_json::json!({
            "access_token": "a", "refresh_token": "r", "expires_in": 3599
        })).unwrap().unwrap();
        assert_eq!((t.access_token.as_str(), t.refresh_token.as_str()), ("a", "r"));
    }

    #[test]
    fn signed_in_check_requires_non_empty_sapisid() {
        assert!(has_sapisid("SID=a; SAPISID=k"));
        assert!(!has_sapisid("SID=a; SAPISID="));
        assert!(!has_sapisid("SID=a"));
        assert!(has_sapisid("SAPISID=k; __Secure-1PSIDTS=x"));
    }
}
