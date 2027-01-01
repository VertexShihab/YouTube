//! Loopback media proxy for video playback in the renderer.
//!
//! The renderer can't set the `User-Agent`/`Origin` googlevideo expects, so it
//! plays `http://127.0.0.1:<port>/media?u=<encoded url>&ua=<id>` and this proxy
//! forwards the request with the right headers, supports `Range`/`206`/`HEAD`/
//! `OPTIONS`, streams the body in chunks, and turns an upstream 403/410 (expired
//! signed URL) into `410` with body `{"yt_error":"stream_expired"}` so the
//! renderer knows to re-resolve.
//!
//! Also serves rewritten HLS via `/hls?u=<master playlist url>&ua=<id>`: every
//! URI in the master playlist is rewritten to go through `/media`.
//!
//! Connections are reused on both sides: one shared reqwest client pools
//! upstream (googlevideo) connections across requests instead of a fresh
//! client — and a fresh TLS handshake — per range request, and the loopback
//! side honours HTTP/1.1 keep-alive so the renderer's sequential range
//! requests share one socket. A response whose length isn't known up front
//! (no upstream `Content-Length`) still closes, since its end can't be
//! delimited for a next request.
//!
//! Upstream ranges are capped at [`UPSTREAM_RANGE_CHUNK`]: googlevideo
//! throttles long/open-ended ranges (the `Range: bytes=0-` a media element
//! sends first) after the first chunk, so one open-ended request crawls
//! while a sequence of bounded ranges stays at full speed (the same reason
//! yt-dlp has `--http-chunk-size`). The renderer is answered a `206` for
//! exactly the capped span and asks for the next span itself. Requests
//! without a `Range` (HLS segments via hls.js) pass through untouched.
//!
//! The span adapts down (8 MB → 1 MB → 256 KB) per stream id: some networks'
//! googlevideo range-limit the VISIONOS URLs it hands out and answer a capped
//! 8 MB span with 403 while a 1 MB span is served (the Android phone log:
//! `range=bytes=0-` → upstream 403, `range=bytes=0-1048575` → 206). When a
//! capped span is refused, the same URL is asked again for a smaller span
//! and the smaller size is kept for the rest of the session — for that id
//! only, so an audio URL stepping down does not shrink the video URL's spans.
//!
//! An upstream 403/410 on an uncapped (or minimum-span) request also
//! invalidates the cached stream resolution that minted the URL, so the
//! renderer's re-resolve gets fresh URLs instead of the same dead ones
//! from the stream cache. When the refused request started past offset 0 the
//! URL is range-limited (not expired): the player is told
//! (`note_range_limited_url`) so the re-resolve can pick another client's
//! streams instead of minting another limited visionOS URL.
//!
//! With a cache directory ([`MediaProxy::start_with_cache`]) capped `206`
//! spans that were written to the client in full are kept on disk
//! (NewPipe's SimpleCache idea, span files instead of ExoPlayer's cache):
//! a later `Range` starting inside a cached span — a seek back, a replay,
//! a quality switch back — is answered from disk before any upstream
//! request, so it costs no network and cannot hit an expired URL. The
//! cache key is a hash of the stream's stable identity (`id` + `itag` +
//! `clen` from the googlevideo URL), never the signed URL itself, which
//! is not stored anywhere. HEAD, range-less and HLS requests bypass it.

use std::collections::HashMap;
use std::io::Write as _;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::youtube::error::YtError;

/// Optional sink the app installs so proxy events land in its
/// diagnostics log (the exported "Log tail"). Only the request id
/// (video/audio/hls), method, client range and upstream status or
/// error text pass through — never a target URL or header.
static DIAG_SINK: std::sync::OnceLock<Box<dyn Fn(&str) + Send + Sync>> = std::sync::OnceLock::new();

/// Installs the diagnostics sink once (later calls are ignored).
pub fn set_diag_sink(sink: impl Fn(&str) + Send + Sync + 'static) {
    let _ = DIAG_SINK.set(Box::new(sink));
}

fn diag(message: &str) {
    if let Some(sink) = DIAG_SINK.get() {
        sink(message);
    }
}

/// A target registered for playback: URL + headers to send to it.
#[derive(Clone, Debug, PartialEq)]
pub struct ProxyTarget {
    pub url: String,
    pub user_agent: String,
    pub referer: Option<String>,
}

/// Where the proxy listens and which targets were registered.
pub struct MediaProxy {
    addr: SocketAddr,
    targets: Arc<Mutex<HashMap<String, ProxyTarget>>>,
    /// Current upstream range span per stream id (see module docs): a
    /// stream starts at [`UPSTREAM_RANGE_CHUNK`] and shrinks when an
    /// upstream refuses a capped span with 403/410. Per id, so a
    /// range-limited audio URL does not shrink the video URL's spans too.
    /// Shared with the accept loop.
    chunks: Arc<Mutex<HashMap<String, u64>>>,
    /// The one upstream client for every connection this proxy serves.
    /// Cloning it shares the connection pool, so googlevideo connections
    /// (and their TLS sessions) are reused across range requests. The
    /// accept loop holds its own clone; this field keeps the pool's owner
    /// named on the proxy itself.
    #[allow(dead_code)]
    http: reqwest::Client,
    /// The disk playback cache, when started with a cache directory.
    /// Shared with the accept loop; `None` = no caching (tests, and the
    /// fallback when the cache directory cannot be created).
    cache: Option<Arc<DiskCache>>,
}

impl MediaProxy {
    /// Starts the proxy on a random loopback port (`127.0.0.1:0`), with
    /// no disk playback cache.
    pub fn start() -> std::io::Result<MediaProxy> {
        Self::start_inner(None)
    }

    /// Starts the proxy with the disk playback cache rooted at `dir`
    /// (created if needed). A directory that cannot be created degrades
    /// to no cache instead of failing playback.
    pub fn start_with_cache(dir: PathBuf) -> std::io::Result<MediaProxy> {
        Self::start_inner(Some(dir))
    }

    /// Turns the disk playback cache on or off live: disabled means no
    /// cache reads and no cache writes (files already on disk stay until
    /// cleared or evicted). No-op without a cache directory.
    pub fn set_cache_enabled(&self, enabled: bool) {
        if let Some(cache) = &self.cache {
            cache.enabled.store(enabled, Ordering::SeqCst);
        }
    }

    /// Whether the disk playback cache is present and enabled.
    pub fn cache_enabled(&self) -> bool {
        self.cache.as_ref().is_some_and(|c| c.enabled())
    }

    /// The accept loop runs on a private tokio runtime of its own, so
    /// this works whether or not the caller is inside a tokio runtime
    /// (tests call it from plain `#[test]` functions, Tauri calls it from `main`).
    fn start_inner(cache_dir: Option<PathBuf>) -> std::io::Result<MediaProxy> {
        let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        let addr = listener.local_addr()?;
        listener.set_nonblocking(true)?;
        let targets: Arc<Mutex<HashMap<String, ProxyTarget>>> = Arc::new(Mutex::new(HashMap::new()));
        let targets_for_loop = Arc::clone(&targets);
        let chunks: Arc<Mutex<HashMap<String, u64>>> = Arc::new(Mutex::new(HashMap::new()));
        let chunks_for_loop = Arc::clone(&chunks);
        let cache = cache_dir.and_then(DiskCache::new);
        let cache_for_loop = cache.clone();
        let http = http_client();
        let http_for_loop = http.clone();
        // Two workers: video + audio streams (TLS + copy) should not
        // serialise on one thread on a low-end PC.
        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build()?;
        std::thread::Builder::new().name("yt-proxy".into()).spawn(move || {
            rt.block_on(async move {
                let listener = TcpListener::from_std(listener).expect("loopback listener");
                loop {
                    let Ok((sock, _)) = listener.accept().await else { continue };
                    let _ = sock.set_nodelay(true);
                    let targets = Arc::clone(&targets_for_loop);
                    let http = http_for_loop.clone();
                    let chunks = Arc::clone(&chunks_for_loop);
                    let cache = cache_for_loop.clone();
                    tokio::spawn(async move {
                        let _ = handle(sock, targets, http, chunks, cache).await;
                    });
                }
            });
        })?;
        Ok(MediaProxy { addr, targets, chunks, http, cache })
    }

    /// The base URL, e.g. `http://127.0.0.1:53112`.
    pub fn base_url(&self) -> String {
        format!("http://{}", self.addr)
    }

    /// Registers a target under `id` (e.g. `"video"`, `"audio"`, `"hls"`).
    pub fn register(&self, id: &str, target: ProxyTarget) {
        if let Ok(mut map) = self.targets.lock() {
            map.insert(id.to_owned(), target);
        }
    }

    /// Removes a target.
    pub fn unregister(&self, id: &str) {
        if let Ok(mut map) = self.targets.lock() {
            map.remove(id);
        }
    }

    /// The proxy URL for a registered target: `{base}/media?u=<encoded url>&ua=<id>`.
    pub fn media_url_for(&self, id: &str, target: &ProxyTarget) -> String {
        format!("{}/media?u={}&ua={}", self.base_url(), url_encode(&target.url), url_encode(id))
    }

    /// The HLS proxy URL for a registered target: `{base}/hls?u=<encoded url>&ua=<id>`.
    pub fn hls_url_for(&self, id: &str, target: &ProxyTarget) -> String {
        format!("{}/hls?u={}&ua={}", self.base_url(), url_encode(&target.url), url_encode(id))
    }

    /// Registers a stream choice (video + optional audio, or hls) and returns the
    /// URLs the renderer should use: `(video_url, audio_url, hls_url)`. Streams
    /// are registered under `video`, `audio` and `hls`.
    pub fn register_stream(&self, stream: &crate::youtube::models::StreamChoice) -> (String, Option<String>, Option<String>) {
        let referer = Some("https://www.youtube.com/".to_owned());
        match stream.kind.as_str() {
            "hls" => {
                let t = ProxyTarget { url: stream.url.clone(), user_agent: crate::youtube::clients::VISIONOS_UA.to_owned(), referer };
                self.register("hls", t.clone());
                (self.hls_url_for("hls", &t), None, Some(self.hls_url_for("hls", &t)))
            }
            "dash_pair" => {
                let v = ProxyTarget { url: stream.url.clone(), user_agent: crate::youtube::clients::VISIONOS_UA.to_owned(), referer: referer.clone() };
                self.register("video", v.clone());
                let video_url = self.media_url_for("video", &v);
                let audio_url = stream.audio_url.as_ref().map(|au| {
                    let a = ProxyTarget { url: au.clone(), user_agent: crate::youtube::clients::VISIONOS_UA.to_owned(), referer };
                    self.register("audio", a.clone());
                    self.media_url_for("audio", &a)
                });
                (video_url, audio_url, None)
            }
            _ => {
                let v = ProxyTarget { url: stream.url.clone(), user_agent: crate::youtube::clients::VISIONOS_UA.to_owned(), referer };
                self.register("video", v.clone());
                (self.media_url_for("video", &v), None, None)
            }
        }
    }
}

/// Total disk budget for cached playback spans. Oldest-used spans are
/// evicted after each write until the cache is back under this.
pub const PLAYBACK_CACHE_MAX_BYTES: u64 = 512 * 1024 * 1024;

/// The disk playback cache: `<dir>/<key>/<start>-<end>.bin` span files
/// plus a `meta.txt` (content type + total length) per key directory.
/// Only capped `206` spans written to the client in full land here, via
/// a temp file renamed into place, so a span file on disk is always
/// complete. The signed stream URL is never stored: the key directory
/// name is a hash of the stream's stable identity (see [`cache_key`]).
struct DiskCache {
    dir: PathBuf,
    enabled: AtomicBool,
    hits: AtomicU64,
    misses: AtomicU64,
    tmp_counter: AtomicU64,
}

impl DiskCache {
    /// Opens (creating) the cache directory and sweeps temp files a
    /// crashed run left behind. `None` when the directory cannot be
    /// created — playback continues without a cache.
    fn new(dir: PathBuf) -> Option<Arc<DiskCache>> {
        std::fs::create_dir_all(&dir).ok()?;
        if let Ok(keys) = std::fs::read_dir(&dir) {
            for key in keys.flatten() {
                if let Ok(files) = std::fs::read_dir(key.path()) {
                    for file in files.flatten() {
                        if file.file_name().to_string_lossy().starts_with(".tmp-") {
                            let _ = std::fs::remove_file(file.path());
                        }
                    }
                }
            }
        }
        Some(Arc::new(DiskCache {
            dir,
            enabled: AtomicBool::new(true),
            hits: AtomicU64::new(0),
            misses: AtomicU64::new(0),
            tmp_counter: AtomicU64::new(0),
        }))
    }

    fn enabled(&self) -> bool {
        self.enabled.load(Ordering::SeqCst)
    }

    fn unique_suffix(&self) -> String {
        format!("{}-{}", std::process::id(), self.tmp_counter.fetch_add(1, Ordering::SeqCst))
    }

    /// The cached span containing `start` for `key`, if any, with the
    /// subrange to serve. Touches the span file's mtime (the LRU clock
    /// eviction reads). A span whose file size or meta does not check
    /// out is a miss, never served.
    fn lookup(&self, key: &str, start: u64, chunk: u64, client_end: Option<u64>) -> Option<CacheHit> {
        let key_dir = self.dir.join(key);
        let mut spans: Vec<(u64, u64, PathBuf)> = Vec::new();
        for entry in std::fs::read_dir(&key_dir).ok()?.flatten() {
            if let Some((s, e)) = parse_span_filename(&entry.file_name().to_string_lossy()) {
                spans.push((s, e, entry.path()));
            }
        }
        let (span_start, span_end) = find_cached_span(&spans.iter().map(|(s, e, _)| (*s, *e)).collect::<Vec<_>>(), start)?;
        let path = spans.into_iter().find(|(s, e, _)| *s == span_start && *e == span_end)?.2;
        // A span file is renamed into place only when complete, so its
        // size must match its name exactly; anything else is damage.
        if std::fs::metadata(&path).map(|m| m.len()).ok()? != span_end - span_start + 1 {
            return None;
        }
        let (content_type, total) = read_cache_meta(&key_dir)?;
        if total <= start {
            return None;
        }
        let end = cache_serve_end(span_end.min(total - 1), start, chunk, client_end);
        if end < start {
            return None;
        }
        if let Ok(file) = std::fs::OpenOptions::new().write(true).open(&path) {
            let _ = file.set_modified(SystemTime::now());
        }
        Some(CacheHit { path, span_start, start, end, total, content_type })
    }

    /// Starts teeing a span to a temp file. The meta file is written
    /// first, so a span never appears without it. `None` on any I/O
    /// failure — caching must never break playback.
    fn begin_write(self: &Arc<Self>, key: &str, start: u64, end: u64, total: u64, content_type: &str) -> Option<CacheTemp> {
        let key_dir = self.dir.join(key);
        std::fs::create_dir_all(&key_dir).ok()?;
        let content_type: String = content_type.chars().filter(|c| *c != '\r' && *c != '\n').collect();
        let meta_tmp = key_dir.join(format!(".tmp-meta-{}.tmp", self.unique_suffix()));
        std::fs::write(&meta_tmp, format!("content_type={content_type}\ntotal={total}\n")).ok()?;
        let meta_path = key_dir.join("meta.txt");
        let _ = std::fs::remove_file(&meta_path);
        if std::fs::rename(&meta_tmp, &meta_path).is_err() {
            let _ = std::fs::remove_file(&meta_tmp);
            return None;
        }
        let tmp_path = key_dir.join(format!(".tmp-{start}-{end}-{}.tmp", self.unique_suffix()));
        let file = std::fs::File::create(&tmp_path).ok()?;
        Some(CacheTemp {
            cache: Arc::clone(self),
            tmp_path,
            final_path: key_dir.join(format!("{start}-{end}.bin")),
            file,
        })
    }

    /// Evicts oldest-mtime span files until the cache is under
    /// [`PLAYBACK_CACHE_MAX_BYTES`]. The just-written span (`keep`) is
    /// spared unless it alone exceeds the cap.
    fn evict(&self, keep: &Path) {
        let mut entries: Vec<EvictEntry> = Vec::new();
        if let Ok(keys) = std::fs::read_dir(&self.dir) {
            for key in keys.flatten() {
                if let Ok(files) = std::fs::read_dir(key.path()) {
                    for file in files.flatten() {
                        if parse_span_filename(&file.file_name().to_string_lossy()).is_none() {
                            continue;
                        }
                        if let Ok(meta) = file.metadata() {
                            entries.push(EvictEntry {
                                path: file.path(),
                                size: meta.len(),
                                modified: meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                            });
                        }
                    }
                }
            }
        }
        for path in eviction_plan(&entries, PLAYBACK_CACHE_MAX_BYTES, keep) {
            let _ = std::fs::remove_file(&path);
            // A key directory with no spans left holds only a stale
            // meta; drop it so dead streams do not accumulate.
            if let Some(key_dir) = path.parent() {
                let has_span = std::fs::read_dir(key_dir)
                    .map(|files| files.flatten().any(|f| parse_span_filename(&f.file_name().to_string_lossy()).is_some()))
                    .unwrap_or(false);
                if !has_span {
                    let _ = std::fs::remove_dir_all(key_dir);
                }
            }
        }
    }
}

/// One cache hit: serve `path[start - span_start ..= end - span_start]`
/// as `206 bytes start-end/total`.
struct CacheHit {
    path: PathBuf,
    span_start: u64,
    start: u64,
    end: u64,
    total: u64,
    content_type: String,
}

/// A span being teed to disk. [`CacheTemp::finish`] renames it into
/// place (complete span) and evicts; [`CacheTemp::abort`] deletes it.
struct CacheTemp {
    cache: Arc<DiskCache>,
    tmp_path: PathBuf,
    final_path: PathBuf,
    file: std::fs::File,
}

impl CacheTemp {
    fn finish(self) {
        let CacheTemp { cache, tmp_path, final_path, file } = self;
        drop(file);
        // Rename over an existing span of the same range (a re-fetch):
        // Windows rename will not replace, so remove first. Losing a
        // race with a concurrent writer of the same span is fine —
        // the bytes are identical.
        let _ = std::fs::remove_file(&final_path);
        if std::fs::rename(&tmp_path, &final_path).is_ok() {
            cache.evict(&final_path);
        } else {
            let _ = std::fs::remove_file(&tmp_path);
        }
    }

    fn abort(self) {
        let CacheTemp { tmp_path, file, .. } = self;
        drop(file);
        let _ = std::fs::remove_file(&tmp_path);
    }
}

/// What `write_upstream` needs to tee a capped span into the cache.
struct CacheWrite {
    cache: Arc<DiskCache>,
    key: String,
}

/// FNV-1a 64-bit (stable across runs and releases, unlike
/// `DefaultHasher`, whose output may change between Rust versions and
/// would orphan the whole cache on an app update).
fn fnv1a(data: &[u8], mut hash: u64) -> u64 {
    for byte in data {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// The cache key for a stream URL: a 128-bit hash (two FNV passes) of
/// the stream's stable identity. For googlevideo URLs that is the
/// `id` + `itag` + `clen` query params (plus `mime`/`lmt` when
/// present), so a re-resolved URL for the same rendition — new
/// `expire`/`sig`/`ip` — hits the same spans. Without those params the
/// identity is scheme/host/path plus the remaining query with the
/// volatile signing params (`expire`, `sig`, `lsig`, `ei`, `ip`)
/// stripped. The URL itself is never stored.
fn cache_key(url: &str) -> String {
    let identity = match url::Url::parse(url) {
        Ok(parsed) => {
            let mut params: HashMap<String, String> = HashMap::new();
            for (k, v) in parsed.query_pairs() {
                params.entry(k.into_owned()).or_insert_with(|| v.into_owned());
            }
            let get = |name: &str| params.get(name).filter(|v| !v.is_empty());
            match (get("id"), get("itag"), get("clen")) {
                (Some(id), Some(itag), Some(clen)) => format!(
                    "gv|id={id}|itag={itag}|clen={clen}|mime={}|lmt={}",
                    get("mime").map_or("", String::as_str),
                    get("lmt").map_or("", String::as_str)
                ),
                _ => {
                    let mut rest: Vec<(&String, &String)> = params
                        .iter()
                        .filter(|(k, _)| !matches!(k.as_str(), "expire" | "sig" | "lsig" | "ei" | "ip"))
                        .collect();
                    rest.sort();
                    let query = rest.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("&");
                    format!(
                        "{}://{}{}{}?{}",
                        parsed.scheme(),
                        parsed.host_str().unwrap_or_default(),
                        parsed.port().map(|p| format!(":{p}")).unwrap_or_default(),
                        parsed.path(),
                        query
                    )
                }
            }
        }
        Err(_) => format!("raw:{url}"),
    };
    let bytes = identity.as_bytes();
    let first = fnv1a(bytes, 0xcbf2_9ce4_8422_2325);
    let reversed: Vec<u8> = bytes.iter().rev().copied().collect();
    let second = fnv1a(&reversed, 0x8422_2325_cbf2_9ce4);
    format!("{first:016x}{second:016x}")
}

/// Parses a client `Range: bytes=<start>-[<end>]` header. Suffix,
/// multi-range and unparseable headers are `None` (no cache lookup,
/// upstream passes them through as before).
fn parse_client_range(range: Option<&str>) -> Option<(u64, Option<u64>)> {
    let spec = range?.trim().strip_prefix("bytes=")?;
    if spec.contains(',') {
        return None;
    }
    let (start_s, end_s) = spec.split_once('-')?;
    if start_s.trim().is_empty() {
        return None;
    }
    let start: u64 = start_s.trim().parse().ok()?;
    let end = if end_s.trim().is_empty() {
        None
    } else {
        Some(end_s.trim().parse::<u64>().ok()?)
    };
    if end.is_some_and(|e| e < start) {
        return None;
    }
    Some((start, end))
}

/// The cached span containing `start` with the furthest end (the most
/// bytes one answer can cover), if any span contains it.
fn find_cached_span(spans: &[(u64, u64)], start: u64) -> Option<(u64, u64)> {
    spans.iter().copied().filter(|(s, e)| *s <= start && start <= *e).max_by_key(|(_, e)| *e)
}

/// Last byte a cache hit serves: the span's end, at most one adaptive
/// chunk from `start` (the same span size the upstream path would
/// answer, so the renderer's request rhythm is unchanged), and never
/// past a bounded client range's end.
fn cache_serve_end(span_end: u64, start: u64, chunk: u64, client_end: Option<u64>) -> u64 {
    span_end.min(start.saturating_add(chunk.max(1) - 1)).min(client_end.unwrap_or(u64::MAX))
}

/// `<start>-<end>.bin` span file name back to its span.
fn parse_span_filename(name: &str) -> Option<(u64, u64)> {
    let (start, end) = name.strip_suffix(".bin")?.split_once('-')?;
    let start: u64 = start.parse().ok()?;
    let end: u64 = end.parse().ok()?;
    (end >= start).then_some((start, end))
}

/// `(content_type, total)` from a key directory's `meta.txt`.
fn read_cache_meta(key_dir: &Path) -> Option<(String, u64)> {
    let text = std::fs::read_to_string(key_dir.join("meta.txt")).ok()?;
    let mut content_type = "application/octet-stream".to_owned();
    let mut total: Option<u64> = None;
    for line in text.lines() {
        if let Some((k, v)) = line.split_once('=') {
            match k {
                "content_type" if !v.trim().is_empty() => content_type = v.trim().to_owned(),
                "total" => total = v.trim().parse().ok(),
                _ => {}
            }
        }
    }
    Some((content_type, total?))
}

/// One span file as eviction sees it.
struct EvictEntry {
    path: PathBuf,
    size: u64,
    modified: SystemTime,
}

/// Which span files to delete so the total fits `cap`: oldest mtime
/// first, sparing `keep` (the just-written span) unless it alone
/// exceeds the cap.
fn eviction_plan(entries: &[EvictEntry], cap: u64, keep: &Path) -> Vec<PathBuf> {
    let mut total: u64 = entries.iter().map(|e| e.size).sum();
    if total <= cap {
        return Vec::new();
    }
    let mut sorted: Vec<&EvictEntry> = entries.iter().collect();
    sorted.sort_by(|a, b| a.modified.cmp(&b.modified).then_with(|| a.path.cmp(&b.path)));
    let mut plan = Vec::new();
    for entry in sorted {
        if total <= cap {
            break;
        }
        if entry.path == keep {
            continue;
        }
        total -= entry.size;
        plan.push(entry.path.clone());
    }
    if total > cap {
        if let Some(kept) = entries.iter().find(|e| e.path == keep) {
            if kept.size > cap {
                plan.push(keep.to_path_buf());
            }
        }
    }
    plan
}

/// Answers a range request from the disk cache when a cached span
/// contains its start. `Ok(Some(reusable))` when answered,
/// `Ok(None)` on a miss (the caller goes upstream). Counts and diag
/// lines carry hit/miss totals only, never a URL.
async fn serve_cache_hit(
    sock: &mut TcpStream,
    cache: &DiskCache,
    key: &str,
    id: &str,
    start: u64,
    client_end: Option<u64>,
    chunk: u64,
    keep_alive: bool,
) -> std::io::Result<Option<bool>> {
    let Some(hit) = cache.lookup(key, start, chunk, client_end) else {
        let misses = cache.misses.fetch_add(1, Ordering::SeqCst) + 1;
        diag(&format!("media cache miss id={id} hits={} misses={misses}", cache.hits.load(Ordering::SeqCst)));
        return Ok(None);
    };
    // Open and seek before writing the head, so a vanished file is
    // still a clean miss the upstream path can answer.
    let mut file = match tokio::fs::File::open(&hit.path).await {
        Ok(f) => f,
        Err(_) => return Ok(None),
    };
    if file.seek(std::io::SeekFrom::Start(hit.start - hit.span_start)).await.is_err() {
        return Ok(None);
    }
    let hits = cache.hits.fetch_add(1, Ordering::SeqCst) + 1;
    diag(&format!("media cache hit id={id} hits={hits} misses={}", cache.misses.load(Ordering::SeqCst)));
    let len = hit.end - hit.start + 1;
    let connection = if keep_alive { "keep-alive" } else { "close" };
    let head = format!(
        "HTTP/1.1 206 Partial Content\r\n{}Content-Type: {}\r\nContent-Length: {len}\r\nContent-Range: bytes {}-{}/{}\r\nAccept-Ranges: bytes\r\nConnection: {connection}\r\n\r\n",
        CORS,
        hit.content_type.replace(['\r', '\n'], ""),
        hit.start,
        hit.end,
        hit.total
    );
    if sock.write_all(head.as_bytes()).await.is_err() {
        return Ok(Some(false));
    }
    let mut remaining = len;
    let mut buf = vec![0u8; 64 * 1024];
    while remaining > 0 {
        let want = (remaining as usize).min(buf.len());
        match file.read(&mut buf[..want]).await {
            Ok(0) => return Ok(Some(false)),
            Ok(n) => {
                if sock.write_all(&buf[..n]).await.is_err() {
                    return Ok(Some(false));
                }
                remaining -= n as u64;
            }
            Err(_) => return Ok(Some(false)),
        }
    }
    Ok(Some(keep_alive))
}

/// Percent-encodes for a query value.
fn url_encode(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

/// Parses the request line and headers of an HTTP/1.x request from `sock`.
struct Request {
    method: String,
    path: String,
    version: String,
    headers: Vec<(String, String)>,
}

impl Request {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }

    /// Whether this connection may carry another request after the answer:
    /// HTTP/1.1 unless `Connection: close`, HTTP/1.0 only on request.
    fn keep_alive(&self) -> bool {
        let connection = self.header("connection").unwrap_or_default().to_ascii_lowercase();
        if self.version == "HTTP/1.0" {
            connection.contains("keep-alive")
        } else {
            !connection.contains("close")
        }
    }
}

/// Reads one request head from `sock`, starting from bytes a previous read
/// over-fetched into `leftover` (a pipelined next request) and leaving any
/// bytes past this head there for the next call.
async fn read_request(sock: &mut TcpStream, leftover: &mut Vec<u8>) -> Option<Request> {
    let mut buf = std::mem::take(leftover);
    let mut tmp = [0u8; 4096];
    let head_len = loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
        if buf.len() > 64 * 1024 {
            return None;
        }
        let n = sock.read(&mut tmp).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&tmp[..n]);
    };
    *leftover = buf.split_off(head_len);
    let text = String::from_utf8_lossy(&buf);
    let mut lines = text.split("\r\n");
    let first = lines.next()?;
    let mut parts = first.split_whitespace();
    let method = parts.next()?.to_owned();
    let path = parts.next()?.to_owned();
    let version = parts.next().unwrap_or("HTTP/1.1").to_owned();
    let mut headers = Vec::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            headers.push((k.trim().to_owned(), v.trim().to_owned()));
        }
    }
    Some(Request { method, path, version, headers })
}

const CORS: &str = "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Expose-Headers: *\r\nAccess-Control-Allow-Private-Network: true\r\n";

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        410 => "Gone",
        416 => "Range Not Satisfiable",
        502 => "Bad Gateway",
        _ => "OK",
    }
}

/// A complete response with a known length. Returns whether the
/// connection may be reused for another request.
async fn write_simple(sock: &mut TcpStream, status: u16, body: &[u8], content_type: &str, keep_alive: bool) -> std::io::Result<bool> {
    let connection = if keep_alive { "keep-alive" } else { "close" };
    let head = format!("HTTP/1.1 {status} {}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\n{}Connection: {connection}\r\n\r\n", reason(status), body.len(), CORS);
    sock.write_all(head.as_bytes()).await?;
    sock.write_all(body).await?;
    Ok(keep_alive)
}

/// Serves requests on one connection until the client closes it, asks to
/// close, an answer can't be delimited for reuse, or the idle timeout
/// between requests passes.
async fn handle(mut sock: TcpStream, targets: Arc<Mutex<HashMap<String, ProxyTarget>>>, http: reqwest::Client, chunks: Arc<Mutex<HashMap<String, u64>>>, cache: Option<Arc<DiskCache>>) -> std::io::Result<()> {
    let mut leftover: Vec<u8> = Vec::new();
    loop {
        let req = tokio::time::timeout(Duration::from_secs(60), read_request(&mut sock, &mut leftover)).await;
        let Ok(Some(req)) = req else { break };
        let keep_alive = req.keep_alive();
        match handle_one(&mut sock, &targets, &http, &chunks, cache.as_ref(), &req, keep_alive).await {
            Ok(true) if keep_alive => continue,
            _ => break,
        }
    }
    let _ = sock.shutdown().await;
    Ok(())
}

/// Answers one request; `Ok(true)` when the connection may carry another.
async fn handle_one(sock: &mut TcpStream, targets: &Arc<Mutex<HashMap<String, ProxyTarget>>>, http: &reqwest::Client, chunks: &Arc<Mutex<HashMap<String, u64>>>, cache: Option<&Arc<DiskCache>>, req: &Request, keep_alive: bool) -> std::io::Result<bool> {
    if req.method == "OPTIONS" {
        let connection = if keep_alive { "keep-alive" } else { "close" };
        let head = format!("HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n{}Connection: {connection}\r\n\r\n", CORS);
        sock.write_all(head.as_bytes()).await?;
        return Ok(keep_alive);
    }
    if req.method != "GET" && req.method != "HEAD" {
        return write_simple(sock, 400, b"{\"error\":\"bad method\"}", "application/json", keep_alive).await;
    }
    let parsed = url::Url::parse(&format!("http://local{}", req.path)).ok();
    let Some(parsed) = parsed else { return write_simple(sock, 400, b"{\"error\":\"bad url\"}", "application/json", keep_alive).await };
    let q: HashMap<String, String> = parsed.query_pairs().into_owned().collect();
    let Some(raw_target) = q.get("u") else { return write_simple(sock, 400, b"{\"error\":\"missing u\"}", "application/json", keep_alive).await };
    let id = q.get("ua").cloned().unwrap_or_default();

    let registered = targets.lock().ok().and_then(|m| m.get(&id).cloned());
    // The registered stream URL behind this id: for HLS the segment
    // URL in `u` is not the cached master URL, so a segment 403 must
    // invalidate by the registered URL too.
    let registered_url = registered.as_ref().map(|t| t.url.clone());
    let (ua, referer) = match registered {
        Some(t) => (t.user_agent, t.referer.clone()),
        None => (crate::youtube::clients::VISIONOS_UA.to_owned(), Some("https://www.youtube.com/".to_owned())),
    };

    if parsed.path() == "/hls" {
        return serve_hls(sock, http, raw_target, &ua, &id, &req.method, keep_alive).await;
    }
    if parsed.path() != "/media" {
        return write_simple(sock, 404, b"{\"error\":\"not found\"}", "application/json", keep_alive).await;
    }
    let range = req.header("range").map(str::to_owned);
    diag(&format!(
        "media proxy {} id={} range={}",
        req.method,
        if id.is_empty() { "-" } else { id.as_str() },
        range.as_deref().unwrap_or("-")
    ));
    // Bounded upstream ranges (module docs); HEAD probes pass through.
    // When this network's googlevideo refuses a capped span with 403/410
    // (range-limited URL), the same URL is asked again for a smaller
    // span and the smaller size is kept for the rest of the session.
    let target_url = raw_target.as_str();
    let mut chunk_size = chunks
        .lock()
        .ok()
        .and_then(|m| m.get(&id).copied())
        .unwrap_or(UPSTREAM_RANGE_CHUNK)
        .clamp(MIN_RANGE_CHUNK, UPSTREAM_RANGE_CHUNK);
    // Disk playback cache: a GET range starting inside a cached span
    // is answered from disk before any upstream request. HEAD,
    // range-less and HLS-segment (`id == "hls"`) requests never read
    // or write the cache, and a disabled cache is fully bypassed. A
    // hit only serves bytes an earlier capped span fetched OK, so the
    // 403 span-shrink below is untouched on a miss.
    let cache_key = match cache {
        Some(c) if req.method == "GET" && id != "hls" && c.enabled() => Some(cache_key(target_url)),
        _ => None,
    };
    if let (Some(c), Some(key), Some((start, client_end))) = (cache, cache_key.as_deref(), parse_client_range(range.as_deref())) {
        if let Some(reusable) = serve_cache_hit(sock, c, key, &id, start, client_end, chunk_size, keep_alive).await? {
            return Ok(reusable);
        }
    }
    let mut capped: Option<(String, CappedRange)> = None;
    let mut up: Option<Result<Upstream, YtError>> = None;
    for _ in 0..4 {
        let cap = if req.method == "GET" { cap_range_header(range.as_deref(), chunk_size) } else { None };
        let upstream_range: Option<String> = cap.as_ref().map(|(h, _)| h.clone()).or_else(|| range.clone());
        let res = build_upstream(http, &req.method, target_url, &ua, referer.as_deref(), upstream_range.as_deref()).await;
        let refused_span = matches!(&res, Ok(u) if (u.status == 403 || u.status == 410) && cap.is_some() && chunk_size > MIN_RANGE_CHUNK);
        if refused_span {
            let smaller = next_smaller_chunk(chunk_size);
            if let Ok(u) = &res {
                diag(&format!("media proxy id={id} upstream {} for a {chunk_size}-byte span; retrying with {smaller}", u.status));
            }
            chunk_size = smaller;
            if let Ok(mut m) = chunks.lock() {
                m.insert(id.clone(), smaller);
            }
            continue;
        }
        capped = cap;
        up = Some(res);
        break;
    }
    let up = match up {
        Some(Ok(u)) => u,
        Some(Err(e)) => {
            diag(&format!("media proxy id={id} upstream error: {e}"));
            return write_simple(sock, 502, format!("{{\"error\":\"{}\"}}", escape(&e.to_string())).as_bytes(), "application/json", keep_alive).await;
        }
        None => {
            diag(&format!("media proxy id={id} upstream error: no attempt"));
            return write_simple(sock, 502, b"{\"error\":\"upstream unavailable\"}", "application/json", keep_alive).await;
        }
    };
    if up.status == 403 || up.status == 410 {
        // A refusal of a range that starts past the beginning of the file is
        // a range-limited URL, not an expired one: the URL served its first
        // bytes and now refuses the rest. The player is told so it can pick
        // another client's streams for the recovery resolve.
        let refused_start = capped.map(|(_, span)| span.start).unwrap_or(0);
        if refused_start > 0 {
            diag(&format!("media proxy id={id} upstream {} at offset {refused_start} (range-limited URL)", up.status));
            crate::youtube::player::note_range_limited_url(target_url);
        } else {
            diag(&format!("media proxy id={id} upstream {} -> expired", up.status));
        }
        // The cached resolution that minted this URL is dead: drop it
        // so the re-resolve mints fresh URLs (module docs).
        crate::youtube::player::stream_cache().invalidate_url(target_url);
        if let Some(url) = registered_url.as_deref().filter(|u| *u != target_url) {
            crate::youtube::player::stream_cache().invalidate_url(url);
        }
        // Drain nothing: dropping the response closes that upstream
        // connection, which is fine for an expired URL.
        return write_simple(sock, 410, b"{\"yt_error\":\"stream_expired\"}", "application/json", keep_alive).await;
    }
    // Only a capped span is cached (write_upstream still checks the
    // 206 was written to the client in full before keeping it).
    let span = capped.map(|(_, span)| span);
    let cache_write = match (cache, cache_key, span) {
        (Some(c), Some(key), Some(_)) if c.enabled() => Some(CacheWrite { cache: Arc::clone(c), key }),
        _ => None,
    };
    write_upstream(sock, up, &id, req.method == "HEAD", keep_alive, span, cache_write).await
}

/// Largest span one upstream range request may cover (see module docs).
pub const UPSTREAM_RANGE_CHUNK: u64 = 8 * 1024 * 1024;

/// Smallest span the adaptive range cap shrinks to.
pub const MIN_RANGE_CHUNK: u64 = 256 * 1024;

/// The next smaller span to try when an upstream refuses the current one:
/// straight to 1 MB (the span a phone's range-limited URLs accepted), then
/// a quarter of the current span, never below [`MIN_RANGE_CHUNK`].
fn next_smaller_chunk(chunk: u64) -> u64 {
    let next = if chunk > 1024 * 1024 { 1024 * 1024 } else { chunk / 4 };
    next.max(MIN_RANGE_CHUNK)
}

/// A bounded span `[start, end]` (inclusive) the proxy asks upstream for.
#[derive(Clone, Copy, Debug, PartialEq)]
struct CappedRange {
    start: u64,
    end: u64,
}

/// Caps a client `Range` header for the upstream request to at most
/// `chunk` bytes. Returns the header to send and the span it covers, or
/// `None` to pass the client's header through unchanged (no range, a
/// range that already fits `chunk`, a suffix or multi-range — none of
/// which a media element sends for playback).
fn cap_range_header(range: Option<&str>, chunk: u64) -> Option<(String, CappedRange)> {
    let spec = range?.trim().strip_prefix("bytes=")?;
    if spec.contains(',') {
        return None;
    }
    let (start_s, end_s) = spec.split_once('-')?;
    if start_s.is_empty() {
        return None; // suffix range: pass through
    }
    let start: u64 = start_s.trim().parse().ok()?;
    if let Ok(end) = end_s.trim().parse::<u64>() {
        if end < start || end - start + 1 <= chunk {
            return None;
        }
    } else if !end_s.trim().is_empty() {
        return None; // unparseable end: pass through
    }
    let end = start + chunk - 1;
    Some((format!("bytes={start}-{end}"), CappedRange { start, end }))
}

/// Total length from an upstream `Content-Range: bytes a-b/total`.
fn content_range_total(headers: &[(String, String)]) -> Option<u64> {
    content_range_parts(headers).map(|(_, _, total)| total)
}

/// `(start, end, total)` from an upstream `Content-Range: bytes a-b/total`.
fn content_range_parts(headers: &[(String, String)]) -> Option<(u64, u64, u64)> {
    let value = headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("content-range"))?.1.as_str();
    let (span, total) = value.trim().strip_prefix("bytes ")?.split_once('/')?;
    let (start, end) = span.split_once('-')?;
    Some((start.trim().parse().ok()?, end.trim().parse().ok()?, total.trim().parse().ok()?))
}

fn escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', " ")
}

/// Builds the proxy's one shared upstream client. Built once in
/// [`MediaProxy::start`] and cloned per connection — a clone shares the
/// pool, a fresh client would not.
fn http_client() -> reqwest::Client {
    // No total timeout: a 2-hour video streams for longer than any fixed
    // limit. Only the connect and the gap between two reads are bounded.
    // Idle pooled connections are kept for a seek/quality-switch burst and
    // probed with TCP keep-alive so a dead one is noticed before reuse.
    // Item 34: the user's proxy setting, when configured at startup,
    // applies to upstream googlevideo fetches too (see
    // `crate::proxy::install_proxy_env`); direct otherwise.
    crate::proxy::apply_proxy_async(
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(60))
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(16)
            .tcp_nodelay(true)
            .tcp_keepalive(Duration::from_secs(60)),
    )
    .build()
    .unwrap_or_else(|_| reqwest::Client::new())
}

struct Upstream {
    status: u16,
    headers: Vec<(String, String)>,
    resp: reqwest::Response,
}

async fn build_upstream(http: &reqwest::Client, method: &str, url: &str, ua: &str, referer: Option<&str>, range: Option<&str>) -> Result<Upstream, YtError> {
    let mut rb = if method == "HEAD" { http.head(url) } else { http.get(url) };
    // Only what the YouTube apps' own downloaders send: the User-Agent and the
    // Range. No Origin — a browser-only header an app-minted googlevideo URL
    // never sees from the app that minted it.
    rb = rb.header("User-Agent", ua).header("Accept", "*/*");
    if let Some(r) = referer {
        rb = rb.header("Referer", r);
    }
    if let Some(r) = range {
        rb = rb.header("Range", r);
    }
    let resp = rb.send().await.map_err(|e| YtError::Network(e.without_url().to_string()))?;
    let status = resp.status().as_u16();
    let mut headers: Vec<(String, String)> = Vec::new();
    for name in ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"] {
        if let Some(v) = resp.headers().get(name).and_then(|v| v.to_str().ok()) {
            headers.push((name.to_owned(), v.to_owned()));
        }
    }
    Ok(Upstream { status, headers, resp })
}

/// Streams an upstream answer to the renderer. Returns whether the
/// connection may carry another request: only when the client asked for
/// keep-alive, the body length was known (or there is no body: HEAD/204),
/// and every byte of it was written.
///
/// When the upstream range was capped (`cap`), a `206` answer is
/// re-headed to exactly the capped span (clamped to the file's total
/// length) and the body is truncated to it, so the renderer asks for
/// the next span. A `200` answer (upstream ignored the range) passes
/// through whole, as before.
///
/// With `cache_write`, the capped span is teed to a temp file as it
/// streams and kept only when every byte of it reached the client
/// (`written == byte_limit`, no read/write error); anything less
/// deletes the temp file, so the cache never holds a partial span.
async fn write_upstream(sock: &mut TcpStream, mut up: Upstream, id: &str, head_only: bool, keep_alive: bool, cap: Option<CappedRange>, cache_write: Option<CacheWrite>) -> std::io::Result<bool> {
    if !(200..=299).contains(&up.status) {
        diag(&format!("media proxy id={id} upstream status {}", up.status));
    }
    // The range upstream actually answered, before the re-head below
    // rewrites it to the capped span: the cache only keeps a span
    // whose bytes really start where its file name says.
    let upstream_range = content_range_parts(&up.headers);
    let mut headers = up.headers.clone();
    let mut byte_limit: Option<u64> = None;
    if let Some(span) = cap.filter(|_| up.status == 206 && !head_only) {
        if let Some(total) = content_range_total(&headers).filter(|t| *t > span.start) {
            let end = span.end.min(total - 1);
            let len = end - span.start + 1;
            headers.retain(|(k, _)| !k.eq_ignore_ascii_case("content-length") && !k.eq_ignore_ascii_case("content-range"));
            headers.push(("Content-Range".to_owned(), format!("bytes {}-{end}/{total}", span.start)));
            headers.push(("Content-Length".to_owned(), len.to_string()));
            byte_limit = Some(len);
        }
    }
    let mut cache_temp: Option<CacheTemp> = match (cache_write, cap, byte_limit, upstream_range) {
        (Some(write), Some(span), Some(limit), Some((actual_start, _, total)))
            if up.status == 206 && !head_only && actual_start == span.start && limit > 0 =>
        {
            let content_type = headers
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("content-type"))
                .map(|(_, v)| v.as_str())
                .unwrap_or("application/octet-stream");
            write.cache.begin_write(&write.key, span.start, span.start + limit - 1, total, content_type)
        }
        _ => None,
    };
    let content_length = headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
        .and_then(|(_, v)| v.trim().parse::<u64>().ok());
    let reusable = keep_alive && (head_only || up.status == 204 || content_length.is_some());
    let connection = if reusable { "keep-alive" } else { "close" };
    let mut head = format!("HTTP/1.1 {} {}\r\n", up.status, reason(up.status));
    head.push_str(CORS);
    for (k, v) in &headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str(&format!("Connection: {connection}\r\n\r\n"));
    if let Err(e) = sock.write_all(head.as_bytes()).await {
        if let Some(temp) = cache_temp.take() {
            temp.abort();
        }
        return Err(e);
    }
    if head_only {
        if let Some(temp) = cache_temp.take() {
            temp.abort();
        }
        return Ok(reusable);
    }
    // Stream in chunks, never buffering the whole file. The first
    // chunk goes out at once: coalescing it behind 256KiB withheld
    // the first bytes for seconds on a throttled upstream (the
    // media element saw a head, then silence, then a burst — the
    // phone's repeated loading). Later chunks coalesce to 64KiB
    // writes so the loopback side is not a syscall per TLS record.
    let mut written: u64 = 0;
    let mut complete = true;
    let mut flushed = false;
    let mut buf: Vec<u8> = Vec::with_capacity(64 * 1024);
    loop {
        if byte_limit.is_some_and(|limit| written >= limit) {
            break;
        }
        match up.resp.chunk().await {
            Ok(Some(bytes)) => {
                let take = match byte_limit {
                    Some(limit) => ((limit - written) as usize).min(bytes.len()),
                    None => bytes.len(),
                };
                written += take as u64;
                // Tee to the cache temp file. A disk failure drops
                // the cache write only; playback continues.
                let cache_failed = match cache_temp.as_mut() {
                    Some(temp) => temp.file.write_all(&bytes[..take]).is_err(),
                    None => false,
                };
                if cache_failed {
                    if let Some(temp) = cache_temp.take() {
                        temp.abort();
                    }
                }
                buf.extend_from_slice(&bytes[..take]);
                if !flushed || buf.len() >= 64 * 1024 {
                    if sock.write_all(&buf).await.is_err() {
                        complete = false;
                        break;
                    }
                    buf.clear();
                    flushed = true;
                }
            }
            Ok(None) => break,
            Err(e) => {
                diag(&format!("media proxy id={id} upstream read error after {written} bytes: {}", e.without_url()));
                complete = false;
                break;
            }
        }
    }
    if complete && !buf.is_empty() && sock.write_all(&buf).await.is_err() {
        complete = false;
    }
    if let Some(expected) = content_length {
        if complete && written != expected {
            diag(&format!("media proxy id={id} upstream ended early: {written}/{expected} bytes"));
        }
        complete = complete && written == expected;
    }
    if let Some(temp) = cache_temp.take() {
        if complete && byte_limit == Some(written) && temp.cache.enabled() {
            temp.finish();
        } else {
            temp.abort();
        }
    }
    Ok(reusable && complete)
}

async fn serve_hls(sock: &mut TcpStream, http: &reqwest::Client, master_url: &str, ua: &str, ua_id: &str, method: &str, keep_alive: bool) -> std::io::Result<bool> {
    let resp = match http.get(master_url).header("User-Agent", ua).header("Referer", "https://www.youtube.com/").send().await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) if r.status().as_u16() == 403 || r.status().as_u16() == 410 => {
            diag(&format!("hls upstream {} -> expired", r.status().as_u16()));
            crate::youtube::player::stream_cache().invalidate_url(master_url);
            return write_simple(sock, 410, b"{\"yt_error\":\"stream_expired\"}", "application/json", keep_alive).await;
        }
        Ok(r) => {
            diag(&format!("hls upstream status {}", r.status().as_u16()));
            return write_simple(sock, 502, b"{\"error\":\"hls upstream failed\"}", "application/json", keep_alive).await;
        }
        Err(e) => {
            diag(&format!("hls upstream error: {}", e.without_url()));
            return write_simple(sock, 502, b"{\"error\":\"hls upstream failed\"}", "application/json", keep_alive).await;
        }
    };
    let text = match resp.text().await {
        Ok(t) => t,
        Err(_) => return write_simple(sock, 502, b"{\"error\":\"hls read failed\"}", "application/json", keep_alive).await,
    };
    let rewritten = rewrite_master_playlist(&text, master_url, ua_id);
    if method == "HEAD" {
        let connection = if keep_alive { "keep-alive" } else { "close" };
        let head = format!("HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: {}\r\n{}Connection: {connection}\r\n\r\n", rewritten.len(), CORS);
        sock.write_all(head.as_bytes()).await?;
        return Ok(keep_alive);
    }
    write_simple(sock, 200, rewritten.as_bytes(), "application/vnd.apple.mpegurl", keep_alive).await
}

/// Rewrites every URI in an HLS playlist to go through the proxy `/media`
/// endpoint. Handles `#EXT-X-MEDIA:URI="..."` attributes, `#EXT-X-MAP:URI="..."`
/// and plain segment/variant lines. Relative URIs are joined with `base_url`.
pub fn rewrite_master_playlist(text: &str, base_url: &str, ua_id: &str) -> String {
    let base = url::Url::parse(base_url).ok();
    let proxify = |raw: &str| -> String {
        let abs = if raw.starts_with("http://") || raw.starts_with("https://") {
            raw.to_owned()
        } else if let Some(b) = &base {
            b.join(raw).map(|u| u.to_string()).unwrap_or_else(|_| raw.to_owned())
        } else {
            raw.to_owned()
        };
        format!("/media?u={}&ua={}", url_encode(&abs), url_encode(ua_id))
    };
    let mut out = String::with_capacity(text.len() + 1024);
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("#") {
            // Rewrite URI="..." attributes inside tags.
            let mut rewritten = String::new();
            let mut rest = trimmed;
            while let Some(idx) = rest.find("URI=\"") {
                let start = idx + 5;
                let Some(end_rel) = rest[start..].find('"') else { break };
                let uri = &rest[start..start + end_rel];
                rewritten.push_str(&rest[..idx]);
                rewritten.push_str("URI=\"");
                rewritten.push_str(&proxify(uri));
                rewritten.push('"');
                rest = &rest[start + end_rel + 1..];
            }
            rewritten.push_str(rest);
            out.push_str(&rewritten);
            out.push('\n');
        } else if trimmed.is_empty() {
            out.push('\n');
        } else {
            out.push_str(&proxify(trimmed));
            out.push('\n');
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;
    use tokio::io::AsyncWriteExt;
    use tokio::net::TcpListener;

    async fn start_upstream(respond: impl Fn(&str) -> Vec<u8> + Send + Sync + 'static) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let respond = Arc::new(respond);
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else { return };
                let respond = Arc::clone(&respond);
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 4096];
                    loop {
                        let n = sock.read(&mut tmp).await.unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                        if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                            break;
                        }
                    }
                    let req = String::from_utf8_lossy(&buf).to_string();
                    let resp = respond(&req);
                    let _ = sock.write_all(&resp).await;
                    let _ = sock.shutdown().await;
                });
            }
        });
        format!("http://{addr}")
    }

    async fn raw_request(addr: SocketAddr, req: &str) -> Vec<u8> {
        // Ask to close: the proxy honours keep-alive now, and this helper
        // reads until EOF.
        let req = req.replace("\r\n\r\n", "\r\nConnection: close\r\n\r\n");
        let mut sock = TcpStream::connect(addr).await.unwrap();
        sock.write_all(req.as_bytes()).await.unwrap();
        let mut out = Vec::new();
        let mut tmp = [0u8; 8192];
        loop {
            let n = sock.read(&mut tmp).await.unwrap_or(0);
            if n == 0 {
                break;
            }
            out.extend_from_slice(&tmp[..n]);
        }
        out
    }

    fn proxy_for_test() -> MediaProxy {
        MediaProxy::start().unwrap()
    }

    #[test]
    fn rewrite_master_rewrites_media_attributes_and_segments() {
        let master = "#EXTM3U\n#EXT-X-MEDIA:URI=\"https://a/audio.m3u8\",TYPE=AUDIO,GROUP-ID=\"234\"\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nhttps://a/720.m3u8\n#EXTINF:5.0,\nhttps://a/seg.ts\n";
        let out = rewrite_master_playlist(master, "https://a/master.m3u8", "hls");
        assert!(out.contains("URI=\"/media?u=https%3A%2F%2Fa%2Faudio.m3u8&ua=hls\""));
        assert!(out.contains("/media?u=https%3A%2F%2Fa%2F720.m3u8&ua=hls"));
        assert!(out.contains("/media?u=https%3A%2F%2Fa%2Fseg.ts&ua=hls"));
        assert!(!out.contains("https://a/720.m3u8\n"));
        assert!(out.starts_with("#EXTM3U\n"));
    }

    #[test]
    fn rewrite_master_joins_relative_uris() {
        let out = rewrite_master_playlist("#EXTM3U\nseg1.ts\n", "https://cdn.example/path/master.m3u8", "hls");
        assert!(out.contains("u=https%3A%2F%2Fcdn.example%2Fpath%2Fseg1.ts"));
    }

    #[tokio::test]
    async fn media_url_encodes_target() {
        let proxy = proxy_for_test();
        let t = ProxyTarget { url: "https://rr1.googlevideo.com/videoplayback?itag=137&expire=1".into(), user_agent: "UA".into(), referer: None };
        let u = proxy.media_url_for("video", &t);
        assert!(u.starts_with(&proxy.base_url()));
        assert!(u.contains("/media?u="));
        assert!(u.contains("ua=video"));
        assert!(u.contains("%3F"));
    }

    #[tokio::test]
    async fn proxies_range_206_and_forwards_headers() {
        let upstream = start_upstream(|req| {
            let lower = req.to_ascii_lowercase();
            assert!(lower.contains("range: bytes=0-99"));
            assert!(lower.contains("user-agent: testua"));
            let body = "x".repeat(100);
            format!("HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Length: 100\r\nContent-Range: bytes 0-99/1000\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n{body}").into_bytes()
        })
        .await;
        let proxy = proxy_for_test();
        proxy.register("video", ProxyTarget { url: upstream.clone(), user_agent: "TestUA".into(), referer: Some("https://www.youtube.com/".into()) });
        let url = proxy.media_url_for("video", &ProxyTarget { url: upstream, user_agent: "TestUA".into(), referer: None });
        let path = url.strip_prefix(&proxy.base_url()).unwrap();
        let resp = raw_request(proxy.addr, &format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nRange: bytes=0-99\r\n\r\n")).await;
        let text = String::from_utf8_lossy(&resp);
        assert!(text.starts_with("HTTP/1.1 206 Partial Content"), "{}", &text[..80.min(text.len())]);
        assert!(text.contains("Content-Range: bytes 0-99/1000"));
        assert!(text.contains("Access-Control-Allow-Origin: *"));
        assert!(text.ends_with(&"x".repeat(100)));
    }

    #[tokio::test]
    async fn upstream_403_becomes_410_stream_expired() {
        let upstream = start_upstream(|_| b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec()).await;
        let proxy = proxy_for_test();
        let url = proxy.media_url_for("video", &ProxyTarget { url: upstream, user_agent: "UA".into(), referer: None });
        let path = url.strip_prefix(&proxy.base_url()).unwrap();
        let resp = raw_request(proxy.addr, &format!("GET {path} HTTP/1.1\r\nHost: localhost\r\n\r\n")).await;
        let text = String::from_utf8_lossy(&resp);
        assert!(text.starts_with("HTTP/1.1 410 Gone"), "{}", &text[..80.min(text.len())]);
        assert!(text.contains("\"yt_error\":\"stream_expired\""));
    }

    #[tokio::test]
    async fn options_returns_204_with_cors() {
        let proxy = proxy_for_test();
        let resp = raw_request(proxy.addr, "OPTIONS /media HTTP/1.1\r\nHost: localhost\r\n\r\n").await;
        let text = String::from_utf8_lossy(&resp);
        assert!(text.starts_with("HTTP/1.1 204 No Content"));
        assert!(text.contains("Access-Control-Allow-Methods: GET, HEAD, OPTIONS"));
    }

    #[tokio::test]
    async fn head_forwards_head_and_has_no_body() {
        let upstream = start_upstream(|req| {
            assert!(req.starts_with("HEAD "), "{}", &req[..req.len().min(10)]);
            b"HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: 1000\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n".to_vec()
        })
        .await;
        let proxy = proxy_for_test();
        let url = proxy.media_url_for("video", &ProxyTarget { url: upstream, user_agent: "UA".into(), referer: None });
        let path = url.strip_prefix(&proxy.base_url()).unwrap();
        let resp = raw_request(proxy.addr, &format!("HEAD {path} HTTP/1.1\r\nHost: localhost\r\n\r\n")).await;
        let text = String::from_utf8_lossy(&resp);
        assert!(text.starts_with("HTTP/1.1 200 OK"));
        assert!(text.contains("Content-Length: 1000"));
        assert!(text.ends_with("\r\n\r\n"));
    }

    #[tokio::test]
    async fn hls_route_rewrites_master_playlist() {
        let upstream = start_upstream(|_| {
            let body = "#EXTM3U\n#EXT-X-MEDIA:URI=\"https://a/audio.m3u8\",TYPE=AUDIO\nhttps://a/720.m3u8\n";
            format!("HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).into_bytes()
        })
        .await;
        let proxy = proxy_for_test();
        let url = proxy.hls_url_for("hls", &ProxyTarget { url: upstream, user_agent: "UA".into(), referer: None });
        let path = url.strip_prefix(&proxy.base_url()).unwrap();
        let resp = raw_request(proxy.addr, &format!("GET {path} HTTP/1.1\r\nHost: localhost\r\n\r\n")).await;
        let text = String::from_utf8_lossy(&resp);
        assert!(text.starts_with("HTTP/1.1 200 OK"));
        assert!(text.contains("application/vnd.apple.mpegurl"));
        assert!(text.contains("/media?u=https%3A%2F%2Fa%2Faudio.m3u8&ua=hls"));
        assert!(text.contains("/media?u=https%3A%2F%2Fa%2F720.m3u8&ua=hls"));
    }

    /// Reads one response (head + `Content-Length` body) from a keep-alive
    /// socket, leaving it open for the next request.
    async fn read_one_response(sock: &mut TcpStream, buf: &mut Vec<u8>) -> String {
        let mut tmp = [0u8; 8192];
        loop {
            let text = String::from_utf8_lossy(buf).to_string();
            if let Some(head_end) = text.find("\r\n\r\n") {
                let cl = text[..head_end]
                    .lines()
                    .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0)))
                    .unwrap_or(0);
                if buf.len() >= head_end + 4 + cl {
                    let resp: Vec<u8> = buf.drain(..head_end + 4 + cl).collect();
                    return String::from_utf8_lossy(&resp).to_string();
                }
            }
            let n = sock.read(&mut tmp).await.unwrap();
            assert!(n > 0, "connection closed mid-response");
            buf.extend_from_slice(&tmp[..n]);
        }
    }

    #[tokio::test]
    async fn keep_alive_serves_two_requests_on_one_connection() {
        let upstream = start_upstream(|req| {
            let body = if req.contains("bytes=0-3") { "aaaa" } else { "bbbb" };
            format!("HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Length: 4\r\nConnection: close\r\n\r\n{body}").into_bytes()
        })
        .await;
        let proxy = proxy_for_test();
        proxy.register("video", ProxyTarget { url: upstream.clone(), user_agent: "UA".into(), referer: None });
        let url = proxy.media_url_for("video", &ProxyTarget { url: upstream, user_agent: "UA".into(), referer: None });
        let path = url.strip_prefix(&proxy.base_url()).unwrap().to_owned();
        let mut sock = TcpStream::connect(proxy.addr).await.unwrap();
        let mut buf: Vec<u8> = Vec::new();
        // No Connection: close — HTTP/1.1 keep-alive is the default.
        sock.write_all(format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nRange: bytes=0-3\r\n\r\n").as_bytes()).await.unwrap();
        let first = read_one_response(&mut sock, &mut buf).await;
        assert!(first.starts_with("HTTP/1.1 206"), "{first}");
        assert!(first.contains("Connection: keep-alive"), "{first}");
        assert!(first.ends_with("aaaa"), "{first}");
        sock.write_all(format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nRange: bytes=4-7\r\nConnection: close\r\n\r\n").as_bytes()).await.unwrap();
        let second = read_one_response(&mut sock, &mut buf).await;
        assert!(second.contains("Connection: close"), "{second}");
        assert!(second.ends_with("bbbb"), "{second}");
    }

    #[test]
    fn cap_range_header_bounds_open_and_large_ranges_only() {
        let chunk = UPSTREAM_RANGE_CHUNK;
        let (h, span) = cap_range_header(Some("bytes=0-"), chunk).unwrap();
        assert_eq!(h, format!("bytes=0-{}", chunk - 1));
        assert_eq!(span, CappedRange { start: 0, end: chunk - 1 });
        let (h, _) = cap_range_header(Some("bytes=1000-99999999"), chunk).unwrap();
        assert_eq!(h, format!("bytes=1000-{}", 1000 + chunk - 1));
        // A smaller chunk caps the same open range to that chunk.
        let (h, span) = cap_range_header(Some("bytes=0-"), 1024 * 1024).unwrap();
        assert_eq!(h, "bytes=0-1048575");
        assert_eq!(span, CappedRange { start: 0, end: 1024 * 1024 - 1 });
        // Small, suffix, multi and absent ranges pass through.
        assert!(cap_range_header(Some("bytes=0-99"), chunk).is_none());
        assert!(cap_range_header(Some("bytes=-500"), chunk).is_none());
        assert!(cap_range_header(Some("bytes=0-99,200-299"), chunk).is_none());
        assert!(cap_range_header(Some("bytes=abc-"), chunk).is_none());
        assert!(cap_range_header(None, chunk).is_none());
    }

    #[test]
    fn next_smaller_chunk_steps_down_to_the_minimum() {
        assert_eq!(next_smaller_chunk(UPSTREAM_RANGE_CHUNK), 1024 * 1024);
        assert_eq!(next_smaller_chunk(1024 * 1024), MIN_RANGE_CHUNK);
        assert_eq!(next_smaller_chunk(MIN_RANGE_CHUNK), MIN_RANGE_CHUNK);
    }

    #[tokio::test]
    async fn refused_capped_span_is_retried_with_a_smaller_span() {
        // The phone's carrier: googlevideo 403s an 8 MB-capped span but
        // serves the 1 MB one. The proxy must step down on the same URL
        // and answer the client a real 206 instead of stream_expired.
        let upstream = start_upstream(|req| {
            let lower = req.to_ascii_lowercase();
            let range = lower.lines().find_map(|l| l.strip_prefix("range: ").map(str::to_owned)).unwrap_or_default();
            let span = range.strip_prefix("bytes=").and_then(|s| s.split_once('-')).and_then(|(a, b)| Some(b.trim().parse::<u64>().ok()? - a.trim().parse::<u64>().ok()? + 1));
            if span.is_some_and(|n| n > 1024 * 1024) {
                return b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec();
            }
            let body = "z".repeat(100);
            format!("HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Length: 100\r\nContent-Range: bytes 0-99/20000000\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n{body}").into_bytes()
        })
        .await;
        let proxy = proxy_for_test();
        proxy.register("video", ProxyTarget { url: upstream.clone(), user_agent: "UA".into(), referer: None });
        let url = proxy.media_url_for("video", &ProxyTarget { url: upstream, user_agent: "UA".into(), referer: None });
        let path = url.strip_prefix(&proxy.base_url()).unwrap();
        let resp = raw_request(proxy.addr, &format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nRange: bytes=0-\r\n\r\n")).await;
        let text = String::from_utf8_lossy(&resp);
        assert!(text.starts_with("HTTP/1.1 206 Partial Content"), "{}", &text[..80.min(text.len())]);
        assert!(text.ends_with(&"z".repeat(100)));
        // The working span is remembered for that stream id: the next capped
        // request goes straight for 1 MB (no second 8 MB refusal), and another
        // id (audio) still starts at the full span.
        assert_eq!(proxy.chunks.lock().ok().and_then(|m| m.get("video").copied()), Some(1024 * 1024));
        assert_eq!(proxy.chunks.lock().ok().and_then(|m| m.get("audio").copied()), None);
    }

    #[tokio::test]
    async fn open_range_is_capped_upstream_and_reheaded() {
        // Client asks open-ended near EOF; upstream must see the
        // bounded span, client gets a 206 clamped to the total.
        let upstream = start_upstream(|req| {
            let lower = req.to_ascii_lowercase();
            let want = format!("range: bytes=19999900-{}", 19999900 + UPSTREAM_RANGE_CHUNK - 1);
            assert!(lower.contains(&want), "{lower}");
            let body = "y".repeat(100);
            format!("HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Length: 100\r\nContent-Range: bytes 19999900-19999999/20000000\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n{body}").into_bytes()
        })
        .await;
        let proxy = proxy_for_test();
        proxy.register("video", ProxyTarget { url: upstream.clone(), user_agent: "UA".into(), referer: None });
        let url = proxy.media_url_for("video", &ProxyTarget { url: upstream, user_agent: "UA".into(), referer: None });
        let path = url.strip_prefix(&proxy.base_url()).unwrap();
        let resp = raw_request(proxy.addr, &format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nRange: bytes=19999900-\r\n\r\n")).await;
        let text = String::from_utf8_lossy(&resp);
        assert!(text.starts_with("HTTP/1.1 206 Partial Content"), "{}", &text[..80.min(text.len())]);
        assert!(text.contains("Content-Range: bytes 19999900-19999999/20000000"), "{text}");
        assert!(text.contains("Content-Length: 100"), "{text}");
        assert!(text.ends_with(&"y".repeat(100)));
    }

    #[test]
    fn cache_key_is_stable_across_resigned_urls() {
        let a = "https://rr1.googlevideo.com/videoplayback?id=vid123&itag=137&clen=1000&mime=video%2Fmp4&expire=111&sig=AAA&lsig=L1&ei=E1&ip=1.2.3.4";
        // Same rendition, re-resolved: every volatile param changed.
        let b = "https://rr9.googlevideo.com/videoplayback?id=vid123&itag=137&clen=1000&mime=video%2Fmp4&expire=222&sig=BBB&lsig=L2&ei=E2&ip=5.6.7.8";
        assert_eq!(cache_key(a), cache_key(b));
        // A different rendition or video is a different key.
        assert_ne!(cache_key(a), cache_key(&a.replace("itag=137", "itag=140")));
        assert_ne!(cache_key(a), cache_key(&a.replace("id=vid123", "id=other")));
        assert_ne!(cache_key(a), cache_key(&a.replace("clen=1000", "clen=2000")));
        // Fallback identity (no id/itag/clen) strips the signing params.
        let c = "https://cdn.example/v?foo=1&sig=AAA&expire=111&ip=1.2.3.4";
        let d = "https://cdn.example/v?foo=1&sig=BBB&expire=222&ip=5.6.7.8";
        assert_eq!(cache_key(c), cache_key(d));
        assert_ne!(cache_key(c), cache_key(&c.replace("foo=1", "foo=2")));
    }

    #[test]
    fn cached_span_containment_and_serve_end_math() {
        let spans = [(0, 99), (100, 199), (0, 49)];
        assert_eq!(find_cached_span(&spans, 0), Some((0, 99)));
        assert_eq!(find_cached_span(&spans, 50), Some((0, 99)));
        assert_eq!(find_cached_span(&spans, 150), Some((100, 199)));
        assert_eq!(find_cached_span(&spans, 200), None);
        // Open range: the whole span, or one adaptive chunk of it.
        assert_eq!(cache_serve_end(99, 10, UPSTREAM_RANGE_CHUNK, None), 99);
        assert_eq!(cache_serve_end(99_999_999, 0, UPSTREAM_RANGE_CHUNK, None), UPSTREAM_RANGE_CHUNK - 1);
        assert_eq!(cache_serve_end(9999, 100, 1000, None), 1099);
        // Bounded range: never past the client's end.
        assert_eq!(cache_serve_end(99, 10, UPSTREAM_RANGE_CHUNK, Some(19)), 19);
        assert_eq!(parse_client_range(Some("bytes=10-")), Some((10, None)));
        assert_eq!(parse_client_range(Some("bytes=10-19")), Some((10, Some(19))));
        assert_eq!(parse_client_range(Some("bytes=-500")), None);
        assert_eq!(parse_client_range(Some("bytes=0-9,20-29")), None);
        assert_eq!(parse_client_range(Some("bytes=19-10")), None);
        assert_eq!(parse_client_range(None), None);
        assert_eq!(parse_span_filename("0-99.bin"), Some((0, 99)));
        assert_eq!(parse_span_filename("meta.txt"), None);
        assert_eq!(parse_span_filename(".tmp-0-99-1.tmp"), None);
    }

    #[test]
    fn eviction_plan_deletes_oldest_and_spares_just_written() {
        let at = |secs: u64| SystemTime::UNIX_EPOCH + Duration::from_secs(secs);
        let entry = |name: &str, size: u64, secs: u64| EvictEntry { path: PathBuf::from(name), size, modified: at(secs) };
        let keep = Path::new("keep.bin");
        // Over cap: oldest first until under.
        let entries = [entry("a.bin", 50, 1), entry("b.bin", 40, 2), entry("keep.bin", 50, 3)];
        assert_eq!(eviction_plan(&entries, 100, keep), vec![PathBuf::from("a.bin")]);
        // The just-written span is spared even when it is the oldest
        // (same-second mtimes): the next-oldest goes instead.
        let entries = [entry("keep.bin", 50, 1), entry("a.bin", 50, 2), entry("b.bin", 50, 3)];
        assert_eq!(eviction_plan(&entries, 100, keep), vec![PathBuf::from("a.bin")]);
        // Only when the just-written span alone exceeds the cap does
        // it go too.
        let entries = [entry("a.bin", 10, 1), entry("keep.bin", 150, 2)];
        assert_eq!(eviction_plan(&entries, 100, keep), vec![PathBuf::from("a.bin"), PathBuf::from("keep.bin")]);
        // Under cap: nothing.
        let entries = [entry("a.bin", 10, 1), entry("keep.bin", 50, 2)];
        assert!(eviction_plan(&entries, 100, keep).is_empty());
    }

    #[tokio::test]
    async fn disk_cache_serves_second_fetch_without_upstream() {
        let dir = std::env::temp_dir().join(format!(
            "yt-proxy-cache-test-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)
        ));
        let upstream_hits = Arc::new(AtomicU64::new(0));
        let hits_for_upstream = Arc::clone(&upstream_hits);
        let body: String = (0..100u8).map(|i| (b'a' + i % 26) as char).collect();
        let body_for_upstream = body.clone();
        let upstream = start_upstream(move |_req| {
            hits_for_upstream.fetch_add(1, Ordering::SeqCst);
            format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Length: 100\r\nContent-Range: bytes 0-99/100\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n{body_for_upstream}"
            )
            .into_bytes()
        })
        .await;
        let proxy = MediaProxy::start_with_cache(dir.clone()).unwrap();
        assert!(proxy.cache_enabled());
        let target = format!("{upstream}/videoplayback?id=vid123&itag=137&clen=100&mime=video%2Fmp4&expire=999&sig=SECRETVALUE&ip=1.2.3.4");
        proxy.register("video", ProxyTarget { url: target.clone(), user_agent: "UA".into(), referer: None });
        let url = proxy.media_url_for("video", &ProxyTarget { url: target, user_agent: "UA".into(), referer: None });
        let path = url.strip_prefix(&proxy.base_url()).unwrap().to_owned();
        let get = |range: &str| {
            let path = path.clone();
            let range = range.to_owned();
            let addr = proxy.addr;
            async move {
                let resp = raw_request(addr, &format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nRange: {range}\r\n\r\n")).await;
                String::from_utf8_lossy(&resp).into_owned()
            }
        };
        // First fetch: capped span from upstream, teed to disk.
        let first = get("bytes=0-").await;
        assert!(first.starts_with("HTTP/1.1 206 Partial Content"), "{first}");
        assert!(first.contains("Content-Range: bytes 0-99/100"), "{first}");
        assert!(first.ends_with(&body), "{first}");
        assert_eq!(upstream_hits.load(Ordering::SeqCst), 1);
        // Second fetch of the same span: disk hit, upstream untouched.
        let second = get("bytes=0-").await;
        assert!(second.contains("Content-Range: bytes 0-99/100"), "{second}");
        assert!(second.ends_with(&body), "{second}");
        assert_eq!(upstream_hits.load(Ordering::SeqCst), 1);
        // A bounded subrange inside the span is also a hit.
        let sub = get("bytes=10-19").await;
        assert!(sub.contains("Content-Range: bytes 10-19/100"), "{sub}");
        assert!(sub.ends_with(&body[10..20]), "{sub}");
        assert_eq!(upstream_hits.load(Ordering::SeqCst), 1);
        // On disk: span + meta, and never the signed URL.
        let mut on_disk = String::new();
        let mut stack = vec![dir.clone()];
        while let Some(d) = stack.pop() {
            for entry in std::fs::read_dir(&d).unwrap().flatten() {
                on_disk.push_str(&entry.file_name().to_string_lossy());
                if entry.path().is_dir() {
                    stack.push(entry.path());
                } else {
                    on_disk.push_str(&String::from_utf8_lossy(&std::fs::read(entry.path()).unwrap()));
                }
            }
        }
        assert!(on_disk.contains("0-99.bin"), "{on_disk}");
        assert!(on_disk.contains("total=100"), "{on_disk}");
        assert!(!on_disk.contains("SECRETVALUE"), "signed URL leaked to disk");
        // Disabled: no read (upstream again), and re-enabling hits the
        // span that stayed on disk.
        proxy.set_cache_enabled(false);
        assert!(!proxy.cache_enabled());
        let _ = get("bytes=0-").await;
        assert_eq!(upstream_hits.load(Ordering::SeqCst), 2);
        proxy.set_cache_enabled(true);
        let _ = get("bytes=0-").await;
        assert_eq!(upstream_hits.load(Ordering::SeqCst), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn register_stream_variants() {
        let proxy = proxy_for_test();
        let (v, a, h) = proxy.register_stream(&crate::youtube::models::StreamChoice { kind: "dash_pair".into(), url: "https://x/v".into(), audio_url: Some("https://x/a".into()), ..Default::default() });
        assert!(v.contains("u=https%3A%2F%2Fx%2Fv"));
        assert!(a.unwrap().contains("u=https%3A%2F%2Fx%2Fa"));
        assert!(h.is_none());
        let (v, a, h) = proxy.register_stream(&crate::youtube::models::StreamChoice { kind: "hls".into(), url: "https://x/master.m3u8".into(), ..Default::default() });
        assert!(v.contains("/hls?u="));
        assert!(a.is_none());
        assert!(h.is_some());
        let (v, a, h) = proxy.register_stream(&crate::youtube::models::StreamChoice { kind: "progressive".into(), url: "https://x/prog".into(), ..Default::default() });
        assert!(v.contains("/media?u="));
        assert!(a.is_none());
        assert!(h.is_none());
    }
}
