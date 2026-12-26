//! Offline downloads: save the watched video's H.264 file and AAC audio file
//! as a pair (`{id}.video.mp4` + `{id}.audio.m4a`) inside the downloads
//! folder, with metadata in `{id}.json`, so the offline player can play them
//! synchronized exactly like the online player. HLS-only streams aren't
//! downloadable (no muxer here).
//!
//! AniFam port (its HLS grabber pauses between segments, queues at most
//! two grabs FIFO, retries segments with backoff, reports a smoothed
//! speed, and parks failed/paused/interrupted downloads on disk for a
//! resume that never refetches saved work). A YouTube download is one
//! file pair instead of segments, so the same shape rides on HTTP
//! `Range`: transfers write `{id}.video.part` / `{id}.audio.part`, pause
//! and failure keep the partials, and a resume re-resolves fresh stream
//! URLs (the old ones expire) and continues each file from its saved
//! byte offset. A server that ignores `Range` (200 instead of 206)
//! restarts that one file from zero rather than corrupting it.
//!
//! The metadata file is written at start and on every state change, so
//! the Downloads page can list paused / failed / interrupted downloads
//! after a restart and offer Resume / Retry / Cancel for them.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;

use crate::youtube::error::YtError;
use crate::youtube::models::{DownloadItem, StreamChoice};

/// Download control states (one atomic per in-flight download).
pub const DL_RUN: u8 = 0;
pub const DL_PAUSE: u8 = 1;
pub const DL_CANCEL: u8 = 2;

/// At most this many downloads transfer at once (AniFam's gate); the
/// rest wait FIFO and report `queued`.
pub const MAX_CONCURRENT_DOWNLOADS: usize = 2;

/// Transient-failure attempts per file before the download parks in
/// the error state with its partials kept (AniFam retries segments
/// the same way). Expired-URL 403/410 does not retry: the resume
/// re-resolves a fresh URL instead.
const MAX_ATTEMPTS: u32 = 3;
const RETRY_BACKOFF_MS: [u64; 2] = [500, 1500];

/// The metadata saved beside the downloaded files. Fields past
/// `downloaded_at` are the AniFam-port state; `#[serde(default)]`
/// keeps pre-upgrade `{id}.json` files readable.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DownloadMeta {
    pub id: String,
    pub title: String,
    pub channel: String,
    pub duration_secs: u64,
    pub audio: bool,
    pub thumbnail_url: String,
    pub downloaded_at: u64,
    /// Height cap the user picked (resume re-resolves at the same cap).
    #[serde(default)]
    pub quality: u32,
    /// `downloading` / `queued` / `paused` / `error` / `complete`.
    /// A persisted `downloading`/`queued` seen at list time means the
    /// app stopped mid-download: listed as `interrupted`.
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub error: String,
    #[serde(default)]
    pub total_bytes: u64,
    #[serde(default)]
    pub done_bytes: u64,
    #[serde(default)]
    pub audio_only: bool,
    /// Chosen subtitle track (single track; file is `{id}.sub.vtt`).
    #[serde(default)]
    pub subtitle_lang: String,
    #[serde(default)]
    pub subtitle_name: String,
    /// True when the user explicitly chose "no subtitles", so a
    /// resume does not silently add the default track. Empty
    /// `subtitle_lang` without this means "default track".
    #[serde(default)]
    pub subtitle_none: bool,
}

/// One subtitle track to save beside the media. The URL is transient
/// (signed, expires) and is never persisted.
#[derive(Clone, Debug, Default)]
pub struct SubtitleChoice {
    pub url: String,
    pub language_code: String,
    pub name: String,
}

/// Options for one download run.
#[derive(Clone, Debug, Default)]
pub struct DownloadOptions {
    pub audio_only: bool,
    pub subtitle: Option<SubtitleChoice>,
    /// True when continuing an incomplete download of the same
    /// quality/mode: a finished file is then kept instead of
    /// refetched. A fresh re-download overwrites through `.part`.
    pub resume: bool,
}

/// One progress report: bytes, smoothed speed, state.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub video_id: String,
    pub done: u64,
    pub total: u64,
    pub speed_bps: u64,
    /// `downloading` / `queued` / `paused`.
    pub state: String,
    /// 1-based place in line while queued, else 0.
    pub queue_pos: u64,
}

/// One row of the Downloads page: complete and incomplete alike.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadListItem {
    pub id: String,
    pub title: String,
    pub channel: String,
    pub path: String,
    pub audio_path: Option<String>,
    pub thumbnail_path: Option<String>,
    pub subtitle_path: Option<String>,
    pub subtitle_lang: String,
    pub subtitle_name: String,
    pub duration_secs: u64,
    pub bytes: u64,
    pub total_bytes: u64,
    pub complete: bool,
    /// `complete` / `paused` / `error` / `interrupted`.
    pub state: String,
    pub error: String,
    pub quality: u32,
    pub audio_only: bool,
    pub downloaded_at: u64,
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn meta_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.json"))
}

/// Reads the persisted metadata for one download, if present.
pub fn load_meta(dir: &Path, id: &str) -> Option<DownloadMeta> {
    let bytes = std::fs::read(meta_path(dir, id)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Writes metadata atomically (tmp + rename).
pub fn write_meta(dir: &Path, meta: &DownloadMeta) {
    let _ = std::fs::create_dir_all(dir);
    if let Ok(bytes) = serde_json::to_vec(meta) {
        let tmp = dir.join(format!("{}.json.tmp", meta.id));
        if std::fs::write(&tmp, bytes).is_ok() {
            let _ = std::fs::rename(&tmp, meta_path(dir, &meta.id));
        }
    }
}

/// What to download from a stream choice: `(file url, optional audio url)`.
pub fn download_targets(stream: &StreamChoice) -> Result<(String, Option<String>), YtError> {
    match stream.kind.as_str() {
        "dash_pair" => {
            if stream.url.is_empty() {
                return Err(YtError::NoPlayableFormat("video url is empty".into()));
            }
            Ok((stream.url.clone(), stream.audio_url.clone()))
        }
        "progressive" => {
            if stream.url.is_empty() {
                return Err(YtError::NoPlayableFormat("video url is empty".into()));
            }
            Ok((stream.url.clone(), None))
        }
        "hls" => Err(YtError::NoPlayableFormat("HLS not downloadable".into())),
        other => Err(YtError::NoPlayableFormat(format!("unknown stream kind: {other}"))),
    }
}

/// The audio-only target: the pair's audio file.
pub fn audio_only_target(stream: &StreamChoice) -> Result<String, YtError> {
    match stream.kind.as_str() {
        "dash_pair" => stream
            .audio_url
            .clone()
            .filter(|u| !u.is_empty())
            .ok_or_else(|| YtError::NoPlayableFormat("no audio file for this video".into())),
        _ => Err(YtError::NoPlayableFormat("audio-only needs a separate audio stream".into())),
    }
}

enum Control {
    Flag(Arc<AtomicBool>),
    Atomic(Arc<AtomicU8>),
}

impl Control {
    fn state(&self) -> u8 {
        match self {
            Control::Flag(f) => {
                if f.load(Ordering::Relaxed) { DL_CANCEL } else { DL_RUN }
            }
            Control::Atomic(a) => a.load(Ordering::Relaxed),
        }
    }
}

fn control_error(state: u8) -> YtError {
    if state == DL_PAUSE {
        YtError::Other("download paused".into())
    } else {
        YtError::Other("download cancelled".into())
    }
}

/// True when `e` is the pause sentinel (partials kept, resumable).
pub fn is_pause_error(e: &YtError) -> bool {
    matches!(e, YtError::Other(m) if m == "download paused")
}

/// True when `e` is the cancel sentinel (partials removed).
pub fn is_cancel_error(e: &YtError) -> bool {
    matches!(e, YtError::Other(m) if m == "download cancelled")
}

/// Sleep in short slices so pause/cancel land during retry backoff.
async fn sleep_controlled(ms: u64, control: &Control) -> Result<(), YtError> {
    let mut left = ms;
    while left > 0 {
        let step = left.min(100);
        tokio::time::sleep(Duration::from_millis(step)).await;
        left -= step;
        let s = control.state();
        if s != DL_RUN {
            return Err(control_error(s));
        }
    }
    Ok(())
}

/// Parses `Content-Range: bytes <start>-<end>/<total>` (total may be `*`).
fn parse_content_range(value: &str) -> Option<(u64, Option<u64>)> {
    let rest = value.trim().strip_prefix("bytes ")?.trim();
    let (range, total) = rest.split_once('/')?;
    let start: u64 = range.split('-').next()?.trim().parse().ok()?;
    let total = total.trim().parse::<u64>().ok();
    Some((start, total))
}

/// Parses the total out of a 416 `Content-Range: bytes */<total>`.
fn parse_unsatisfiable_total(value: &str) -> Option<u64> {
    value.trim().strip_prefix("bytes */")?.trim().parse().ok()
}

/// Downloads `url` into `path`, resuming a saved `.part` with `Range`
/// when one exists. Reports `(done, total, speed_bps)` for this file.
/// Pause keeps the partial; cancel deletes it; transient failures
/// retry with backoff, resuming each time; a server that ignores
/// `Range` restarts the file cleanly.
async fn download_file(
    http: &reqwest::Client,
    url: &str,
    path: &Path,
    control: &Control,
    progress: &(impl Fn(u64, u64, u64) + Send + Sync),
) -> Result<u64, YtError> {
    if let Some(dir) = path.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(|e| YtError::Other(e.to_string()))?;
    }
    let tmp = path.with_extension("part");
    let mut attempt = 0u32;
    loop {
        attempt += 1;
        match download_file_once(http, url, path, &tmp, control, progress).await {
            Ok(n) => return Ok(n),
            Err(e) => {
                if is_pause_error(&e) || is_cancel_error(&e) {
                    if is_cancel_error(&e) {
                        let _ = tokio::fs::remove_file(&tmp).await;
                    }
                    return Err(e);
                }
                let retryable = matches!(e, YtError::Network(_))
                    || matches!(e, YtError::Http(s, _) if s == 408 || s == 429 || s >= 500);
                if !retryable || attempt >= MAX_ATTEMPTS {
                    return Err(e);
                }
                sleep_controlled(RETRY_BACKOFF_MS[(attempt - 1) as usize], control).await?;
            }
        }
    }
}

async fn download_file_once(
    http: &reqwest::Client,
    url: &str,
    path: &Path,
    tmp: &Path,
    control: &Control,
    progress: &(impl Fn(u64, u64, u64) + Send + Sync),
) -> Result<u64, YtError> {
    let s = control.state();
    if s != DL_RUN {
        return Err(control_error(s));
    }
    let offset = tokio::fs::metadata(tmp).await.map(|m| m.len()).unwrap_or(0);
    let mut req = http
        .get(url)
        .header("User-Agent", crate::youtube::clients::VISIONOS_UA)
        .header("Referer", "https://www.youtube.com/")
        .header("Origin", "https://www.youtube.com");
    if offset > 0 {
        req = req.header("Range", format!("bytes={offset}-"));
    }
    let resp = req.send().await.map_err(|e| YtError::Network(e.without_url().to_string()))?;
    let status = resp.status().as_u16();
    if status == 416 && offset > 0 {
        let total = resp
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(parse_unsatisfiable_total);
        if let Some(total) = total {
            if offset >= total && total > 0 {
                // The saved partial already holds the whole file.
                tokio::fs::rename(tmp, path).await.map_err(|e| YtError::Other(e.to_string()))?;
                progress(total, total, 0);
                return Ok(total);
            }
        }
        // The file shrank under us (quality changed): start over.
        let _ = tokio::fs::remove_file(tmp).await;
        return Err(YtError::Network("range not satisfiable; restarting".into()));
    }
    if !resp.status().is_success() {
        if status == 403 || status == 410 {
            return Err(YtError::StreamExpired);
        }
        return Err(YtError::Http(status, String::new()));
    }
    // 206 with a matching start appends; anything else (200 = Range
    // ignored, or a mismatched start) restarts from zero.
    let mut append = false;
    let mut total = resp.content_length().unwrap_or(0);
    if offset > 0 && status == 206 {
        let range = resp
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(parse_content_range);
        if let Some((start, range_total)) = range {
            if start == offset {
                append = true;
                total = range_total.unwrap_or(offset + total);
            }
        }
    }
    let mut file = if append {
        tokio::fs::OpenOptions::new().append(true).open(tmp).await
    } else {
        tokio::fs::File::create(tmp).await
    }
    .map_err(|e| YtError::Other(e.to_string()))?;
    let mut done: u64 = if append { offset } else { 0 };
    progress(done, total, 0);
    let mut resp = resp;
    let mut speed: f64 = 0.0;
    let mut last_report = Instant::now();
    let mut last_report_done = done;
    loop {
        let s = control.state();
        if s != DL_RUN {
            drop(file);
            if s == DL_CANCEL {
                let _ = tokio::fs::remove_file(tmp).await;
            }
            return Err(control_error(s));
        }
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                file.write_all(&chunk).await.map_err(|e| YtError::Other(e.to_string()))?;
                done += chunk.len() as u64;
                let now = Instant::now();
                if done - last_report_done >= 256 * 1024
                    || now.duration_since(last_report) >= Duration::from_millis(400)
                {
                    let dt = now.duration_since(last_report).as_secs_f64();
                    if dt > 0.0 {
                        let inst = (done - last_report_done) as f64 / dt;
                        speed = if speed > 0.0 { speed * 0.7 + inst * 0.3 } else { inst };
                    }
                    progress(done, total, speed as u64);
                    last_report = now;
                    last_report_done = done;
                }
            }
            Ok(None) => break,
            Err(e) => {
                drop(file);
                // Keep the partial: the retry (or a later resume)
                // continues from this offset.
                return Err(YtError::Network(e.without_url().to_string()));
            }
        }
    }
    drop(file);
    tokio::fs::rename(tmp, path).await.map_err(|e| YtError::Other(e.to_string()))?;
    progress(done, if total > 0 { total } else { done }, 0);
    Ok(done)
}

/// Saves the chosen subtitle track as `{id}.sub.vtt`. Best-effort:
/// a missing/broken track never fails the download (AniFam's rule).
async fn download_subtitle(http: &reqwest::Client, dir: &Path, id: &str, sub: &SubtitleChoice) {
    if sub.url.is_empty() {
        return;
    }
    let dest = dir.join(format!("{id}.sub.vtt"));
    if let Ok(resp) = http.get(&sub.url).send().await {
        if resp.status().is_success() {
            if let Ok(bytes) = resp.bytes().await {
                if String::from_utf8_lossy(&bytes[..bytes.len().min(200)]).contains("WEBVTT") {
                    let tmp = dir.join(format!("{id}.sub.part"));
                    if tokio::fs::write(&tmp, &bytes).await.is_ok() {
                        let _ = tokio::fs::rename(&tmp, &dest).await;
                    }
                }
            }
        }
    }
}

/// Downloads with pause/cancel control, Range resume, retry,
/// subtitle saving and persisted state. Returns the main file path.
pub async fn download_video_ex(
    http: &reqwest::Client,
    video_id: &str,
    stream: &StreamChoice,
    meta: DownloadMeta,
    dir: &Path,
    control: Arc<AtomicU8>,
    options: DownloadOptions,
    progress: impl Fn(DownloadProgress) + Send + Sync,
) -> Result<PathBuf, YtError> {
    let ctl = Control::Atomic(control);
    download_video_inner(http, video_id, stream, meta, dir, &ctl, options, &progress).await
}

/// Compat wrapper: boolean cancel, `(done, total)` progress.
pub async fn download_video(
    http: &reqwest::Client,
    video_id: &str,
    stream: &StreamChoice,
    meta: DownloadMeta,
    dir: &Path,
    cancel: Arc<AtomicBool>,
    progress: impl Fn(u64, u64) + Send + Sync,
) -> Result<PathBuf, YtError> {
    let ctl = Control::Flag(cancel);
    let wrapped = |p: DownloadProgress| progress(p.done, p.total);
    download_video_inner(http, video_id, stream, meta, dir, &ctl, DownloadOptions::default(), &wrapped).await
}

async fn download_video_inner(
    http: &reqwest::Client,
    video_id: &str,
    stream: &StreamChoice,
    meta: DownloadMeta,
    dir: &Path,
    control: &Control,
    options: DownloadOptions,
    progress: &(impl Fn(DownloadProgress) + Send + Sync),
) -> Result<PathBuf, YtError> {
    tokio::fs::create_dir_all(dir).await.map_err(|e| YtError::Other(e.to_string()))?;
    let video_path = dir.join(format!("{video_id}.video.mp4"));
    let audio_path = dir.join(format!("{video_id}.audio.m4a"));
    let mut meta = DownloadMeta { id: video_id.to_owned(), ..meta };
    meta.audio_only = options.audio_only;
    if let Some(sub) = &options.subtitle {
        meta.subtitle_lang = sub.language_code.clone();
        meta.subtitle_name = sub.name.clone();
    }
    meta.state = "downloading".into();
    meta.error = String::new();
    write_meta(dir, &meta);

    let result = run_transfer(http, video_id, stream, &mut meta, dir, control, &options, progress, &video_path, &audio_path).await;
    match &result {
        Ok(_) => {
            meta.state = "complete".into();
            meta.error = String::new();
            if meta.downloaded_at == 0 {
                meta.downloaded_at = now_secs();
            }
            write_meta(dir, &meta);
        }
        Err(e) if is_pause_error(e) => {
            meta.done_bytes = saved_bytes(dir, video_id);
            meta.state = "paused".into();
            meta.error = String::new();
            write_meta(dir, &meta);
            progress(DownloadProgress {
                video_id: video_id.to_owned(),
                done: meta.done_bytes,
                total: meta.total_bytes,
                speed_bps: 0,
                state: "paused".into(),
                queue_pos: 0,
            });
        }
        Err(e) if is_cancel_error(e) => {
            remove_partial(dir, video_id);
        }
        Err(e) => {
            meta.done_bytes = saved_bytes(dir, video_id);
            meta.state = "error".into();
            meta.error = e.to_string();
            write_meta(dir, &meta);
        }
    }
    result
}

/// Bytes actually on disk for a download (final + partial files),
/// so a parked entry never understates what resume keeps.
fn saved_bytes(dir: &Path, id: &str) -> u64 {
    ["video.mp4", "video.part", "audio.m4a", "audio.part"]
        .iter()
        .map(|suffix| {
            std::fs::metadata(dir.join(format!("{id}.{suffix}")))
                .map(|m| m.len())
                .unwrap_or(0)
        })
        .sum()
}

async fn run_transfer(
    http: &reqwest::Client,
    video_id: &str,
    stream: &StreamChoice,
    meta: &mut DownloadMeta,
    dir: &Path,
    control: &Control,
    options: &DownloadOptions,
    progress: &(impl Fn(DownloadProgress) + Send + Sync),
    video_path: &Path,
    audio_path: &Path,
) -> Result<PathBuf, YtError> {
    if !meta.thumbnail_url.is_empty() {
        let thumb_path = dir.join(format!("{video_id}.thumb.jpg"));
        if !thumb_path.exists() {
            if let Ok(resp) = http.get(&meta.thumbnail_url).send().await {
                if resp.status().is_success() {
                    if let Ok(bytes) = resp.bytes().await {
                        let _ = tokio::fs::write(&thumb_path, &bytes).await;
                    }
                }
            }
        }
    }

    // (url, dest, known total) per file, in transfer order.
    let mut files: Vec<(String, PathBuf, u64)> = Vec::new();
    if options.audio_only {
        files.push((audio_only_target(stream)?, audio_path.to_path_buf(), 0));
        meta.audio = true;
    } else {
        let (video_url, audio_url) = download_targets(stream)?;
        meta.audio = audio_url.is_some();
        files.push((video_url, video_path.to_path_buf(), stream.content_length.unwrap_or(0)));
        if let Some(au) = audio_url {
            files.push((au, audio_path.to_path_buf(), 0));
        }
    }

    let mut base_done: u64 = 0;
    let mut known_total: u64 = files.iter().map(|f| f.2).sum();
    for (url, dest, known) in &files {
        if options.resume && dest.exists() {
            // Finished in an earlier run: never refetched.
            let size = tokio::fs::metadata(dest).await.map(|m| m.len()).unwrap_or(0);
            base_done += size;
            known_total = known_total.max(base_done);
            meta.done_bytes = base_done;
            meta.total_bytes = known_total;
            progress(DownloadProgress {
                video_id: video_id.to_owned(),
                done: base_done,
                total: known_total,
                speed_bps: 0,
                state: "downloading".into(),
                queue_pos: 0,
            });
            continue;
        }
        let base = base_done;
        let known_others = known_total.saturating_sub(*known);
        let cell = Mutex::new((0u64, 0u64));
        let report = |done: u64, total: u64, speed: u64| {
            let file_total = if total > 0 { total } else { *known };
            let all_done = base + done;
            let all_total = known_others + file_total;
            if let Ok(mut g) = cell.lock() {
                *g = (all_done, all_total);
            }
            progress(DownloadProgress {
                video_id: video_id.to_owned(),
                done: all_done,
                total: all_total,
                speed_bps: speed,
                state: "downloading".into(),
                queue_pos: 0,
            });
        };
        match download_file(http, url, dest, control, &report).await {
            Ok(n) => {
                base_done += n;
                known_total = known_total.max(base_done);
                meta.done_bytes = base_done;
                meta.total_bytes = known_total;
            }
            Err(e) => {
                if let Ok(g) = cell.lock() {
                    if g.0 > 0 {
                        meta.done_bytes = g.0;
                    }
                    if g.1 > 0 {
                        meta.total_bytes = g.1;
                    }
                }
                return Err(e);
            }
        }
    }

    if options.audio_only {
        // Replacing a video download with audio-only must not leave
        // the old video listed as current.
        let _ = tokio::fs::remove_file(video_path).await;
    } else if !meta.audio {
        let _ = tokio::fs::remove_file(audio_path).await;
    }
    if let Some(sub) = &options.subtitle {
        download_subtitle(http, dir, video_id, sub).await;
    }
    meta.done_bytes = base_done;
    meta.total_bytes = base_done;
    progress(DownloadProgress {
        video_id: video_id.to_owned(),
        done: base_done,
        total: base_done,
        speed_bps: 0,
        state: "downloading".into(),
        queue_pos: 0,
    });
    Ok(if options.audio_only { audio_path.to_path_buf() } else { video_path.to_path_buf() })
}

/// FIFO gate: at most [`MAX_CONCURRENT_DOWNLOADS`] transfers run at
/// once; the rest wait in order (AniFam's `DownloadGate`). Pause or
/// cancel while queued aborts the wait without running.
pub struct DownloadGate {
    permits: Arc<tokio::sync::Semaphore>,
    queue: Mutex<VecDeque<String>>,
}

impl DownloadGate {
    pub fn new(max: usize) -> Self {
        Self {
            permits: Arc::new(tokio::sync::Semaphore::new(max.max(1))),
            queue: Mutex::new(VecDeque::new()),
        }
    }

    /// 1-based place in line for `id`, 0 when not queued.
    pub fn queue_pos(&self, id: &str) -> u64 {
        self.queue
            .lock()
            .map(|q| q.iter().position(|x| x == id).map(|i| i as u64 + 1).unwrap_or(0))
            .unwrap_or(0)
    }

    /// Waits for a slot. `on_queued(pos)` fires when the download
    /// has to wait. Returns the permit, or `None` when
    /// paused/cancelled while waiting.
    pub async fn acquire(
        &self,
        id: &str,
        control: &Arc<AtomicU8>,
        on_queued: impl Fn(u64) + Send + Sync,
    ) -> Option<tokio::sync::OwnedSemaphorePermit> {
        {
            let mut q = self.queue.lock().ok()?;
            if !q.iter().any(|x| x == id) {
                q.push_back(id.to_owned());
            }
        }
        let mut last_pos = 0u64;
        loop {
            if control.load(Ordering::Relaxed) != DL_RUN {
                self.dequeue(id);
                return None;
            }
            let is_head = self
                .queue
                .lock()
                .map(|q| q.front().map(|x| x == id).unwrap_or(false))
                .unwrap_or(false);
            if is_head {
                if let Ok(permit) = Arc::clone(&self.permits).try_acquire_owned() {
                    self.dequeue(id);
                    return Some(permit);
                }
            }
            let pos = self.queue_pos(id);
            if pos != last_pos && self.permits.available_permits() == 0 {
                on_queued(pos);
                last_pos = pos;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    fn dequeue(&self, id: &str) {
        if let Ok(mut q) = self.queue.lock() {
            q.retain(|x| x != id);
        }
    }
}

fn file_len(path: &Path) -> u64 {
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

/// Lists every download in `dir`, complete and incomplete. A
/// persisted `downloading`/`queued` state lists as `interrupted`
/// (the caller overlays live state for downloads actually running).
pub fn list_all_downloads(dir: &Path) -> Vec<DownloadListItem> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out: Vec<DownloadListItem> = Vec::new();
    for e in rd.flatten() {
        let path = e.path();
        if path.extension().and_then(|x| x.to_str()) != Some("json") {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else { continue };
        let meta: DownloadMeta = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let video = dir.join(format!("{id}.video.mp4"));
        let audio = dir.join(format!("{id}.audio.m4a"));
        let thumb = dir.join(format!("{id}.thumb.jpg"));
        let sub = dir.join(format!("{id}.sub.vtt"));
        let video_part = dir.join(format!("{id}.video.part"));
        let audio_part = dir.join(format!("{id}.audio.part"));
        let main_exists = if meta.audio_only { audio.exists() } else { video.exists() };
        let complete = main_exists
            && !matches!(meta.state.as_str(), "paused" | "error" | "downloading" | "queued");
        let done = file_len(&video)
            + file_len(&audio)
            + if complete { 0 } else { file_len(&video_part) + file_len(&audio_part) };
        // A pre-upgrade entry has no state: complete when the main
        // file is there, invisible otherwise (old behaviour).
        if meta.state.is_empty() && !main_exists {
            continue;
        }
        let state = if complete {
            "complete".to_string()
        } else {
            match meta.state.as_str() {
                "paused" => "paused".to_string(),
                "error" => "error".to_string(),
                _ => "interrupted".to_string(),
            }
        };
        out.push(DownloadListItem {
            id: id.to_owned(),
            title: meta.title.clone(),
            channel: meta.channel.clone(),
            path: if meta.audio_only {
                audio.to_string_lossy().into_owned()
            } else {
                video.to_string_lossy().into_owned()
            },
            audio_path: if !meta.audio_only && audio.exists() {
                Some(audio.to_string_lossy().into_owned())
            } else {
                None
            },
            thumbnail_path: if thumb.exists() { Some(thumb.to_string_lossy().into_owned()) } else { None },
            subtitle_path: if sub.exists() { Some(sub.to_string_lossy().into_owned()) } else { None },
            subtitle_lang: meta.subtitle_lang.clone(),
            subtitle_name: meta.subtitle_name.clone(),
            duration_secs: meta.duration_secs,
            bytes: done,
            total_bytes: meta.total_bytes.max(done),
            complete,
            state,
            error: meta.error.clone(),
            quality: meta.quality,
            audio_only: meta.audio_only,
            downloaded_at: meta.downloaded_at,
        });
    }
    // Incomplete first (they need action), then newest complete.
    out.sort_by(|a, b| {
        a.complete
            .cmp(&b.complete)
            .then(b.downloaded_at.cmp(&a.downloaded_at))
            .then(a.id.cmp(&b.id))
    });
    out
}

/// Lists complete downloads in `dir` (storage counts, compat).
pub fn list_downloads(dir: &Path) -> Vec<DownloadItem> {
    list_all_downloads(dir)
        .into_iter()
        .filter(|i| i.complete)
        .map(|i| DownloadItem {
            id: i.id,
            title: i.title,
            channel: i.channel,
            path: i.path,
            audio_path: i.audio_path,
            thumbnail_path: i.thumbnail_path,
            duration_secs: i.duration_secs,
            bytes: i.bytes,
            complete: true,
        })
        .collect()
}

/// Removes a download's partial files and parked state (Cancel).
/// A completed copy from before the partial survives.
pub fn remove_partial(dir: &Path, id: &str) {
    for ext in ["video.part", "audio.part", "sub.part"] {
        let _ = std::fs::remove_file(dir.join(format!("{id}.{ext}")));
    }
    let video = dir.join(format!("{id}.video.mp4"));
    let audio = dir.join(format!("{id}.audio.m4a"));
    let meta = load_meta(dir, id);
    let has_complete = match &meta {
        Some(m) if m.audio_only => audio.exists(),
        Some(_) => video.exists(),
        None => video.exists(),
    };
    if has_complete {
        if let Some(mut m) = meta {
            m.state = "complete".into();
            m.error = String::new();
            m.done_bytes = file_len(&video) + file_len(&audio);
            m.total_bytes = m.done_bytes;
            write_meta(dir, &m);
        }
    } else {
        for ext in ["json", "thumb.jpg", "sub.vtt"] {
            let _ = std::fs::remove_file(dir.join(format!("{id}.{ext}")));
        }
    }
}

/// Removes a download's files (media, meta, thumb, subtitle, partials).
pub fn remove_download(dir: &Path, id: &str) -> Result<(), YtError> {
    for ext in ["video.mp4", "audio.m4a", "json", "thumb.jpg", "sub.vtt", "video.part", "audio.part", "sub.part"] {
        let p = dir.join(format!("{id}.{ext}"));
        if p.exists() {
            std::fs::remove_file(&p).map_err(|e| YtError::Other(e.to_string()))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ytcore-dl-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Serves fixed bodies per path, honouring `Range: bytes=N-`
    /// with a 206. Records every request path + Range header.
    async fn range_server(
        bodies: Vec<(&'static str, Vec<u8>)>,
        fail_first: Arc<Mutex<Vec<&'static str>>>,
    ) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let seen2 = Arc::clone(&seen);
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else { return };
                let bodies = bodies.clone();
                let seen = Arc::clone(&seen2);
                let fail_first = Arc::clone(&fail_first);
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    let path = req.split_whitespace().nth(1).unwrap_or("/").to_string();
                    let range = req
                        .lines()
                        .find(|l| l.to_lowercase().starts_with("range:"))
                        .map(|l| l.trim().to_string())
                        .unwrap_or_default();
                    seen.lock().unwrap().push(format!("{path} {range}"));
                    let should_fail = {
                        let mut ff = fail_first.lock().unwrap();
                        match ff.iter().position(|p| *p == path) {
                            Some(pos) => {
                                ff.remove(pos);
                                true
                            }
                            None => false,
                        }
                    };
                    if should_fail {
                        let head = "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                        let _ = sock.write_all(head.as_bytes()).await;
                        let _ = sock.shutdown().await;
                        return;
                    }
                    let body = bodies.iter().find(|(p, _)| *p == path).map(|(_, b)| b.clone()).unwrap_or_default();
                    let offset: usize = range
                        .to_lowercase()
                        .strip_prefix("range: bytes=")
                        .and_then(|r| r.trim_end_matches('-').parse().ok())
                        .unwrap_or(0);
                    if offset > 0 && offset < body.len() {
                        let slice = &body[offset..];
                        let head = format!(
                            "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nConnection: close\r\n\r\n",
                            slice.len(), offset, body.len() - 1, body.len()
                        );
                        let _ = sock.write_all(head.as_bytes()).await;
                        let _ = sock.write_all(slice).await;
                    } else if offset >= body.len() && offset > 0 {
                        let head = format!(
                            "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Length: 0\r\nContent-Range: bytes */{}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        let _ = sock.write_all(head.as_bytes()).await;
                    } else {
                        let head = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        let _ = sock.write_all(head.as_bytes()).await;
                        let _ = sock.write_all(&body).await;
                    }
                    let _ = sock.shutdown().await;
                });
            }
        });
        (format!("http://{addr}"), seen)
    }

    #[test]
    fn targets_by_kind() {
        let dash = StreamChoice { kind: "dash_pair".into(), url: "https://x/v".into(), audio_url: Some("https://x/a".into()), ..Default::default() };
        assert_eq!(download_targets(&dash).unwrap(), ("https://x/v".to_owned(), Some("https://x/a".to_owned())));
        assert_eq!(audio_only_target(&dash).unwrap(), "https://x/a");
        let prog = StreamChoice { kind: "progressive".into(), url: "https://x/p".into(), ..Default::default() };
        assert_eq!(download_targets(&prog).unwrap(), ("https://x/p".to_owned(), None));
        assert!(audio_only_target(&prog).is_err());
        let hls = StreamChoice { kind: "hls".into(), url: "https://x/m.m3u8".into(), ..Default::default() };
        assert!(matches!(download_targets(&hls), Err(YtError::NoPlayableFormat(_))));
        let empty = StreamChoice { kind: "dash_pair".into(), url: String::new(), ..Default::default() };
        assert!(matches!(download_targets(&empty), Err(YtError::NoPlayableFormat(_))));
    }

    #[tokio::test]
    async fn downloads_pair_and_lists_it() {
        let (base, _seen) = range_server(
            vec![("/video", vec![b'v'; 100]), ("/audio", vec![b'b'; 50])],
            Arc::new(Mutex::new(vec![])),
        ).await;
        let dir = temp_dir("pair");
        let http = reqwest::Client::new();
        let stream = StreamChoice {
            kind: "dash_pair".into(),
            url: format!("{base}/video"),
            audio_url: Some(format!("{base}/audio")),
            ..Default::default()
        };
        let meta = DownloadMeta { title: "Test Video".into(), channel: "Chan".into(), duration_secs: 10, ..Default::default() };
        let seen = Arc::new(Mutex::new(Vec::<(u64, u64)>::new()));
        let seen2 = Arc::clone(&seen);
        let cancel = Arc::new(AtomicBool::new(false));
        let path = download_video(&http, "vid1", &stream, meta, &dir, cancel, move |d, t| {
            seen2.lock().unwrap().push((d, t));
        }).await.unwrap();
        assert!(path.ends_with("vid1.video.mp4"));
        assert_eq!(std::fs::read(&path).unwrap().len(), 100);
        assert_eq!(std::fs::read(dir.join("vid1.audio.m4a")).unwrap().len(), 50);
        assert!(!seen.lock().unwrap().is_empty());
        let items = list_downloads(&dir);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].bytes, 150);
        assert!(items[0].complete);
        assert_eq!(list_all_downloads(&dir)[0].state, "complete");
        remove_download(&dir, "vid1").unwrap();
        assert!(list_downloads(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cancelled_download_cleans_up() {
        let (base, _seen) = range_server(vec![("/v", vec![b'x'; 100000])], Arc::new(Mutex::new(vec![]))).await;
        let dir = temp_dir("cancel");
        let http = reqwest::Client::new();
        let stream = StreamChoice { kind: "progressive".into(), url: format!("{base}/v"), ..Default::default() };
        let cancel = Arc::new(AtomicBool::new(true));
        let res = download_video(&http, "c1", &stream, DownloadMeta::default(), &dir, cancel, |_, _| {}).await;
        assert!(res.is_err());
        assert!(!dir.join("c1.video.part").exists());
        assert!(!dir.join("c1.video.mp4").exists());
        assert!(list_all_downloads(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn resume_continues_from_saved_offset_with_range() {
        let body: Vec<u8> = (0..1000u32).map(|i| (i % 251) as u8).collect();
        let (base, seen) = range_server(vec![("/video", body.clone())], Arc::new(Mutex::new(vec![]))).await;
        let dir = temp_dir("resume");
        std::fs::write(dir.join("r1.video.part"), &body[..400]).unwrap();
        write_meta(&dir, &DownloadMeta {
            id: "r1".into(), title: "R".into(), state: "paused".into(),
            quality: 720, done_bytes: 400, total_bytes: 1000, ..Default::default()
        });
        let listed = list_all_downloads(&dir);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].state, "paused");
        assert_eq!(listed[0].bytes, 400);
        assert!(!listed[0].complete);

        let http = reqwest::Client::new();
        let stream = StreamChoice { kind: "progressive".into(), url: format!("{base}/video"), ..Default::default() };
        let meta = DownloadMeta { title: "R".into(), quality: 720, ..Default::default() };
        let control = Arc::new(AtomicU8::new(DL_RUN));
        let opts = DownloadOptions { resume: true, ..Default::default() };
        let path = download_video_ex(&http, "r1", &stream, meta, &dir, control, opts, |_| {}).await.unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), body, "resumed file must be byte-identical");
        let reqs = seen.lock().unwrap().clone();
        assert!(reqs.iter().any(|r| r.to_lowercase().contains("range: bytes=400-")), "resume must send Range: {reqs:?}");
        assert_eq!(list_all_downloads(&dir)[0].state, "complete");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn pause_keeps_partial_and_parks_state() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else { return };
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let _ = sock.read(&mut buf).await;
                    let head = "HTTP/1.1 200 OK\r\nContent-Length: 65536\r\nConnection: close\r\n\r\n";
                    let _ = sock.write_all(head.as_bytes()).await;
                    for _ in 0..16 {
                        if sock.write_all(&vec![b'x'; 4096]).await.is_err() {
                            return;
                        }
                        tokio::time::sleep(Duration::from_millis(60)).await;
                    }
                    let _ = sock.shutdown().await;
                });
            }
        });
        let dir = temp_dir("pause");
        let http = reqwest::Client::new();
        let stream = StreamChoice { kind: "progressive".into(), url: format!("http://{addr}/v"), ..Default::default() };
        let control = Arc::new(AtomicU8::new(DL_RUN));
        let ctl = Arc::clone(&control);
        let dir2 = dir.clone();
        let task = tokio::spawn(async move {
            download_video_ex(&http, "p1", &stream, DownloadMeta { title: "P".into(), ..Default::default() }, &dir2, ctl, DownloadOptions::default(), |_| {}).await
        });
        tokio::time::sleep(Duration::from_millis(250)).await;
        control.store(DL_PAUSE, Ordering::Relaxed);
        let res = task.await.unwrap();
        assert!(matches!(&res, Err(e) if is_pause_error(e)), "pause sentinel expected: {res:?}");
        let part = dir.join("p1.video.part");
        assert!(part.exists(), "partial kept for resume");
        let saved = std::fs::metadata(&part).unwrap().len();
        assert!(saved > 0 && saved < 65536, "saved {saved} bytes before pause");
        let listed = list_all_downloads(&dir);
        assert_eq!(listed[0].state, "paused");
        assert_eq!(listed[0].bytes, saved);
        remove_partial(&dir, "p1");
        assert!(!part.exists());
        assert!(list_all_downloads(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn transient_failure_retries_and_recovers() {
        let (base, seen) = range_server(
            vec![("/video", vec![b'v'; 500])],
            Arc::new(Mutex::new(vec!["/video"])),
        ).await;
        let dir = temp_dir("retry");
        let http = reqwest::Client::new();
        let stream = StreamChoice { kind: "progressive".into(), url: format!("{base}/video"), ..Default::default() };
        let control = Arc::new(AtomicU8::new(DL_RUN));
        let path = download_video_ex(&http, "t1", &stream, DownloadMeta::default(), &dir, control, DownloadOptions::default(), |_| {})
            .await.unwrap();
        assert_eq!(std::fs::read(&path).unwrap().len(), 500);
        assert_eq!(seen.lock().unwrap().len(), 2, "one 500, one success");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn audio_only_and_subtitle_are_saved() {
        let (base, _seen) = range_server(
            vec![
                ("/video", vec![b'v'; 100]),
                ("/audio", vec![b'a'; 60]),
                ("/sub", b"WEBVTT\n\n00:00.000 --> 00:01.000\nHi\n".to_vec()),
            ],
            Arc::new(Mutex::new(vec![])),
        ).await;
        let dir = temp_dir("audioonly");
        let http = reqwest::Client::new();
        let stream = StreamChoice {
            kind: "dash_pair".into(),
            url: format!("{base}/video"),
            audio_url: Some(format!("{base}/audio")),
            ..Default::default()
        };
        let control = Arc::new(AtomicU8::new(DL_RUN));
        let opts = DownloadOptions {
            audio_only: true,
            subtitle: Some(SubtitleChoice {
                url: format!("{base}/sub"),
                language_code: "en".into(),
                name: "English".into(),
            }),
            resume: false,
        };
        let path = download_video_ex(&http, "a1", &stream, DownloadMeta { title: "A".into(), ..Default::default() }, &dir, control, opts, |_| {})
            .await.unwrap();
        assert!(path.ends_with("a1.audio.m4a"));
        assert!(!dir.join("a1.video.mp4").exists(), "audio-only saves no video file");
        assert!(dir.join("a1.sub.vtt").exists(), "subtitle saved beside it");
        let listed = list_all_downloads(&dir);
        assert_eq!(listed.len(), 1);
        assert!(listed[0].complete && listed[0].audio_only);
        assert!(listed[0].subtitle_path.is_some());
        assert_eq!(listed[0].subtitle_lang, "en");
        remove_download(&dir, "a1").unwrap();
        assert!(!dir.join("a1.sub.vtt").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn gate_runs_two_and_queues_the_rest_fifo() {
        let gate = Arc::new(DownloadGate::new(MAX_CONCURRENT_DOWNLOADS));
        let control = Arc::new(AtomicU8::new(DL_RUN));
        let p1 = gate.acquire("g1", &control, |_| {}).await.expect("first runs");
        let p2 = gate.acquire("g2", &control, |_| {}).await.expect("second runs");
        let gate2 = Arc::clone(&gate);
        let ctl2 = Arc::clone(&control);
        let queued = Arc::new(Mutex::new(Vec::<u64>::new()));
        let queued2 = Arc::clone(&queued);
        let waiter = tokio::spawn(async move {
            gate2.acquire("g3", &ctl2, move |pos| queued2.lock().unwrap().push(pos)).await
        });
        tokio::time::sleep(Duration::from_millis(350)).await;
        assert_eq!(gate.queue_pos("g3"), 1);
        assert!(!queued.lock().unwrap().is_empty(), "queued position reported");
        drop(p1);
        let p3 = tokio::time::timeout(Duration::from_secs(2), waiter)
            .await.expect("waiter wakes").unwrap().expect("third runs after a slot frees");
        drop(p2);
        drop(p3);
        let _a = gate.acquire("g4", &control, |_| {}).await.unwrap();
        let _b = gate.acquire("g5", &control, |_| {}).await.unwrap();
        let paused_ctl = Arc::new(AtomicU8::new(DL_PAUSE));
        assert!(gate.acquire("g6", &paused_ctl, |_| {}).await.is_none());
    }

    #[test]
    fn interrupted_state_lists_for_resume() {
        let dir = temp_dir("interrupted");
        std::fs::write(dir.join("i1.video.part"), vec![0u8; 123]).unwrap();
        write_meta(&dir, &DownloadMeta {
            id: "i1".into(), title: "I".into(), state: "downloading".into(),
            done_bytes: 123, total_bytes: 999, ..Default::default()
        });
        let listed = list_all_downloads(&dir);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].state, "interrupted");
        assert_eq!(listed[0].bytes, 123);
        assert_eq!(listed[0].total_bytes, 999);
        assert!(list_downloads(&dir).is_empty(), "incomplete is not a saved download");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
