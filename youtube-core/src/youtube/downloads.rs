//! Offline downloads: save the watched video's H.264 file and chosen
//! audio file as a pair (`{id}.video.mp4` + `{id}.audio.m4a` for AAC,
//! `{id}.audio.webm` for Opus) inside the downloads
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
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncSeekExt, AsyncWriteExt};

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

/// Parallel Range segments (Shihab: download speed was far too
/// slow). googlevideo throttles a single long connection to about
/// playback bitrate; measured on a per-connection-throttled server
/// (3 MiB/s cap, 32 MiB file) one connection took 10.71s while
/// 4 workers over 4 MiB Range segments took 2.66s. Files at least
/// [`PARALLEL_MIN_BYTES`] with a known size download as segments
/// written at their offsets into a preallocated `.part`, with a
/// `{name}.segments.json` bitmap beside it so pause/resume never
/// refetches a finished segment. Smaller / unknown-size files use
/// sequential chunked Range requests ([`CHUNK_BYTES`] each, the
/// yt-dlp shape), which also avoids the long-connection throttle.
const SEGMENT_BYTES: u64 = 4 * 1024 * 1024;
const SEGMENT_WORKERS: usize = 4;
const PARALLEL_MIN_BYTES: u64 = 8 * 1024 * 1024;
const CHUNK_BYTES: u64 = 8 * 1024 * 1024;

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
    /// Chosen audio rendition (`itag`); 0 on pre-upgrade entries.
    /// Resume re-resolves this exact format, not the AAC default.
    #[serde(default)]
    pub audio_itag: u32,
    #[serde(default)]
    pub audio_bitrate: u64,
    #[serde(default)]
    pub audio_mime: String,
    /// Chosen audio track id; empty = original/default track.
    #[serde(default)]
    pub audio_track_id: String,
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
    #[serde(default)]
    pub subtitle_langs: Vec<String>,
    #[serde(default)]
    pub subtitle_format: String,
    #[serde(default)]
    pub save_thumbnail: bool,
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
    pub subtitles: Vec<SubtitleChoice>,
    pub subtitle_format: String,
    pub save_thumbnail: bool,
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
    pub subtitle_paths: Vec<String>,
    pub duration_secs: u64,
    pub bytes: u64,
    pub total_bytes: u64,
    pub complete: bool,
    /// `complete` / `paused` / `error` / `interrupted`.
    pub state: String,
    pub error: String,
    pub quality: u32,
    pub audio_only: bool,
    pub audio_itag: u32,
    pub audio_bitrate: u64,
    pub audio_mime: String,
    pub audio_track_id: String,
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

/// File extension for an audio mime: Opus is WebM, AAC (and the
/// pre-upgrade default) is M4A. Naming Opus `.m4a` would lie to
/// every player that trusts the extension.
pub fn audio_extension(mime: &str) -> &'static str {
    if mime.contains("opus") || mime.starts_with("audio/webm") {
        "webm"
    } else {
        "m4a"
    }
}

fn audio_path_for(dir: &Path, id: &str, mime: &str) -> PathBuf {
    dir.join(format!("{id}.audio.{}", audio_extension(mime)))
}

/// The saved audio file, whichever container it is. The meta's
/// mime wins when both exist (a re-download in the other codec
/// leaves the old file until the new one lands).
fn existing_audio_path(dir: &Path, id: &str, mime: &str) -> PathBuf {
    let preferred = audio_path_for(dir, id, mime);
    if preferred.exists() {
        return preferred;
    }
    let other = audio_path_for(dir, id, if audio_extension(mime) == "webm" { "audio/mp4" } else { "audio/webm" });
    if other.exists() {
        other
    } else {
        preferred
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

#[derive(Clone)]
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

type FileProgress = Arc<dyn Fn(u64, u64, u64) + Send + Sync>;

fn media_request(http: &reqwest::Client, url: &str) -> reqwest::RequestBuilder {
    http.get(url)
        .header("User-Agent", crate::youtube::clients::VISIONOS_UA)
        .header("Referer", "https://www.youtube.com/")
        .header("Origin", "https://www.youtube.com")
}

/// Smoothed-speed progress reporter shared by the sequential and
/// segmented paths.
struct Reporter {
    progress: FileProgress,
    total: u64,
    last: Mutex<(Instant, u64, f64)>,
}

impl Reporter {
    fn new(progress: FileProgress, total: u64, done: u64) -> Self {
        Self { progress, total, last: Mutex::new((Instant::now(), done, 0.0)) }
    }
    fn report(&self, done: u64, force: bool) {
        let now = Instant::now();
        let speed = {
            let Ok(mut g) = self.last.lock() else { return };
            let (last_at, last_done, speed) = *g;
            if !force
                && done.saturating_sub(last_done) < 256 * 1024
                && now.duration_since(last_at) < Duration::from_millis(400)
            {
                return;
            }
            let dt = now.duration_since(last_at).as_secs_f64();
            let mut speed = speed;
            if dt > 0.0 && done >= last_done {
                let inst = (done - last_done) as f64 / dt;
                speed = if speed > 0.0 { speed * 0.7 + inst * 0.3 } else { inst };
            }
            *g = (now, done, speed);
            speed
        };
        (self.progress)(done, self.total, speed as u64);
    }
}

/// Downloads `url` into `path`, resuming a saved `.part` with `Range`
/// when one exists. Reports `(done, total, speed_bps)` for this file.
/// Pause keeps the partial; cancel deletes it; transient failures
/// retry with backoff, resuming each time; a server that ignores
/// `Range` restarts the file cleanly. Large known-size files go
/// through parallel Range segments (see [`SEGMENT_BYTES`]).
async fn download_file(
    http: reqwest::Client,
    url: String,
    path: PathBuf,
    control: Arc<Control>,
    progress: FileProgress,
    known_total: u64,
) -> Result<u64, YtError> {
    if let Some(dir) = path.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(|e| YtError::Other(e.to_string()))?;
    }
    let tmp = path.with_extension("part");
    let sidecar = segments_path(&tmp);
    let segmented = sidecar.exists() || known_total >= PARALLEL_MIN_BYTES;
    let result = if segmented {
        match download_file_segmented(&http, &url, &path, &tmp, &sidecar, &control, &progress).await {
            Err(e) if is_range_unsupported(&e) => {
                // Server ignores Range: fall back to the sequential
                // path, which restarts the file cleanly.
                let _ = tokio::fs::remove_file(&sidecar).await;
                download_file_sequential(&http, &url, &path, &tmp, &control, &progress).await
            }
            other => other,
        }
    } else {
        download_file_sequential(&http, &url, &path, &tmp, &control, &progress).await
    };
    if let Err(e) = &result {
        if is_cancel_error(e) {
            let _ = tokio::fs::remove_file(&tmp).await;
            let _ = tokio::fs::remove_file(&sidecar).await;
        }
    }
    result
}

fn is_range_unsupported(e: &YtError) -> bool {
    matches!(e, YtError::Other(m) if m == "range unsupported")
}

/// Sequential path with retry: chunked Range requests
/// ([`CHUNK_BYTES`] each) appended to the `.part`.
async fn download_file_sequential(
    http: &reqwest::Client,
    url: &str,
    path: &Path,
    tmp: &Path,
    control: &Control,
    progress: &FileProgress,
) -> Result<u64, YtError> {
    let mut attempt = 0u32;
    loop {
        attempt += 1;
        match download_file_once(http, url, path, tmp, control, progress).await {
            Ok(n) => return Ok(n),
            Err(e) => {
                if is_pause_error(&e) || is_cancel_error(&e) {
                    if is_cancel_error(&e) {
                        let _ = tokio::fs::remove_file(tmp).await;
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
    progress: &FileProgress,
) -> Result<u64, YtError> {
    let s = control.state();
    if s != DL_RUN {
        return Err(control_error(s));
    }
    let mut done = tokio::fs::metadata(tmp).await.map(|m| m.len()).unwrap_or(0);
    let mut total: u64 = 0;
    let mut reporter: Option<Reporter> = None;
    loop {
        if total > 0 && done >= total {
            break;
        }
        let s = control.state();
        if s != DL_RUN {
            return Err(control_error(s));
        }
        let end = if total > 0 {
            (done + CHUNK_BYTES - 1).min(total - 1)
        } else {
            done + CHUNK_BYTES - 1
        };
        let resp = media_request(http, url)
            .header("Range", format!("bytes={done}-{end}"))
            .send()
            .await
            .map_err(|e| YtError::Network(e.without_url().to_string()))?;
        let status = resp.status().as_u16();
        if status == 416 && done > 0 {
            let range_total = resp
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(parse_unsatisfiable_total);
            if let Some(t) = range_total {
                if done >= t && t > 0 {
                    total = t;
                    break;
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
        // 206 with a matching start appends this chunk; a 200 means
        // the server ignored Range and is sending the whole file,
        // so any saved partial restarts from zero.
        let mut append = done > 0;
        if status == 206 {
            let range = resp
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(parse_content_range);
            match range {
                Some((start, range_total)) if start == done => {
                    if let Some(t) = range_total {
                        total = t;
                    }
                }
                _ => {
                    let _ = tokio::fs::remove_file(tmp).await;
                    return Err(YtError::Network("range start mismatch; restarting".into()));
                }
            }
        } else {
            append = false;
            done = 0;
            total = resp.content_length().unwrap_or(0);
        }
        if reporter.is_none() {
            reporter = Some(Reporter::new(Arc::clone(progress), total, done));
            progress(done, total, 0);
        }
        let reporter = reporter.as_ref().unwrap();
        let mut file = if append {
            tokio::fs::OpenOptions::new().append(true).open(tmp).await
        } else {
            tokio::fs::File::create(tmp).await
        }
        .map_err(|e| YtError::Other(e.to_string()))?;
        let chunk_cap = if status == 206 { end - done + 1 } else { u64::MAX };
        let mut written: u64 = 0;
        let mut resp = resp;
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
                    let take = chunk.len().min((chunk_cap - written.min(chunk_cap)) as usize);
                    if take > 0 {
                        file.write_all(&chunk[..take]).await.map_err(|e| YtError::Other(e.to_string()))?;
                        written += take as u64;
                        done += take as u64;
                        reporter.report(done, false);
                    }
                    if written >= chunk_cap {
                        break;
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
        if status != 206 {
            break; // whole file arrived in the 200 body
        }
        if written == 0 {
            if total > 0 && done < total {
                return Err(YtError::Network("empty range response".into()));
            }
            break;
        }
    }
    tokio::fs::rename(tmp, path).await.map_err(|e| YtError::Other(e.to_string()))?;
    let total = if total > 0 { total } else { done };
    progress(done, total, 0);
    Ok(done)
}

/* --------------------- parallel Range segments --------------------- */

/// Bitmap of finished segments beside a segmented `.part`.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct SegmentState {
    total: u64,
    segment: u64,
    done: Vec<bool>,
}

impl SegmentState {
    fn count(&self) -> usize {
        self.done.len()
    }
    fn seg_len(&self, i: usize) -> u64 {
        let start = i as u64 * self.segment;
        self.segment.min(self.total.saturating_sub(start))
    }
    fn done_bytes(&self) -> u64 {
        self.done.iter().enumerate().filter(|(_, d)| **d).map(|(i, _)| self.seg_len(i)).sum()
    }
    fn all_done(&self) -> bool {
        self.done.iter().all(|d| *d)
    }
}

fn segments_path(tmp: &Path) -> PathBuf {
    tmp.with_extension("segments.json")
}

fn load_segments(sidecar: &Path) -> Option<SegmentState> {
    let bytes = std::fs::read(sidecar).ok()?;
    let st: SegmentState = serde_json::from_slice(&bytes).ok()?;
    let expect = st.total.div_ceil(st.segment.max(1)) as usize;
    if st.total == 0 || st.segment == 0 || st.done.len() != expect {
        return None;
    }
    Some(st)
}

fn write_segments(sidecar: &Path, st: &SegmentState) {
    if let Ok(bytes) = serde_json::to_vec(st) {
        let tmp = sidecar.with_extension("json.tmp");
        if std::fs::write(&tmp, bytes).is_ok() {
            let _ = std::fs::rename(&tmp, sidecar);
        }
    }
}

/// Bytes actually saved in a `.part`: the segment bitmap when one
/// exists (the file itself is preallocated to full size), else the
/// file length (contiguous sequential partial).
fn part_saved_bytes(part: &Path) -> u64 {
    if let Some(st) = load_segments(&segments_path(part)) {
        return st.done_bytes();
    }
    file_len(part)
}

struct SegmentShared {
    state: Mutex<SegmentState>,
    pending: Mutex<VecDeque<usize>>,
    counted: AtomicU64,
    first_error: Mutex<Option<YtError>>,
    reporter: Reporter,
    sidecar: PathBuf,
}

impl SegmentShared {
    fn fail(&self, e: YtError) {
        if let Ok(mut g) = self.first_error.lock() {
            // Pause/cancel sentinels win over a worker's network
            // error racing them.
            let replace = match &*g {
                None => true,
                Some(prev) => {
                    (is_pause_error(&e) || is_cancel_error(&e))
                        && !(is_pause_error(prev) || is_cancel_error(prev))
                }
            };
            if replace {
                *g = Some(e);
            }
        }
    }
    fn failed(&self) -> bool {
        self.first_error.lock().map(|g| g.is_some()).unwrap_or(true)
    }
}

/// Parallel segmented download: [`SEGMENT_WORKERS`] workers pull
/// [`SEGMENT_BYTES`] Range segments and write them at their offsets
/// into the preallocated `.part`. Pause/cancel stop the workers and
/// keep the bitmap; resume fetches only the missing segments.
async fn download_file_segmented(
    http: &reqwest::Client,
    url: &str,
    path: &Path,
    tmp: &Path,
    sidecar: &Path,
    control: &Arc<Control>,
    progress: &FileProgress,
) -> Result<u64, YtError> {
    let s = control.state();
    if s != DL_RUN {
        return Err(control_error(s));
    }
    // Resume state, or probe the size / Range support with 1 byte.
    let mut state = match load_segments(sidecar) {
        Some(st) if tmp.exists() => st,
        _ => {
            let resp = media_request(http, url)
                .header("Range", "bytes=0-0")
                .send()
                .await
                .map_err(|e| YtError::Network(e.without_url().to_string()))?;
            let status = resp.status().as_u16();
            if status == 403 || status == 410 {
                return Err(YtError::StreamExpired);
            }
            if status == 200 {
                return Err(YtError::Other("range unsupported".into()));
            }
            if status != 206 {
                return Err(YtError::Http(status, String::new()));
            }
            let total = resp
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(parse_content_range)
                .and_then(|(_, t)| t)
                .filter(|t| *t > 0)
                .ok_or_else(|| YtError::Other("range unsupported".into()))?;
            drop(resp);
            let count = total.div_ceil(SEGMENT_BYTES) as usize;
            let mut st = SegmentState { total, segment: SEGMENT_BYTES, done: vec![false; count] };
            // A contiguous sequential partial converts: segments
            // fully inside it are already saved.
            let offset = file_len(tmp);
            if offset > 0 && offset < total {
                for i in 0..count {
                    if (i as u64 + 1) * SEGMENT_BYTES <= offset {
                        st.done[i] = true;
                    }
                }
            }
            st
        }
    };
    if state.all_done() && tmp.exists() {
        tokio::fs::rename(tmp, path).await.map_err(|e| YtError::Other(e.to_string()))?;
        let _ = tokio::fs::remove_file(sidecar).await;
        progress(state.total, state.total, 0);
        return Ok(state.total);
    }
    // Preallocate (sparse where the filesystem allows) so workers
    // can write at offsets; existing saved segments stay put.
    {
        let file = tokio::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .open(tmp)
            .await
            .map_err(|e| YtError::Other(e.to_string()))?;
        file.set_len(state.total).await.map_err(|e| YtError::Other(e.to_string()))?;
    }
    write_segments(sidecar, &state);
    let pending: VecDeque<usize> = (0..state.count()).filter(|i| !state.done[*i]).collect();
    let done0 = state.done_bytes();
    let total = state.total;
    progress(done0, total, 0);
    let shared = Arc::new(SegmentShared {
        pending: Mutex::new(pending),
        counted: AtomicU64::new(done0),
        first_error: Mutex::new(None),
        reporter: Reporter::new(Arc::clone(progress), total, done0),
        sidecar: sidecar.to_path_buf(),
        state: Mutex::new(std::mem::replace(
            &mut state,
            SegmentState { total: 0, segment: SEGMENT_BYTES, done: Vec::new() },
        )),
    });
    let mut workers = Vec::new();
    for _ in 0..SEGMENT_WORKERS {
        let http = http.clone();
        let url = url.to_owned();
        let tmp = tmp.to_path_buf();
        let control = Arc::clone(control);
        let shared = Arc::clone(&shared);
        workers.push(tokio::spawn(async move {
            loop {
                if shared.failed() || control.state() != DL_RUN {
                    return;
                }
                let next = shared.pending.lock().ok().and_then(|mut q| q.pop_front());
                let Some(i) = next else { return };
                if let Err(e) = fetch_segment(&http, &url, &tmp, i, &control, &shared).await {
                    shared.fail(e);
                    return;
                }
            }
        }));
    }
    for w in workers {
        let _ = w.await;
    }
    let s = control.state();
    if s != DL_RUN {
        return Err(control_error(s));
    }
    if let Some(e) = shared.first_error.lock().ok().and_then(|mut g| g.take()) {
        return Err(e);
    }
    let done_all = shared.state.lock().map(|st| st.all_done()).unwrap_or(false);
    if !done_all {
        return Err(YtError::Network("segments incomplete".into()));
    }
    tokio::fs::rename(tmp, path).await.map_err(|e| YtError::Other(e.to_string()))?;
    let _ = tokio::fs::remove_file(sidecar).await;
    progress(total, total, 0);
    Ok(total)
}

/// Fetches one segment with retry/backoff. Bytes counted toward
/// progress are uncounted again if the attempt fails, so the bar
/// never claims bytes a resume would refetch.
async fn fetch_segment(
    http: &reqwest::Client,
    url: &str,
    tmp: &Path,
    index: usize,
    control: &Control,
    shared: &SegmentShared,
) -> Result<(), YtError> {
    let (start, len) = {
        let st = shared.state.lock().map_err(|_| YtError::Other("segment state unavailable".into()))?;
        (index as u64 * st.segment, st.seg_len(index))
    };
    let end = start + len - 1;
    let mut attempt = 0u32;
    loop {
        attempt += 1;
        match fetch_segment_once(http, url, tmp, start, end, len, control, shared).await {
            Ok(()) => {
                if let Ok(mut st) = shared.state.lock() {
                    st.done[index] = true;
                    write_segments(&shared.sidecar, &st);
                }
                shared.reporter.report(shared.counted.load(Ordering::Relaxed), false);
                return Ok(());
            }
            Err(e) => {
                if is_pause_error(&e) || is_cancel_error(&e) {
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

async fn fetch_segment_once(
    http: &reqwest::Client,
    url: &str,
    tmp: &Path,
    start: u64,
    end: u64,
    len: u64,
    control: &Control,
    shared: &SegmentShared,
) -> Result<(), YtError> {
    let s = control.state();
    if s != DL_RUN {
        return Err(control_error(s));
    }
    let resp = media_request(http, url)
        .header("Range", format!("bytes={start}-{end}"))
        .send()
        .await
        .map_err(|e| YtError::Network(e.without_url().to_string()))?;
    let status = resp.status().as_u16();
    if status == 403 || status == 410 {
        return Err(YtError::StreamExpired);
    }
    if status != 206 {
        if resp.status().is_success() {
            return Err(YtError::Other("range unsupported".into()));
        }
        return Err(YtError::Http(status, String::new()));
    }
    let range_start = resp
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(parse_content_range)
        .map(|(s, _)| s);
    if range_start != Some(start) {
        return Err(YtError::Network("segment range mismatch".into()));
    }
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .open(tmp)
        .await
        .map_err(|e| YtError::Other(e.to_string()))?;
    file.seek(std::io::SeekFrom::Start(start))
        .await
        .map_err(|e| YtError::Other(e.to_string()))?;
    let mut written: u64 = 0;
    let mut resp = resp;
    let result = async {
        loop {
            let s = control.state();
            if s != DL_RUN {
                return Err(control_error(s));
            }
            match resp.chunk().await {
                Ok(Some(chunk)) => {
                    let take = chunk.len().min((len - written.min(len)) as usize);
                    if take > 0 {
                        file.write_all(&chunk[..take])
                            .await
                            .map_err(|e| YtError::Other(e.to_string()))?;
                        written += take as u64;
                        let counted = shared.counted.fetch_add(take as u64, Ordering::Relaxed) + take as u64;
                        shared.reporter.report(counted, false);
                    }
                    if written >= len {
                        return Ok(());
                    }
                }
                Ok(None) => {
                    return if written == len {
                        Ok(())
                    } else {
                        Err(YtError::Network("segment body short".into()))
                    };
                }
                Err(e) => return Err(YtError::Network(e.without_url().to_string())),
            }
        }
    }
    .await;
    drop(file);
    if result.is_err() && written > 0 {
        shared.counted.fetch_sub(written, Ordering::Relaxed);
    }
    result
}

/// Saves the chosen subtitle track as `{id}.sub.vtt`. Best-effort:
/// a missing/broken track never fails the download (AniFam's rule).
pub fn vtt_to_srt(vtt: &str) -> String {
    let mut out = String::new(); let mut n = 0;
    for block in vtt.replace("\\r\\n", "\\n").split("\\n\\n") {
        let mut lines = block.lines().filter(|l| !l.trim().is_empty() && *l != "WEBVTT");
        let Some(first) = lines.next() else { continue };
        let timing = if first.contains("-->") { first.to_owned() } else { match lines.next() { Some(t) if t.contains("-->") => t.to_owned(), _ => continue } };
        let text: Vec<&str> = lines.collect();
        if text.is_empty() { continue; }
        n += 1;
        out.push_str(&format!("{n}\\n{}\\n{}\\n\\n", timing.replace('.', ","), text.join("\\n")));
    }
    out
}
async fn download_subtitle(http: &reqwest::Client, dir: &Path, id: &str, sub: &SubtitleChoice) {
    download_subtitle_format(http, dir, id, sub, "vtt", true).await;
}
async fn download_subtitle_format(http: &reqwest::Client, dir: &Path, id: &str, sub: &SubtitleChoice, format: &str, primary: bool) {
    if sub.url.is_empty() { return; }
    let ext = if format == "srt" { "srt" } else { "vtt" };
    let dest = if primary { dir.join(format!("{id}.sub.{ext}")) } else { dir.join(format!("{id}.sub.{}.{ext}", sub.language_code)) };
    if let Ok(resp) = http.get(&sub.url).send().await {
        if resp.status().is_success() {
            if let Ok(bytes) = resp.bytes().await {
                if String::from_utf8_lossy(&bytes[..bytes.len().min(200)]).contains("WEBVTT") {
                    let data: Vec<u8> = if ext == "srt" { vtt_to_srt(&String::from_utf8_lossy(&bytes)).into_bytes() } else { bytes.to_vec() };
                    let tmp = dir.join(format!("{id}.sub.part"));
                    if tokio::fs::write(&tmp, &data).await.is_ok() {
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
    progress: impl Fn(DownloadProgress) + Send + Sync + 'static,
) -> Result<PathBuf, YtError> {
    let ctl = Arc::new(Control::Atomic(control));
    let progress: Arc<dyn Fn(DownloadProgress) + Send + Sync> = Arc::new(progress);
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
    progress: impl Fn(u64, u64) + Send + Sync + 'static,
) -> Result<PathBuf, YtError> {
    let ctl = Arc::new(Control::Flag(cancel));
    let wrapped: Arc<dyn Fn(DownloadProgress) + Send + Sync> =
        Arc::new(move |p: DownloadProgress| progress(p.done, p.total));
    download_video_inner(http, video_id, stream, meta, dir, &ctl, DownloadOptions::default(), &wrapped).await
}

async fn download_video_inner(
    http: &reqwest::Client,
    video_id: &str,
    stream: &StreamChoice,
    meta: DownloadMeta,
    dir: &Path,
    control: &Arc<Control>,
    options: DownloadOptions,
    progress: &Arc<dyn Fn(DownloadProgress) + Send + Sync>,
) -> Result<PathBuf, YtError> {
    tokio::fs::create_dir_all(dir).await.map_err(|e| YtError::Other(e.to_string()))?;
    let video_path = dir.join(format!("{video_id}.video.mp4"));
    let audio_mime = stream.audio_mime.clone().unwrap_or_default();
    let audio_path = audio_path_for(dir, video_id, &audio_mime);
    let mut meta = DownloadMeta { id: video_id.to_owned(), ..meta };
    meta.audio_only = options.audio_only;
    // The stream is the truth for which rendition actually landed
    // (a vanished pick falls back in the resolver); persist that,
    // so resume/list never claim a bitrate the file is not.
    if stream.audio_url.is_some() {
        meta.audio_itag = stream.audio_itag.unwrap_or(meta.audio_itag);
        meta.audio_bitrate = stream.audio_bitrate.unwrap_or(meta.audio_bitrate);
        if !audio_mime.is_empty() {
            meta.audio_mime = audio_mime;
        }
        if let Some(track) = &stream.audio_track_id {
            meta.audio_track_id = track.clone();
        }
    }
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
    file_len(&dir.join(format!("{id}.video.mp4")))
        + part_saved_bytes(&dir.join(format!("{id}.video.part")))
        + file_len(&dir.join(format!("{id}.audio.m4a")))
        + file_len(&dir.join(format!("{id}.audio.webm")))
        + part_saved_bytes(&dir.join(format!("{id}.audio.part")))
}

async fn run_transfer(
    http: &reqwest::Client,
    video_id: &str,
    stream: &StreamChoice,
    meta: &mut DownloadMeta,
    dir: &Path,
    control: &Arc<Control>,
    options: &DownloadOptions,
    progress: &Arc<dyn Fn(DownloadProgress) + Send + Sync>,
    video_path: &Path,
    audio_path: &Path,
) -> Result<PathBuf, YtError> {
    if options.save_thumbnail && !meta.thumbnail_url.is_empty() {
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

    // (url, dest, known total) per file, in transfer order. The
    // chosen audio rendition declares its size, so progress starts
    // honest instead of growing when the audio total lands.
    let audio_known = stream
        .audio_options
        .iter()
        .find(|o| Some(o.itag) == stream.audio_itag)
        .and_then(|o| o.content_length)
        .unwrap_or(0);
    let mut files: Vec<(String, PathBuf, u64)> = Vec::new();
    if options.audio_only {
        files.push((audio_only_target(stream)?, audio_path.to_path_buf(), audio_known));
        meta.audio = true;
    } else {
        let (video_url, audio_url) = download_targets(stream)?;
        meta.audio = audio_url.is_some();
        files.push((video_url, video_path.to_path_buf(), stream.content_length.unwrap_or(0)));
        if let Some(au) = audio_url {
            files.push((au, audio_path.to_path_buf(), audio_known));
        }
    }
    if !options.resume {
        // A fresh pick (quality/bitrate/track changed) must not
        // append to a partial of the old rendition: same `.part`
        // name, different bytes. Resume keeps them, fresh clears.
        for (_, dest, _) in &files {
            let part = dest.with_extension("part");
            let _ = tokio::fs::remove_file(&part).await;
            let _ = tokio::fs::remove_file(segments_path(&part)).await;
        }
    }

    // Video and audio transfer in parallel (the video as Range
    // segments, the audio chunked); progress aggregates both.
    // A failure in one file lets the other finish, so a resume
    // only refetches what is actually missing.
    let agg = Arc::new(Mutex::new(
        files.iter().map(|f| (0u64, f.2, 0u64)).collect::<Vec<(u64, u64, u64)>>(),
    ));
    let progress_arc: Arc<dyn Fn(DownloadProgress) + Send + Sync> = Arc::clone(progress);
    let video_id_owned = video_id.to_owned();
    let mut handles = Vec::new();
    for (i, (url, dest, known)) in files.into_iter().enumerate() {
        if options.resume && dest.exists() {
            // Finished in an earlier run: never refetched.
            let size = tokio::fs::metadata(&dest).await.map(|m| m.len()).unwrap_or(0);
            if let Ok(mut g) = agg.lock() {
                g[i] = (size, size.max(known), 0);
            }
            continue;
        }
        let agg2 = Arc::clone(&agg);
        let progress2 = Arc::clone(&progress_arc);
        let vid = video_id_owned.clone();
        let report: FileProgress = Arc::new(move |done: u64, total: u64, speed: u64| {
            let (all_done, all_total, all_speed) = {
                let Ok(mut g) = agg2.lock() else { return };
                g[i] = (done, if total > 0 { total } else { known }, speed);
                (
                    g.iter().map(|f| f.0).sum::<u64>(),
                    g.iter().map(|f| f.1).sum::<u64>(),
                    g.iter().map(|f| f.2).sum::<u64>(),
                )
            };
            progress2(DownloadProgress {
                video_id: vid.clone(),
                done: all_done,
                total: all_total.max(all_done),
                speed_bps: all_speed,
                state: "downloading".into(),
                queue_pos: 0,
            });
        });
        let http2 = http.clone();
        let control2 = Arc::clone(control);
        handles.push(tokio::spawn(async move {
            download_file(http2, url, dest, control2, report, known).await
        }));
    }
    let mut first_error: Option<YtError> = None;
    for h in handles {
        match h.await {
            Ok(Ok(_)) => {}
            Ok(Err(e)) => {
                let replace = match &first_error {
                    None => true,
                    Some(prev) => {
                        (is_pause_error(&e) || is_cancel_error(&e))
                            && !(is_pause_error(prev) || is_cancel_error(prev))
                    }
                };
                if replace {
                    first_error = Some(e);
                }
            }
            Err(join_err) => {
                if first_error.is_none() {
                    first_error = Some(YtError::Other(format!("download task failed: {join_err}")));
                }
            }
        }
    }
    let (all_done, all_total) = agg
        .lock()
        .map(|g| (g.iter().map(|f| f.0).sum::<u64>(), g.iter().map(|f| f.1).sum::<u64>()))
        .unwrap_or((0, 0));
    meta.done_bytes = all_done;
    meta.total_bytes = all_total.max(all_done);
    if let Some(e) = first_error {
        return Err(e);
    }
    let base_done = all_done;

    if options.audio_only {
        // Replacing a video download with audio-only must not leave
        // the old video listed as current.
        let _ = tokio::fs::remove_file(video_path).await;
    }
    // The other audio container is stale once this one landed
    // (AAC <-> Opus re-download), and both are stale with no audio.
    for ext in ["m4a", "webm"] {
        let candidate = dir.join(format!("{video_id}.audio.{ext}"));
        if !meta.audio || candidate != audio_path {
            let _ = tokio::fs::remove_file(candidate).await;
        }
    }
    if options.subtitles.is_empty() {
        if let Some(sub) = &options.subtitle {
            download_subtitle_format(http, dir, video_id, sub, &options.subtitle_format, true).await;
        }
    } else {
        for (i, sub) in options.subtitles.iter().enumerate() {
            download_subtitle_format(http, dir, video_id, sub, &options.subtitle_format, i == 0).await;
        }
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
        let audio = existing_audio_path(dir, id, &meta.audio_mime);
        let thumb = dir.join(format!("{id}.thumb.jpg"));
        let sub = dir.join(format!("{id}.sub.vtt"));
        let video_part = dir.join(format!("{id}.video.part"));
        let audio_part = dir.join(format!("{id}.audio.part"));
        let main_exists = if meta.audio_only { audio.exists() } else { video.exists() };
        let complete = main_exists
            && !matches!(meta.state.as_str(), "paused" | "error" | "downloading" | "queued");
        let done = file_len(&video)
            + file_len(&audio)
            + if complete { 0 } else { part_saved_bytes(&video_part) + part_saved_bytes(&audio_part) };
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
            subtitle_path: {
                let srt = dir.join(format!("{id}.sub.srt"));
                if sub.exists() { Some(sub.to_string_lossy().into_owned()) }
                else if srt.exists() { Some(srt.to_string_lossy().into_owned()) } else { None }
            },
            subtitle_paths: {
                let mut paths = Vec::new();
                for ext in ["vtt", "srt"] {
                    let p = dir.join(format!("{id}.sub.{ext}"));
                    if p.exists() { paths.push(p.to_string_lossy().into_owned()); }
                    for lang in &meta.subtitle_langs {
                        let p = dir.join(format!("{id}.sub.{lang}.{ext}"));
                        if p.exists() { paths.push(p.to_string_lossy().into_owned()); }
                    }
                }
                paths
            },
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
            audio_itag: meta.audio_itag,
            audio_bitrate: meta.audio_bitrate,
            audio_mime: meta.audio_mime.clone(),
            audio_track_id: meta.audio_track_id.clone(),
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
    for ext in ["video.part", "audio.part", "sub.part", "sub.vtt", "sub.srt", "video.segments.json", "audio.segments.json"] {
        let _ = std::fs::remove_file(dir.join(format!("{id}.{ext}")));
    }
    let video = dir.join(format!("{id}.video.mp4"));
    let meta = load_meta(dir, id);
    let audio = existing_audio_path(dir, id, meta.as_ref().map(|m| m.audio_mime.as_str()).unwrap_or_default());
    let has_complete = match &meta {
        Some(m) if m.audio_only => audio.exists(),
        Some(_) => video.exists(),
        None => video.exists(),
    };
    if has_complete {
        if let Some(mut m) = meta {
            m.state = "complete".into();
            m.error = String::new();
            m.done_bytes = file_len(&video)
                + file_len(&dir.join(format!("{id}.audio.m4a")))
                + file_len(&dir.join(format!("{id}.audio.webm")));
            m.total_bytes = m.done_bytes;
            write_meta(dir, &m);
        }
    } else {
        for ext in ["json", "thumb.jpg", "sub.vtt", "sub.srt"] {
            let _ = std::fs::remove_file(dir.join(format!("{id}.{ext}")));
        }
    }
}

/// Removes a download's files (media, meta, thumb, subtitle, partials).
pub fn remove_download(dir: &Path, id: &str) -> Result<(), YtError> {
    for ext in ["video.mp4", "audio.m4a", "audio.webm", "json", "thumb.jpg", "sub.vtt", "sub.srt", "video.part", "audio.part", "sub.part", "video.segments.json", "audio.segments.json"] {
        let p = dir.join(format!("{id}.{ext}"));
        if p.exists() {
            std::fs::remove_file(&p).map_err(|e| YtError::Other(e.to_string()))?;
        }
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        let prefix = format!("{id}.sub.");
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with(&prefix) && (name.ends_with(".vtt") || name.ends_with(".srt")) {
                let _ = std::fs::remove_file(entry.path());
            }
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
                    let range_spec = range.to_lowercase();
                    let range_spec = range_spec.strip_prefix("range: bytes=").unwrap_or("");
                    let mut parts = range_spec.splitn(2, '-');
                    let offset: usize = parts.next().and_then(|r| r.parse().ok()).unwrap_or(0);
                    let range_end: usize = parts
                        .next()
                        .and_then(|r| r.parse().ok())
                        .unwrap_or_else(|| body.len().saturating_sub(1));
                    if !range.is_empty() && offset < body.len() {
                        let end = range_end.min(body.len() - 1);
                        let slice = &body[offset..=end];
                        let head = format!(
                            "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nConnection: close\r\n\r\n",
                            slice.len(), offset, end, body.len()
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
        // Opus pick: the file must be .webm, never Opus-in-.m4a.
        std::fs::write(dir.join("a1.audio.m4a"), b"old-aac").unwrap();
        let stream = StreamChoice {
            kind: "dash_pair".into(),
            url: format!("{base}/video"),
            audio_url: Some(format!("{base}/audio")),
            audio_itag: Some(251),
            audio_bitrate: Some(136_544),
            audio_mime: Some("audio/webm; codecs=\"opus\"".into()),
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
            ..Default::default()
        };
        let path = download_video_ex(&http, "a1", &stream, DownloadMeta { title: "A".into(), ..Default::default() }, &dir, control, opts, |_| {})
            .await.unwrap();
        assert!(path.ends_with("a1.audio.webm"));
        assert!(!dir.join("a1.audio.m4a").exists(), "stale AAC container removed");
        assert!(!dir.join("a1.video.mp4").exists(), "audio-only saves no video file");
        assert!(dir.join("a1.sub.vtt").exists(), "subtitle saved beside it");
        let listed = list_all_downloads(&dir);
        assert_eq!(listed.len(), 1);
        assert!(listed[0].complete && listed[0].audio_only);
        assert_eq!(listed[0].audio_itag, 251);
        assert_eq!(listed[0].audio_bitrate, 136_544);
        assert!(listed[0].path.ends_with("a1.audio.webm"));
        assert!(listed[0].subtitle_path.is_some());
        assert_eq!(listed[0].subtitle_lang, "en");
        remove_download(&dir, "a1").unwrap();
        assert!(!dir.join("a1.audio.webm").exists());
        assert!(!dir.join("a1.sub.vtt").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn large_file_downloads_in_parallel_segments() {
        // 10 MiB known-size file: probe + 4 MiB Range segments,
        // byte-identical, no .part / bitmap left behind.
        let body: Vec<u8> = (0..10 * 1024 * 1024u32).map(|i| (i % 251) as u8).collect();
        let (base, seen) = range_server(vec![("/video", body.clone())], Arc::new(Mutex::new(vec![]))).await;
        let dir = temp_dir("segments");
        let http = reqwest::Client::new();
        let stream = StreamChoice {
            kind: "progressive".into(),
            url: format!("{base}/video"),
            content_length: Some(body.len() as u64),
            ..Default::default()
        };
        let control = Arc::new(AtomicU8::new(DL_RUN));
        let path = download_video_ex(&http, "s1", &stream, DownloadMeta::default(), &dir, control, DownloadOptions::default(), |_| {})
            .await.unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), body, "segmented file must be byte-identical");
        assert!(!dir.join("s1.video.part").exists());
        assert!(!dir.join("s1.video.segments.json").exists());
        let reqs = seen.lock().unwrap().clone();
        let ranges: Vec<&String> = reqs.iter().filter(|r| r.to_lowercase().contains("range:")).collect();
        assert!(ranges.len() >= 4, "probe + 3 segments expected: {reqs:?}");
        assert!(ranges.iter().any(|r| r.contains("bytes=4194304-8388607")), "second segment range: {reqs:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn segmented_resume_fetches_only_missing_segments() {
        // Bitmap says segments 0 and 2 of 3 are saved; resume must
        // request only segment 1 and list the saved bytes from the
        // bitmap, not the preallocated file length.
        let body: Vec<u8> = (0..10 * 1024 * 1024u32).map(|i| (i % 251) as u8).collect();
        let (base, seen) = range_server(vec![("/video", body.clone())], Arc::new(Mutex::new(vec![]))).await;
        let dir = temp_dir("segresume");
        let mut part = vec![0u8; body.len()];
        part[..4 * 1024 * 1024].copy_from_slice(&body[..4 * 1024 * 1024]);
        part[8 * 1024 * 1024..].copy_from_slice(&body[8 * 1024 * 1024..]);
        std::fs::write(dir.join("s2.video.part"), &part).unwrap();
        std::fs::write(
            dir.join("s2.video.segments.json"),
            serde_json::to_vec(&SegmentState {
                total: body.len() as u64,
                segment: SEGMENT_BYTES,
                done: vec![true, false, true],
            }).unwrap(),
        ).unwrap();
        write_meta(&dir, &DownloadMeta {
            id: "s2".into(), title: "S".into(), state: "paused".into(),
            done_bytes: 6 * 1024 * 1024, total_bytes: body.len() as u64, ..Default::default()
        });
        let listed = list_all_downloads(&dir);
        assert_eq!(listed[0].bytes, 6 * 1024 * 1024, "bitmap bytes, not preallocated length");
        let http = reqwest::Client::new();
        let stream = StreamChoice {
            kind: "progressive".into(),
            url: format!("{base}/video"),
            content_length: Some(body.len() as u64),
            ..Default::default()
        };
        let control = Arc::new(AtomicU8::new(DL_RUN));
        let opts = DownloadOptions { resume: true, ..Default::default() };
        let path = download_video_ex(&http, "s2", &stream, DownloadMeta::default(), &dir, control, opts, |_| {})
            .await.unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), body);
        let reqs = seen.lock().unwrap().clone();
        assert_eq!(reqs.len(), 1, "only the missing segment is fetched: {reqs:?}");
        assert!(reqs[0].contains("bytes=4194304-8388607"), "{reqs:?}");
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
