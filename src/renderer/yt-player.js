// Playback of a watch page: binds the chosen stream to <video> (+ <audio> for
// dash_pair streams), syncs the two, applies SponsorBlock skip, handles
// quality switching and stream-expiry re-resolve.
//
// `dash_pair` / `progressive` streams go through the loopback media
// proxy (`yt_stream_proxy` → /media) first: the signed URLs were
// minted for the VISIONOS client, and the proxy sends that client's
// User-Agent / Referer and caps upstream ranges at a bounded span
// (googlevideo throttles the open-ended Range a media element sends
// direct, without ever erroring). The direct googlevideo URL is the
// fallback when the proxy path errors. `hls` streams always go
// through the proxy, because hls.js fetches the playlists.
//
// Seamless quality switching: a dash_pair stream whose backend
// facts carry init/index ranges plays through MSE segment by
// segment (yt-mse.js) — a quality change keeps the buffered
// old-quality seconds playing and upcoming segments arrive in the
// new quality, position and the separate <audio> element
// untouched, like YouTube. VP9 WebM carries ranges too (Cues
// index), so same-height picks keep VP9 priority and still take
// this path; only a src-only encode loses to an MSE-ready twin.
// Streams without segment info (progressive,
// HLS) and any MSE failure fall back to a src swap at the same
// position with the last presented frame held over the element
// until the new rendition presents — no black frame, and the
// position is set before metadata so chrome never paints 0:00.
//
// Fast first frame (research item 16): in Auto (no explicit popup
// pick) playback starts at 720p (lower when bandwidth memory says
// the connection is slow, straight at the cap when it proves fast),
// then ramps once to the user's quality cap only when the buffer
// proves the connection can carry it. On the src-swap path a swap
// discards the whole buffer, so ramp/downshift swaps there are
// kept rare and evidence-based; on the MSE path the same ramp is
// a segment switch with no rebuffer. A stall watchdog switches a
// throttled direct stream to the media proxy and downshifts Auto
// quality instead of buffering forever at the cap. After the ramp,
// Auto keeps adapting to the measured connection (yt-auto-quality.js:
// down when the estimate cannot carry the rendition, up on proven
// headroom), always under the preferred-quality cap — Auto's own
// ceiling is 1080p, a manual Settings pick is a cap never crossed.
// An explicit setQuality() pick locks that exact quality: ramp,
// adaptive, stall downshift, a Settings pref change and hls.js
// ABR must not move it up or down, and an Auto switch already in
// flight may not land on top of it. Only setQuality(0) — the
// user's Auto pick — hands control back. Auto moves are silent
// (no toast); the Quality row label follows the rendition.
//
// Pure helpers (pickQuality, pickStartQuality, shouldRamp,
// coveringSegment, formatTime, ...) are unit tested with Node.

import { formatDuration, state as appState, isIncognito, onSponsorBlockChange, QUALITY_PREF_EVENT } from "./yt-state.js";
import { adaptiveQualityDecision, qualityCapHeight, normalizeQualityPref } from "./yt-auto-quality.js";
import { applySpeed } from "./yt-speed.js";
import { icon } from "./icons.js";
import { startPlaybackAttempt, markPlaybackPlaying, notePlayback } from "./diagnostics.js";
import { MseVideoEngine, mseEligible, mseSupported } from "./yt-mse.js";
import { readPlayerPrefs, preferredAudioLanguage, pickPreferredAudioTrack, PLAYER_PREFS_EVENT } from "./yt-player-prefs.js";
import { isAndroid } from "./yt-platform.js";
import { mediaRangeCache } from "./yt-cache.js";

/** Aliases for tests. */
export const formatTime = formatDuration;

/** Incognito now: state flag, sessionStorage flag as source of truth. */
export function incognitoNow() {
  try {
    if (typeof sessionStorage !== "undefined" &&
        sessionStorage.getItem("yt.incognito") === "on") return true;
  } catch { /* ignore */ }
  return isIncognito();
}

/** Declared bitrate in kbps (backend sends bits/s; tolerate kbps). */
export function streamBitrateKbps(stream) {
  const b = Number(stream?.bitrateKbps ?? stream?.bitrate) || 0;
  if (!b) return 0;
  return Math.round(b > 10000 ? b / 1000 : b);
}

/** Whether a stream can take the MSE segment path (codec + ranges;
 *  duration is checked by mseEligible at load time). VP9 WebM
 *  counts: its index range is the Cues table, so it segment-
 *  switches exactly like the MP4 encodes (yt-mse.js). */
export function streamMseReady(stream) {
  const mime = String(stream?.mime || "");
  return !!stream && stream.kind === "dash_pair" &&
    (mime.includes("avc1") || mime.includes("av01") ||
      (mime.startsWith("video/webm") &&
        (mime.includes("vp9") || mime.includes("vp09")))) &&
    !!stream.initRange && !!stream.indexRange &&
    (Number(stream.contentLength) || 0) > (stream.indexRange?.end || 0);
}

/** Codec preference at one height, mirroring the backend ladder:
 *  VP9 (what youtube.com plays, sharper per bit) → H.264 → AV1
 *  (decode cost unknown) → anything else. */
export function streamCodecRank(stream) {
  // HDR encodes rank last at a height: WebView2 tone-maps them
  // washed out, so an SDR encode at the same height always wins.
  if (stream?.hdr) return 4;
  const mime = String(stream?.mime || "");
  // Android phones (low-end especially): H.264 has a hardware
  // decoder, VP9/AV1 often fall back to software decode in the
  // WebView — dropped frames and a laggy player. H.264 first
  // there; desktop keeps VP9 first (sharper per bit).
  if (isAndroid()) {
    if (mime.includes("avc1")) return 0;
    if (mime.includes("vp9") || mime.includes("vp09")) return 1;
    if (mime.includes("av01")) return 2;
    return 3;
  }
  if (mime.includes("vp9") || mime.includes("vp09")) return 0;
  if (mime.includes("avc1")) return 1;
  if (mime.includes("av01")) return 2;
  return 3;
}

/** MSE-ready and decodable here. Outside a browser (Node tests)
 *  there is no MediaSource to ask, so readiness alone counts. */
export function streamMseUsable(stream) {
  if (!streamMseReady(stream)) return false;
  if (typeof MediaSource === "undefined") return true;
  return mseSupported(stream);
}

/**
 * Same-height tie-break: MSE-ready first, then codec (VP9 over
 * H.264), then the higher declared bitrate, then the wider frame.
 * VP9 WebM is MSE-ready (Cues index, yt-mse.js), so the normal
 * ladder picks VP9 at the height AND segment-switches with the
 * buffer still playing — sharpness and no black frame together.
 * MSE first still matters for a VP9 encode that somehow arrives
 * without ranges: that pick would src-swap every switch (black
 * frame, 0:00 flash, rebuffer — measured 166 black samples over
 * 10 local switches), so an MSE-ready H.264 twin beats it. VP9
 * still wins when no MSE-ready twin exists at the height.
 */
export function betterSameHeight(a, b) {
  if (!a) return b;
  if (!b) return a;
  const mse = Number(streamMseUsable(b)) - Number(streamMseUsable(a));
  if (mse) return mse > 0 ? b : a;
  const codec = streamCodecRank(a) - streamCodecRank(b);
  if (codec) return codec < 0 ? a : b;
  const kind = Number(b.kind === "dash_pair") - Number(a.kind === "dash_pair");
  if (kind) return kind > 0 ? b : a;
  const br = streamBitrateKbps(b) - streamBitrateKbps(a);
  if (br) return br > 0 ? b : a;
  return (Number(b.width) || 0) > (Number(a.width) || 0) ? b : a;
}

/** Highest stream in `pool`, same-height ties via betterSameHeight. */
function bestOf(pool) {
  return pool.reduce((best, s) => {
    if ((s.height || 0) !== (best.height || 0)) {
      return (s.height || 0) > (best.height || 0) ? s : best;
    }
    return betterSameHeight(best, s);
  }, pool[0]);
}

/** Picks the dash_pair stream closest to `wantHeight` (not above it when possible).
 *  Falls back to the lowest available, else to the first non-HLS stream. */
export function pickQuality(streams, wantHeight) {
  const list = Array.isArray(streams) ? streams : [];
  const pairs = list.filter((s) => s.kind === "dash_pair" && s.url);
  const pool = pairs.length ? pairs : list.filter((s) => s.kind === "progressive" && s.url);
  if (!pool.length) return list.find((s) => s.kind === "hls") || null;
  const want = Number(wantHeight) || 0;
  if (want <= 0) return bestOf(pool);
  const under = pool.filter((s) => (s.height || 0) <= want);
  if (under.length) return bestOf(under);
  const lowestHeight = Math.min(...pool.map((s) => s.height || 0));
  return bestOf(pool.filter((s) => (s.height || 0) === lowestHeight));
}

/**
 * The stream a quality switch to `wantHeight` should land on:
 * pickQuality's height, but at that height an MSE-eligible,
 * decodable twin beats a src-only encode, so the switch is
 * a segment switch whenever the ladder allows one. Among MSE
 * twins the codec ladder decides, so VP9 lands when it carries
 * ranges (the normal case). Falls back to the plain pick when
 * no twin qualifies.
 */
export function pickSwitchStream(streams, wantHeight, { durationSecs = 0, supportedFn = null } = {}) {
  const base = pickQuality(streams, wantHeight);
  if (!base || base.kind === "hls" || !(base.height > 0)) return base;
  const supported = supportedFn || ((s) => streamMseUsable(s));
  const twins = (Array.isArray(streams) ? streams : []).filter(
    (s) => s && s.kind === "dash_pair" && s.url && s.height === base.height &&
      mseEligible(s, durationSecs || (Number(s.approxDurationMs) || 0) / 1000) && supported(s)
  );
  if (twins.length) return bestOf(twins);
  // The plain pick is an MSE encode this engine cannot decode:
  // land on the best decodable encode at the height instead.
  if (streamMseReady(base) && !supported(base)) {
    const decodable = (Array.isArray(streams) ? streams : []).filter(
      (s) => s && s.url && s.height === base.height &&
        !(streamMseReady(s) && !supported(s))
    );
    if (decodable.length) return bestOf(decodable);
  }
  return base;
}

/**
 * Whether a quality switch may still land. A manual pick always
 * may (it is the user's latest word). An Auto switch (ramp,
 * adaptive, stall) may land only while Auto still owns quality
 * AND no newer pick/release superseded the generation it was
 * decided in — an in-flight Auto switch must never land on top
 * of a manual lock picked while it was loading.
 */
export function qualitySwitchAllowed({ manual = false, explicitQuality = false,
  gen = 0, currentGen = 0 } = {}) {
  if (manual) return gen === currentGen;
  return !explicitQuality && gen === currentGen;
}

/** Whether a src re-source should hold the last presented frame
 *  over the element until the new rendition presents: only once
 *  this attach has shown a frame (never the previous video's
 *  frame on a fresh attach) and there is a frame to capture. */
export function frameHoldNeeded({ firstFrameSeen = false, resumeAt = 0,
  videoWidth = 0, readyState = 0 } = {}) {
  return !!firstFrameSeen && (Number(resumeAt) || 0) > 0 &&
    (Number(videoWidth) || 0) > 0 && (Number(readyState) || 0) >= 2;
}

/** hls.js level index for an exact manual pick: the highest level
 *  at or under `height`, else the lowest level there is. -1 when
 *  there are no levels or no height to lock to. */
export function hlsLevelIndexForHeight(levels, height) {
  const list = Array.isArray(levels) ? levels : [];
  const want = Number(height) || 0;
  if (!list.length || !want) return -1;
  let best = -1;
  list.forEach((level, i) => {
    const h = Number(level?.height) || 0;
    if (h > 0 && h <= want && (best < 0 || h >= (Number(list[best]?.height) || 0))) best = i;
  });
  if (best >= 0) return best;
  let lowest = 0;
  list.forEach((level, i) => {
    if ((Number(level?.height) || Infinity) < (Number(list[lowest]?.height) || Infinity)) lowest = i;
  });
  return lowest;
}

/** Highest height a fast-first-frame start may use. */
export const START_MAX_HEIGHT = 720;

/**
 * The start/ramp plan for Auto playback under cap `maxHeight`
 * (0 = highest available). `target` is what pickQuality would have
 * started before. The start cap comes from bandwidth memory
 * (startCapFromBandwidth): a proven-fast connection may start
 * straight at the target (no ramp swap, no swap rebuffer), the
 * default starts at 720p, a proven-slow one at 480p/360p. When the
 * start sits under the target, `ramp` says to switch up once the
 * buffer proves the connection (shouldRamp). A single quality or
 * an HLS-only list never ramps.
 */
export function pickStartQuality(streams, maxHeight, startOpts = {}) {
  const target = pickQuality(streams, maxHeight);
  const cap = Number(startOpts.cap) || START_MAX_HEIGHT;
  const prefer = Number(startOpts.preferHeight) || START_MAX_HEIGHT;
  if (!target || target.kind === "hls" || !(target.height > cap)) {
    return { start: target, target, ramp: false };
  }
  const candidates = (Array.isArray(streams) ? streams : []).filter(
    (s) => s && s.url && s.kind !== "hls" && s.height > 0 &&
      s.height <= cap && s.height < target.height
  );
  if (!candidates.length) {
    // Bandwidth memory says even the target may stall the first
    // frame and nothing sits under the cap: start at the lowest
    // rendition there is rather than the cap pick.
    if (cap < START_MAX_HEIGHT) {
      const lowest = (Array.isArray(streams) ? streams : [])
        .filter((s) => s && s.url && s.kind !== "hls" && s.height > 0)
        .sort((a, b) => a.height - b.height)[0];
      if (lowest && lowest !== target) return { start: lowest, target, ramp: true };
    }
    return { start: target, target, ramp: false };
  }
  const atPrefer = candidates.filter((s) => s.height === prefer);
  const pool = atPrefer.length ? atPrefer : candidates;
  const start = bestOf(pool);
  return { start, target, ramp: start !== target };
}

/** The next-lower rendition under `current` (stream or height), or
 *  null. Same kind preferred so a downshift keeps the audio track. */
export function pickDownshift(streams, current) {
  const height = Number(current?.height ?? current) || 0;
  if (!height) return null;
  const list = (Array.isArray(streams) ? streams : []).filter(
    (s) => s && s.url && s.kind !== "hls" && s.height > 0 && s.height < height
  );
  if (!list.length) return null;
  const sameKind = current?.kind ? list.filter((s) => s.kind === current.kind) : [];
  const pool = sameKind.length ? sameKind : list;
  return bestOf(pool);
}

/**
 * What the stall watchdog should do about a stall of `stallMs`:
 * "proxy" (same stream through the loopback proxy — a direct
 * googlevideo URL can be range-throttled without ever erroring, so
 * waiting for an error event never recovers), "downshift" (Auto
 * quality one step down), or null (keep waiting). Before the first
 * frame, data already flowing slowly means the connection is the
 * limit, so downshift beats restarting the same quality through
 * the proxy; no data at all means the direct path is hanging.
 * An explicit quality pick is never downshifted.
 */
export function stallAction({ mode = "direct", explicit = false, currentHeight = 0,
  lowerHeight = 0, stallMs = 0, firstFrameSeen = false, bufferedAhead = 0,
  sinceLastActionMs = Infinity } = {}) {
  const threshold = firstFrameSeen ? 4000 : 5000;
  if (!(stallMs >= threshold)) return null;
  // One recovery per stall episode, spaced: on the Android src
  // path every downshift is a full re-source (loading + flicker),
  // and the old 4s cadence cascaded 480 -> 360 -> 240 inside one
  // bad patch, each swap throwing away the buffer that was
  // rebuilding. A downshift gets 20s to prove itself; the first
  // action of an episode is never delayed.
  if (firstFrameSeen && mode !== "direct" && sinceLastActionMs < 20000) return null;
  // readyState can sit under 3 while seconds of buffer play fine;
  // that is not a stall and must never downshift quality silently.
  if (firstFrameSeen && bufferedAhead >= 2) return null;
  const canDownshift = !explicit && lowerHeight > 0 && lowerHeight < currentHeight;
  if (!firstFrameSeen && bufferedAhead > 0.5 && canDownshift) return "downshift";
  if (mode === "direct") return "proxy";
  if (canDownshift) return "downshift";
  return null;
}

/**
 * Whether an MSE start that never presented a frame should give
 * up to the src-swap fallback: segment data has arrived (2s+
 * buffered ahead of the playhead) but the decoder still has not
 * presented in 10s — decode is broken on this engine (the Android
 * WebView phone report), not the connection. A slow connection
 * buffers nothing and must not trip this; the pump's no-progress
 * guard and fetch-failure path own that case. The 5s stall
 * downshift gets its chance first; this is the bounded end.
 */
export function mseStallFallback({ mode = "", firstFrameSeen = false,
  stallMs = 0, bufferedAhead = 0 } = {}) {
  return mode === "mse" && !firstFrameSeen &&
    stallMs >= 10000 && bufferedAhead >= 2;
}

/** Seconds buffered ahead of `t`. `ranges` is a TimeRanges or an
 *  array of [start, end] pairs (tests). */
export function bufferedAheadAt(ranges, t) {
  if (!ranges) return 0;
  const pairs = [];
  if (Array.isArray(ranges)) {
    for (const r of ranges) if (Array.isArray(r)) pairs.push(r);
  } else if (typeof ranges.length === "number" && ranges.start && ranges.end) {
    for (let i = 0; i < ranges.length; i++) {
      try { pairs.push([ranges.start(i), ranges.end(i)]); } catch { /* ignore */ }
    }
  }
  let ahead = 0;
  for (const [s, e] of pairs) {
    if (t >= s - 0.25 && e > t) ahead = Math.max(ahead, e - t);
  }
  return ahead;
}

/**
 * Whether the pending quality ramp may fire now. The swap throws
 * away the buffered video and rebuffers at the higher bitrate, so
 * it only fires when the buffer proves headroom (8s+ ahead early,
 * or 4s+ after a longer stretch); otherwise playback stays at the
 * start quality instead of swapping into a stall. Never after an
 * explicit user pick, never twice, and not near the end where the
 * switch would cost more than it gains.
 * A non-seamless ramp (no MSE segment switch: progressive/HLS or
 * MSE latched off) re-points video.src, which paints black until
 * the new rendition presents — firing it 2s in read as start
 * flicker. Those wait for a longer stable stretch and a deeper
 * buffer; the seamless MSE switch keeps the early thresholds.
 */
export function shouldRamp({ explicit = false, ramped = false, paused = false, ended = false,
  seamless = true, playedSecs = 0, bufferedAhead = 0, currentTime = 0, duration = 0,
  fastRamp = false } = {}) {
  if (explicit || ramped || paused || ended) return false;
  if (duration > 0 && duration - currentTime < 20) return false;
  if (!seamless) return playedSecs >= 8 && bufferedAhead >= 12;
  // Android starts low on purpose (instant first frame); a
  // seamless segment switch costs no rebuffer, so climb as soon
  // as the buffer proves the link instead of sitting at 480p.
  if (fastRamp) {
    if (playedSecs >= 1 && bufferedAhead >= 4) return true;
    if (playedSecs >= 6 && bufferedAhead >= 2.5) return true;
    return false;
  }
  if (playedSecs >= 2 && bufferedAhead >= 8) return true;
  if (playedSecs >= 15 && bufferedAhead >= 4) return true;
  return false;
}

/** hls.js buffer policy (research item 17, AniFam's shape): buffer
 *  up to a minute ahead, prefetch the first fragment, and never
 *  fetch a level larger than the player on screen. */
export const HLS_BUFFER_CONFIG = {
  enableWorker: true,
  // RAM trim: 30s ahead / 20s back / 48MB cap (was 60/60/96MB).
  // Live HLS still rides out network dips; the old policy held up
  // to ~96MB of segments for no visible gain.
  maxBufferLength: 30,
  maxMaxBufferLength: 45,
  maxBufferSize: 48 * 1000 * 1000,
  backBufferLength: 20,
  startFragPrefetch: true,
  capLevelToPlayerSize: true,
};

/** The SponsorBlock segment covering time `t` (seconds), or null. */
export function coveringSegment(segments, t) {
  if (!Array.isArray(segments)) return null;
  for (const seg of segments) {
    if (seg && t >= seg.start - 0.3 && t < seg.end) return seg;
  }
  return null;
}

/** Turning SponsorBlock on mid-play needs a segment fetch when the
 *  watch payload was loaded with it off (empty list) and this video
 *  has not been fetched yet. */
export function sponsorFetchNeeded(on, segments, fetchedFor, videoId) {
  return !!on && !!videoId && fetchedFor !== videoId &&
    (!Array.isArray(segments) || segments.length === 0);
}

/** A readable byte size: "1.2 MB". */
export function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  if (v < 1024 * 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`;
  return `${(v / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Reads the proxy error marker from a 410 body, returning "stream_expired" or null. */
export function proxyErrorMarker(bodyText) {
  try {
    const v = JSON.parse(bodyText);
    return v && v.yt_error ? String(v.yt_error) : null;
  } catch {
    return null;
  }
}

/**
 * Reads at most `want` bytes of a fetch response body, then
 * cancels the rest. A range request answered 200 carries the
 * whole file; arrayBuffer() would download all of it before
 * returning the span MSE asked for. Returns exactly the bytes
 * read (short when the body ends early).
 */
export async function readBoundedSpan(res, want) {
  const reader = res?.body?.getReader?.();
  if (!reader) {
    const body = new Uint8Array(await res.arrayBuffer());
    return body.slice(0, want);
  }
  const parts = [];
  let got = 0;
  try {
    while (got < want) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value?.length) {
        parts.push(value.length > want - got ? value.slice(0, want - got) : value);
        got += parts[parts.length - 1].length;
      }
    }
  } finally {
    if (got >= want) {
      try { await reader.cancel(); } catch { /* already closed */ }
    }
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(got);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** A short text for a MediaError (what the <video> element reported). */
export function formatVideoError(err) {
  if (!err) return "no error details";
  const code = err.code || 0;
  const msg = err.message ? String(err.message) : "";
  return msg ? `code ${code}: ${msg}` : `code ${code}`;
}

/** The URL of the selected stream's video part. */
export function streamVideoUrl(proxyResult, stream) {
  if (!proxyResult) return "";
  if (stream && stream.kind === "hls") return proxyResult.hlsUrl || proxyResult.videoUrl || "";
  return proxyResult.videoUrl || "";
}

/** The URL of the selected stream's audio part (dash_pair only). */
export function streamAudioUrl(proxyResult, stream) {
  if (!proxyResult || !stream || stream.kind !== "dash_pair") return null;
  return proxyResult.audioUrl || null;
}

/**
 * Audio-only mode needs a standalone audio URL to point the
 * <video> element at: a dash_pair stream's own audio part, or a
 * picked dub track's override URL (which also makes a
 * progressive/HLS picture eligible — the dub is separate already).
 * A progressive/HLS stream with no override carries its sound
 * inside the video bytes, so audio-only is honestly refused there
 * instead of downloading video and calling it audio.
 */
export function audioOnlyEligible(stream, overrideUrl) {
  if (overrideUrl) return true;
  return !!(stream && stream.kind === "dash_pair" && stream.audioUrl);
}

/**
 * The audio URL audio-only playback sources: the dub override
 * first (it is the voice the user picked; the proxy registration
 * only knows the stream's original audio), then the proxy's audio
 * URL, then the direct dash_pair audioUrl. Null when ineligible.
 */
export function audioOnlySourceUrl(proxyResult, stream, overrideUrl) {
  if (overrideUrl) return overrideUrl;
  return streamAudioUrl(proxyResult, stream) ||
    (stream && stream.kind === "dash_pair" ? stream.audioUrl || null : null);
}


/* ---------------- audio tracks (Feature 5/21) ---------------- */

/** Readable language name for a code ("hi" -> "Hindi"), else the code. */
export function languageName(code) {
  const c = String(code || "").trim();
  if (!c) return "";
  try {
    const name = new Intl.DisplayNames(["en"], { type: "language" }).of(c.replace("_", "-"));
    if (name && name.toLowerCase() !== c.toLowerCase()) return name;
  } catch { /* unknown code: fall through */ }
  return c;
}

/**
 * Normalises the backend's audio tracks (watch payload
 * `audioTracks: [{id, language, displayName, isOriginal,
 * isAutoDubbed, url?}]`) plus any per-stream track ids into one
 * list, Original first, then the rest in payload order. A track is
 * playable when it carries its own `url`/`audioUrl` or when a
 * stream names it (`audioTrackId`); metadata-only tracks still
 * list, and switching to one is reported honestly instead of faked.
 */
export function normalizeAudioTracks(tracks, streams) {
  const out = [];
  const seen = new Set();
  const push = (t) => {
    if (!t || typeof t !== "object") return;
    const id = String(t.id ?? t.audioTrackId ?? t.trackId ?? t.language ?? t.languageCode ?? "");
    if (!id || seen.has(id)) return;
    seen.add(id);
    const language = String(t.language ?? t.languageCode ?? t.lang ?? "");
    out.push({
      id,
      language,
      displayName: String(t.displayName ?? t.name ?? t.label ?? "") || languageName(language) || id,
      isOriginal: !!(t.isOriginal ?? t.original),
      isAutoDubbed: !!(t.isAutoDubbed ?? t.autoDubbed ?? t.isAiDubbed ?? t.aiDubbed),
      url: t.url || t.audioUrl || null,
    });
  };
  (Array.isArray(tracks) ? tracks : []).forEach(push);
  for (const s of Array.isArray(streams) ? streams : []) {
    if (s && (s.audioTrackId || s.audioId)) {
      push({
        id: s.audioTrackId || s.audioId,
        language: s.audioLanguage || s.language,
        displayName: s.audioDisplayName || s.audioName,
        isOriginal: s.audioIsOriginal,
        isAutoDubbed: s.audioIsAutoDubbed,
      });
    }
  }
  // Original first (Shihab: default voice is always Original, and it
  // heads the box); the AI dubs keep payload order behind it.
  return out
    .map((t, i) => [t, i])
    .sort((a, b) => (b[0].isOriginal - a[0].isOriginal) || (a[1] - b[1]))
    .map(([t]) => t);
}

/** The dropdown label for a track: "English · Original", "Hindi · AI dubbed". */
export function audioTrackLabel(track) {
  if (!track) return "";
  const name = track.displayName || languageName(track.language) || track.id || "Audio";
  if (track.isOriginal) return `${name} · Original`;
  if (track.isAutoDubbed) return `${name} · AI dubbed`;
  return name;
}

/**
 * Which track a fresh video starts on: always the Original.
 * A remembered pick is never auto-applied (Shihab's word); only an
 * explicit default-audio setting (`explicitDefaultLanguage`, passed
 * by integration if/when that setting exists) may choose otherwise.
 */
export function defaultAudioTrack(tracks, explicitDefaultLanguage) {
  const list = Array.isArray(tracks) ? tracks : [];
  if (!list.length) return null;
  if (explicitDefaultLanguage) {
    const base = (c) => String(c || "").trim().toLowerCase().replace("_", "-").split("-")[0];
    const want = base(explicitDefaultLanguage);
    const hit = list.find((t) => base(t.language) === want);
    if (hit) return hit;
  }
  return list.find((t) => t.isOriginal) || list.find((t) => !t.isAutoDubbed) || list[0];
}

/** The stream at `height` that carries audio track `trackId`, or null. */
export function streamForAudioTrack(streams, trackId, height) {
  const list = (Array.isArray(streams) ? streams : []).filter(
    (s) => s && s.url && String(s.audioTrackId ?? s.audioId ?? "") === String(trackId)
  );
  if (!list.length) return null;
  return pickQuality(list, height || 0) || list[0];
}

/* ---------------- subtitle delay (Feature 15) ---------------- */

export const SUBTITLE_DELAY_STEP_MS = 100;
export const SUBTITLE_DELAY_MAX_MS = 10000;

/** Clamps a subtitle offset to whole 10ms steps within +/-10s. */
export function clampSubtitleDelay(ms) {
  const v = Math.round((Number(ms) || 0) / 10) * 10;
  return Math.max(-SUBTITLE_DELAY_MAX_MS, Math.min(SUBTITLE_DELAY_MAX_MS, v));
}

/** "+250 ms" / "-100 ms" / "0 ms" for the G/H toast. */
export function formatSubtitleDelay(ms) {
  const v = clampSubtitleDelay(ms);
  return v > 0 ? `+${v} ms` : `${v} ms`;
}

const VTT_TIME = /(\d{1,2}:)?(\d{2}):(\d{2})[.,](\d{3})/g;
function vttTimeToMs(h, m, s, ms) {
  return ((Number(h ? h.slice(0, -1) : 0) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms);
}
function msToVttTime(total) {
  const t = Math.max(0, Math.round(total));
  const h = Math.floor(t / 3600000);
  const m = Math.floor((t % 3600000) / 60000);
  const s = Math.floor((t % 60000) / 1000);
  const ms = t % 1000;
  const pad = (x, n = 2) => String(x).padStart(n, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms, 3)}`;
}

/** Shifts every cue timing in a WebVTT document by `offsetMs`. */
export function shiftVtt(vtt, offsetMs) {
  const off = clampSubtitleDelay(offsetMs);
  if (!off) return String(vtt || "");
  return String(vtt || "").replace(
    /^((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}\s+-->\s+(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})/gm,
    (line) => line.replace(VTT_TIME, (_m, h, m, s, ms) => msToVttTime(vttTimeToMs(h, m, s, ms) + off))
  );
}

/**
 * Applies `offsetMs` to live TextTrack cues. Each cue's original
 * timing is remembered on first sight, so re-applying (or resetting
 * to 0) is exact and never accumulates. Returns cues shifted.
 */
export function applySubtitleDelayToCues(cues, offsetMs) {
  const off = clampSubtitleDelay(offsetMs) / 1000;
  let n = 0;
  for (const cue of cues || []) {
    if (!cue || typeof cue.startTime !== "number") continue;
    if (!cue.__ytOrigTimes) cue.__ytOrigTimes = { start: cue.startTime, end: cue.endTime };
    const { start, end } = cue.__ytOrigTimes;
    try {
      cue.startTime = Math.max(0, start + off);
      cue.endTime = Math.max(cue.startTime + 0.01, end + off);
      n++;
    } catch { /* read-only cue in some engines: skip */ }
  }
  return n;
}

/* ---------------- storyboard (Speed 19) ---------------- */

/**
 * Normalises a storyboard spec into levels:
 * [{template, width, height, columns, rows, count, intervalSecs}].
 * Accepts the backend object shapes ({levels:[...]}, {sheets:[...]},
 * a single level) and YouTube's raw spec string
 * ("<template>|<w>#<h>#<count>#<cols>#<rows>#<intervalMs>#<name>#<sigh>|...").
 */
export function normalizeStoryboard(spec) {
  if (!spec) return [];
  if (typeof spec === "string") {
    const parts = spec.split("|");
    const base = parts[0] || "";
    if (!base.includes("$")) return [];
    const levels = [];
    parts.slice(1).forEach((part, i) => {
      const f = part.split("#");
      const width = Number(f[0]) || 0;
      const height = Number(f[1]) || 0;
      const count = Number(f[2]) || 0;
      const columns = Number(f[3]) || 1;
      const rows = Number(f[4]) || 1;
      const intervalMs = Number(f[5]) || 0;
      if (!width || !height || !count) return;
      // $L is the level index; the sigh in f[7] replaces $N's suffix
      // in some specs — keep the template as sent and fill $L/$N/$M.
      levels.push({
        template: base.replace(/\$L/g, String(i)),
        width, height, count, columns, rows,
        intervalSecs: intervalMs > 0 ? intervalMs / 1000 : 0,
      });
    });
    return levels;
  }
  const rawLevels = Array.isArray(spec)
    ? spec
    : Array.isArray(spec.levels) ? spec.levels
    : Array.isArray(spec.sheets) || spec.template || spec.urlTemplate || spec.url
      ? [spec]
      : [];
  const levels = [];
  for (const l of rawLevels) {
    if (!l || typeof l !== "object") continue;
    const sheets = Array.isArray(l.sheets) ? l.sheets.filter(Boolean) : null;
    const template = l.template || l.urlTemplate || l.url || (sheets && sheets.length === 1 ? sheets[0] : null);
    const width = Number(l.width ?? l.frameWidth ?? l.thumbnailWidth) || 0;
    const height = Number(l.height ?? l.frameHeight ?? l.thumbnailHeight) || 0;
    const columns = Number(l.columns ?? l.cols ?? l.columnsPerSheet) || 1;
    const rows = Number(l.rows ?? l.rowsPerSheet) || 1;
    const count = Number(l.count ?? l.frameCount ?? l.totalFrames ?? l.thumbnailCount) ||
      (sheets ? sheets.length * columns * rows : 0);
    const intervalSecs = Number(l.intervalSecs ?? l.interval ?? l.frameIntervalSecs) ||
      (Number(l.intervalMs) ? Number(l.intervalMs) / 1000 : 0) ||
      (Number(l.durationPerFrameMs) ? Number(l.durationPerFrameMs) / 1000 : 0);
    if (!width || !height || (!template && !sheets)) continue;
    levels.push({ template, sheets, width, height, columns, rows, count, intervalSecs });
  }
  return levels;
}

/** Picks the storyboard level closest to a 160px-wide preview. */
export function pickStoryboardLevel(levels) {
  const list = Array.isArray(levels) ? levels : [];
  if (!list.length) return null;
  return list.reduce((best, l) =>
    Math.abs(l.width - 160) < Math.abs(best.width - 160) ? l : best, list[0]);
}

/**
 * The sprite cell for time `t`: {url, x, y, width, height, columns,
 * rows, frameIndex, sheetIndex} or null when no usable spec. The
 * frame interval comes from the level, else duration/count.
 */
export function storyboardFrameAt(spec, t, duration) {
  const level = pickStoryboardLevel(normalizeStoryboard(spec));
  if (!level) return null;
  const interval = level.intervalSecs > 0
    ? level.intervalSecs
    : duration > 0 && level.count > 0 ? duration / level.count : 0;
  if (!interval) return null;
  const maxFrame = level.count > 0 ? level.count - 1 : Infinity;
  const frameIndex = Math.max(0, Math.min(maxFrame, Math.floor((Number(t) || 0) / interval)));
  const perSheet = Math.max(1, level.columns * level.rows);
  const sheetIndex = Math.floor(frameIndex / perSheet);
  const inSheet = frameIndex % perSheet;
  let url = null;
  if (level.sheets && level.sheets[sheetIndex]) url = level.sheets[sheetIndex];
  else if (level.template) {
    url = String(level.template)
      .replace(/\$N/g, String(sheetIndex))
      .replace(/\$M/g, String(sheetIndex))
      .replace(/\{sheet\}/g, String(sheetIndex))
      .replace(/\{index\}/g, String(sheetIndex));
  }
  if (!url) return null;
  return {
    url,
    x: (inSheet % level.columns) * level.width,
    y: Math.floor(inSheet / level.columns) * level.height,
    width: level.width,
    height: level.height,
    columns: level.columns,
    rows: level.rows,
    frameIndex,
    sheetIndex,
  };
}

/* ---------------- chapters + heatmap (Speed 20) ---------------- */

/**
 * Normalises chapters ([{title, startSecs|start|startTime,
 * endSecs?}]) sorted, deduped, ends filled from the next start
 * (or `duration`). Fewer than two chapters is not a chapter list.
 */
export function normalizeChapters(chapters, duration) {
  const list = (Array.isArray(chapters) ? chapters : [])
    .map((c) => {
      if (!c || typeof c !== "object") return null;
      const start = Number(c.startSecs ?? c.start ?? c.startTime ??
        (Number(c.startMs ?? c.startMillis) ? Number(c.startMs ?? c.startMillis) / 1000 : NaN));
      if (!Number.isFinite(start) || start < 0) return null;
      const endRaw = Number(c.endSecs ?? c.end ?? c.endTime ??
        (Number(c.endMs ?? c.endMillis) ? Number(c.endMs ?? c.endMillis) / 1000 : NaN));
      return {
        title: String(c.title ?? c.name ?? c.label ?? "").trim() || "Chapter",
        start,
        end: Number.isFinite(endRaw) && endRaw > start ? endRaw : null,
        thumbnail: c.thumbnail || c.thumbnailUrl || null,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start)
    .filter((c, i, a) => i === 0 || c.start - a[i - 1].start > 0.5);
  if (list.length < 2) return [];
  list.forEach((c, i) => {
    if (c.end == null) c.end = i + 1 < list.length ? list[i + 1].start : (duration > 0 ? duration : c.start);
  });
  return list;
}

/** The chapter covering `t`, or null. */
export function chapterAt(chapters, t) {
  const list = Array.isArray(chapters) ? chapters : [];
  let hit = null;
  for (const c of list) {
    if (t >= c.start) hit = c;
    else break;
  }
  return hit && (hit.end == null || t < hit.end || hit === list[list.length - 1]) ? hit : null;
}

/**
 * Normalises most-replayed heatmap data to [{start, end, value}]
 * with value 0..1. Accepts marker objects ({startSecs, endSecs,
 * intensity|value|score}), {points|markers|buckets:[...]}, or a
 * plain number array spread over `duration`.
 */
export function normalizeHeatmap(heatmap, duration) {
  let raw = heatmap;
  if (raw && !Array.isArray(raw)) raw = raw.points || raw.markers || raw.buckets || raw.data || [];
  if (!Array.isArray(raw) || !raw.length) return [];
  const dur = Number(duration) || 0;
  const points = raw.map((p, i) => {
    if (typeof p === "number") {
      const span = dur > 0 ? dur / raw.length : 1;
      return { start: i * span, end: (i + 1) * span, value: p };
    }
    if (!p || typeof p !== "object") return null;
    const start = Number(p.startSecs ?? p.start ?? p.startTime ??
      (Number(p.startMs ?? p.startMillis) ? Number(p.startMs ?? p.startMillis) / 1000 : NaN));
    const endRaw = Number(p.endSecs ?? p.end ?? p.endTime ??
      (Number(p.endMs ?? p.endMillis) ? Number(p.endMs ?? p.endMillis) / 1000 : NaN));
    const value = Number(p.intensity ?? p.value ?? p.score ?? p.heat ?? p.normalizedIntensity);
    if (!Number.isFinite(start) || !Number.isFinite(value)) return null;
    return { start, end: Number.isFinite(endRaw) && endRaw > start ? endRaw : start + 1, value };
  }).filter(Boolean);
  if (!points.length) return [];
  const max = Math.max(...points.map((p) => p.value), 0);
  if (max <= 0) return [];
  // Values already 0..1 keep their scale; larger scales normalise.
  const scale = max > 1 ? max : 1;
  return points.map((p) => ({ ...p, value: Math.max(0, Math.min(1, p.value / scale)) }));
}

/** SVG path (viewBox 0 0 100 100, preserveAspectRatio="none") for the heatmap. */
export function heatmapPath(points, duration) {
  const list = Array.isArray(points) ? points : [];
  const dur = Number(duration) > 0
    ? Number(duration)
    : list.length ? Math.max(...list.map((p) => p.end)) : 0;
  if (!list.length || !dur) return "";
  const x = (t) => Math.max(0, Math.min(100, (t / dur) * 100)).toFixed(2);
  const y = (v) => (100 - Math.max(0, Math.min(1, v)) * 92 - 2).toFixed(2);
  let d = `M ${x(list[0].start)} 100 L ${x(list[0].start)} ${y(list[0].value)}`;
  for (const p of list) {
    d += ` L ${x((p.start + p.end) / 2)} ${y(p.value)} L ${x(p.end)} ${y(p.value)}`;
  }
  return `${d} L ${x(list[list.length - 1].end)} 100 Z`;
}

/* ---------------- bandwidth memory (Speed 23) ---------------- */

export const BANDWIDTH_KEY = "yt.bandwidth";

/** Rough stream bitrates (kbps) by height, for throughput estimates. */
export function approxBitrateKbps(height, stream) {
  const declared = Number(stream?.bitrateKbps ?? (Number(stream?.bitrate) > 10000 ? Number(stream.bitrate) / 1000 : stream?.bitrate));
  // A dash_pair rung carries its audio separately; Auto must budget
  // video + audio or it overestimates what the link can sustain.
  const audio = Number(stream?.audioBitrate) > 10000
    ? Number(stream.audioBitrate) / 1000
    : (Number(stream?.audioBitrate) || 0);
  if (declared > 0) return declared + audio;
  const h = Number(height) || 0;
  if (h >= 2160) return 16000;
  if (h >= 1440) return 9000;
  if (h >= 1080) return 5000;
  if (h >= 720) return 2800;
  if (h >= 480) return 1400;
  if (h >= 360) return 800;
  if (h > 0) return 450;
  return 1400;
}

/* ---------------- playback truth (quality label honesty) ---------------- */

/**
 * What is actually playing vs what the stream claims: declared
 * height/width/bitrate/mime next to the decoded frame size
 * (video.videoWidth/Height) and dropped frames
 * (getVideoPlaybackQuality). `mismatch` is true when the decoded
 * short side disagrees with the declared height by >10% — the
 * label is then lying (or the backend height is), and the menu /
 * diagnostics must say so instead of repeating the claim.
 */
export function playbackTruth({ stream = null, videoWidth = 0, videoHeight = 0,
  droppedFrames = null, totalFrames = null, mode = "" } = {}) {
  const streamHeight = Number(stream?.height) || 0;
  const actualWidth = Number(videoWidth) || 0;
  const actualHeight = Number(videoHeight) || 0;
  const shortSide = actualWidth && actualHeight ? Math.min(actualWidth, actualHeight) : 0;
  const mime = String(stream?.mime || "");
  const codec = (mime.match(/codecs="?([^";]+)/) || [])[1] || mime.split(";")[0] || "";
  return {
    mode: mode || "",
    streamHeight,
    streamWidth: Number(stream?.width) || 0,
    streamBitrateKbps: streamBitrateKbps(stream),
    mime,
    codec,
    actualWidth,
    actualHeight,
    actualShortSide: shortSide,
    mismatch: !!(streamHeight && shortSide &&
      Math.abs(shortSide - streamHeight) / streamHeight > 0.1),
    droppedFrames: droppedFrames == null ? null : Number(droppedFrames) || 0,
    totalFrames: totalFrames == null ? null : Number(totalFrames) || 0,
  };
}

/** One small line for the settings popup: "1280×720 · 2.4 Mbps ·
 *  avc1.64001F · dropped 3/1200", or the mismatch spelled out. */
export function formatTruthLine(truth) {
  if (!truth || (!truth.actualWidth && !truth.streamHeight)) return "";
  const parts = [];
  if (truth.actualWidth && truth.actualHeight) {
    parts.push(`${truth.actualWidth}×${truth.actualHeight}`);
  } else if (truth.streamHeight) {
    parts.push(`${truth.streamHeight}p stream`);
  }
  if (truth.mismatch) {
    parts.push(`stream claims ${truth.streamHeight}p, picture is ${truth.actualShortSide}p`);
  }
  if (truth.streamBitrateKbps) {
    parts.push(truth.streamBitrateKbps >= 1000
      ? `${(truth.streamBitrateKbps / 1000).toFixed(1)} Mbps`
      : `${truth.streamBitrateKbps} kbps`);
  }
  if (truth.codec) parts.push(truth.codec);
  if (truth.droppedFrames != null && truth.totalFrames) {
    parts.push(`dropped ${truth.droppedFrames}/${truth.totalFrames}`);
  }
  return parts.join(" · ");
}

/**
 * How to correct separate-audio drift (signed seconds, audio minus
 * video): a seek is an audible glitch, so small drift is nudged
 * away with a ±3% rate change and only a large drift earns a seek.
 */
export function audioDriftAction(driftSecs) {
  const d = Number(driftSecs) || 0;
  if (Math.abs(d) > 0.8) return { action: "seek", rateFactor: 1 };
  if (Math.abs(d) > 0.12) {
    return { action: "nudge", rateFactor: d > 0 ? 0.97 : 1.03 };
  }
  return { action: "none", rateFactor: 1 };
}

/**
 * Folds one throughput sample (kbps) into the remembered memory:
 * EMA over samples, plus the last start height that played clean.
 */
export function foldBandwidthSample(memory, sampleKbps, startHeight) {
  const prev = memory && typeof memory === "object" ? memory : {};
  const sample = Number(sampleKbps) || 0;
  const kbps = sample > 0
    ? Math.round(prev.kbps > 0 ? prev.kbps * 0.65 + sample * 0.35 : sample)
    : prev.kbps || 0;
  return {
    kbps,
    samples: (prev.samples || 0) + (sample > 0 ? 1 : 0),
    startHeight: startHeight > 0 ? startHeight : prev.startHeight || 0,
    updatedAt: Date.now(),
  };
}

/**
 * The fast-first-frame start cap the remembered bandwidth earns:
 * a proven fast connection starts straight at 1080p (no ramp
 * swap), a slow one at 360p/480p so the first frame is not a
 * stall. No memory starts at 720p.
 */
export function startCapFromBandwidth(memory) {
  const kbps = Number(memory?.kbps) || 0;
  // No memory: 720p start. The old 480p start guaranteed a ramp
  // swap (a full rebuffer) a few seconds into every video.
  if (!kbps || !(memory?.samples > 0)) return { cap: START_MAX_HEIGHT, preferHeight: 720 };
  // Proven fast enough for 1080p with headroom: start at the cap
  // directly, no ramp swap at all.
  if (kbps >= 6000) return { cap: 1080, preferHeight: 1080 };
  if (kbps >= 2500) return { cap: START_MAX_HEIGHT, preferHeight: 720 };
  if (kbps >= 1200) return { cap: 480, preferHeight: 480 };
  return { cap: 360, preferHeight: 360 };
}

/**
 * Android first-frame start plan from the live connection plus
 * bandwidth memory. The phone starts at the lowest rendition
 * the link clearly carries so the first segment lands at once,
 * then the seamless ramp climbs once the buffer proves the
 * network (shouldRamp fastRamp). Desktop keeps the memory-only
 * plan above. `connection` is navigator.connection-shaped
 * ({ downlink Mbps, effectiveType, saveData }) or null.
 */
export function startCapForConnection(memory, connection, android = false) {
  if (!android) return startCapFromBandwidth(memory);
  const type = String(connection?.effectiveType || "").toLowerCase();
  if (connection?.saveData || type === "slow-2g" || type === "2g") {
    return { cap: 240, preferHeight: 240 };
  }
  if (type === "3g") return { cap: 360, preferHeight: 360 };
  const memoryKbps = memory?.samples > 0 ? Number(memory?.kbps) || 0 : 0;
  const downlinkKbps = Math.round((Number(connection?.downlink) || 0) * 1000);
  // The pessimistic signal wins: a stale fast memory must not
  // start 720p on a link that now reports 1 Mbps, and a rosy
  // downlink must not override measured slow throughput.
  const estimate = memoryKbps && downlinkKbps
    ? Math.min(memoryKbps, downlinkKbps)
    : memoryKbps || downlinkKbps;
  if (!estimate) return { cap: 480, preferHeight: 480 };
  if (estimate >= 6000 && memoryKbps >= 6000) return { cap: 720, preferHeight: 720 };
  if (estimate >= 2500) return { cap: 480, preferHeight: 480 };
  if (estimate >= 1200) return { cap: 360, preferHeight: 360 };
  return { cap: 240, preferHeight: 240 };
}

/**
 * Throughput (kbps) one buffer-growth sample proves, or 0 when the
 * sample says nothing about capacity: when the buffer is deep and
 * only grows at playback speed, Chromium has stopped downloading
 * ahead (its buffer cap), so the sample would read as the current
 * rendition's bitrate and drag the memory down to it — the start
 * cap could then never be earned. A sample counts when download
 * outpaces playback, or when the buffer is thin (download-bound).
 * Download clearly slower than playback (ratio < 0.9) also counts
 * however deep the buffer is: an idle capped download grows the
 * buffer end at playback speed, never slower, so a slow ratio is
 * genuine capacity evidence — discarding it left Auto reacting to
 * a collapsed network only once the buffer had drained.
 */
export function bandwidthSampleKbps({ gainedSecs = 0, wallSecs = 0, bufferedAhead = 0,
  height = 0, stream = null } = {}) {
  if (!(wallSecs > 0) || !(gainedSecs > 0.2)) return 0;
  const ratio = gainedSecs / wallSecs;
  // Paced download (buffer grows at playback speed) proves
  // nothing about capacity at ANY buffer depth: googlevideo
  // paces a bounded span and Chromium stops running ahead long
  // before the old 10s guard, so the sample read as exactly the
  // current bitrate, dragged the EMA under it, and Auto
  // downshifted on a healthy link — on Android each downshift
  // is a src re-source, i.e. the reported loading + flicker.
  // Only outpacing (>1.15) or genuinely slower (<0.9) counts.
  if (ratio >= 0.9 && ratio < 1.15) return 0;
  const kbps = Math.round(ratio * approxBitrateKbps(height, stream));
  return kbps >= 150 && kbps <= 80000 ? kbps : 0;
}

export function readBandwidthMemory(store) {
  try {
    const raw = (store || localStorage).getItem(BANDWIDTH_KEY);
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === "object" ? v : null;
  } catch { return null; }
}

export function writeBandwidthMemory(memory, store) {
  try { (store || localStorage).setItem(BANDWIDTH_KEY, JSON.stringify(memory)); } catch { /* ignore */ }
}

/* ---------------- QoE (Speed 24) ---------------- */

export const QOE_KEY = "yt.qoe";
export const QOE_RING_MAX = 20;

/** A fresh QoE session record for one attachPlayer run. */
export function createQoeSession(fields = {}) {
  return {
    videoId: fields.videoId || null,
    startedAt: new Date().toISOString(),
    startHeight: fields.startHeight || 0,
    targetHeight: fields.targetHeight || 0,
    firstFrameMs: null,
    rebufferCount: 0,
    rebufferMs: 0,
    qualitySwitches: [],
    audioSwitches: 0,
    audioSeeks: 0,
    actualWidth: 0,
    actualHeight: 0,
    streamWidth: 0,
    streamBitrateKbps: 0,
    codec: "",
    mismatch: false,
    droppedFrames: null,
    totalFrames: null,
    endedAt: null,
  };
}

/** Appends a finished session to the ring, capped at QOE_RING_MAX. */
export function pushQoeRing(ring, session) {
  const list = Array.isArray(ring) ? [...ring] : [];
  list.push(session);
  return list.slice(-QOE_RING_MAX);
}

export function readQoeRing(store) {
  try {
    const raw = (store || localStorage).getItem(QOE_KEY);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

/**
 * Plays `streams` (StreamChoice list) through `videoEl`.
 *
 * Returns a controller:
 *   { stop(), setQuality(maxHeight), getTime(), duration }
 * `opts`: { onExpired(), onSponsorSkip(segment), onError(e), youtube,
 * sponsorSegments, sponsorBlock: bool, maxHeight }
 */
/** Where the held <audio> must sit when the first video frame is
 *  presented: the video's own timestamp, or null when it is already
 *  there. The audio was paused/silent until this moment, so this
 *  one alignment is never heard as a restart. */
export function firstFrameAudioSync(videoTime, audioTime) {
  const v = Number(videoTime) || 0;
  const a = Number(audioTime) || 0;
  return Math.abs(a - v) > 0.05 ? v : null;
}

export async function attachPlayer(videoEl, audioEl, streams, opts) {
  const api = opts.youtube || window.youtube;
  let stopped = false;
  let hls = null;
  let currentAudioEl = audioEl || null;
  let sponsorSegments = Array.isArray(opts.sponsorSegments) ? opts.sponsorSegments : [];
  let sponsorOn = opts.sponsorBlock !== false;
  const sponsorVideoId = opts.videoId || opts.watch?.details?.id || appState.videoId || null;
  let sponsorFetchedFor = sponsorSegments.length ? sponsorVideoId : null;
  let sponsorFetching = null;
  const checkSponsorSkip = () => {
    if (!sponsorOn || stopped || videoEl.paused) return;
    // Overlapping segments: a muted category covering the playhead
    // must not shield an enabled one underneath. Skip to the
    // furthest end among enabled covering segments.
    const t = videoEl.currentTime || 0;
    const enabled = (Array.isArray(sponsorSegments) ? sponsorSegments : [])
      .filter((seg) => seg && t >= seg.start - 0.3 && t < seg.end &&
        !(opts.sponsorSegmentEnabled && !opts.sponsorSegmentEnabled(seg)));
    if (!enabled.length) return;
    const seg = enabled.reduce((a, b) => (b.end > a.end ? b : a));
    videoEl.currentTime = seg.end + 0.01;
    if (currentAudioEl && !audioOnly) currentAudioEl.currentTime = seg.end + 0.01;
    opts.onSponsorSkip && opts.onSponsorSkip(seg);
  };
  // Live apply: toggling SponsorBlock on (player menu, Settings, or
  // PiP) fetches this video's segments when the payload had none,
  // then skips at once if playback is already inside one. Toggling
  // off stops skipping immediately; segments stay for a re-toggle.
  const ensureSponsorSegments = () => {
    if (!sponsorFetchNeeded(sponsorOn, sponsorSegments, sponsorFetchedFor, sponsorVideoId)) return;
    if (sponsorFetching || !api?.sponsorblock) return;
    sponsorFetching = Promise.resolve()
      .then(() => api.sponsorblock(sponsorVideoId))
      .then((segments) => {
        sponsorFetchedFor = sponsorVideoId;
        if (Array.isArray(segments)) {
          sponsorSegments = segments;
          opts.onSponsorSegments && opts.onSponsorSegments(segments);
        }
        checkSponsorSkip();
      })
      .catch(() => { sponsorFetchedFor = sponsorVideoId; })
      .finally(() => { sponsorFetching = null; });
  };
  const offSponsorBlock = onSponsorBlockChange((on) => {
    sponsorOn = !!on;
    if (sponsorOn) ensureSponsorSegments();
  });
  // No fetch at attach: the watch payload already asked SponsorBlock
  // when it was on at load; an empty list then means "none", and
  // re-asking per video would double that traffic for nothing.
  // Fast first frame: start low, ramp to the cap once stable. An
  // explicit setQuality() pick (player popup) cancels the ramp.
  // Watch-payload extras (audio tracks / storyboard / chapters /
  // heatmap). Integration may pass them in opts; until chrome does,
  // they are read from the watch payload the watch page already
  // stored in state.watch. Missing fields degrade to no picker /
  // clone-frame preview / plain seekbar.
  const watchPayload = opts.watch || appState.watch || {};
  const extras = {
    audioTracks: opts.audioTracks || watchPayload.audioTracks || watchPayload.details?.audioTracks || null,
    storyboard: opts.storyboard || watchPayload.storyboard || watchPayload.storyboardSpec ||
      watchPayload.details?.storyboard || null,
    chapters: opts.chapters || watchPayload.chapters || watchPayload.details?.chapters || null,
    heatmap: opts.heatmap || watchPayload.heatmap || watchPayload.mostReplayed ||
      watchPayload.details?.heatmap || watchPayload.details?.mostReplayed || null,
  };
  let audioTracks = normalizeAudioTracks(extras.audioTracks, streams);
  // Settings -> Player preferred audio (feature 10): "original"
  // (default) resolves to null and the Original track starts; a
  // language pick starts that dub when the video has one.
  const resolveDefaultAudioLanguage = () =>
    opts.defaultAudioLanguage ?? preferredAudioLanguage(readPlayerPrefs());
  // Default voice is Original on a new video unless Settings ->
  // Player names a preferred language; a remembered per-video pick
  // (yt.audio-language) is recorded only, never auto-applied.
  // PiP handoff passes the live pick for the SAME video; a fresh
  // watch passes none and starts on Original.
  let selectedAudio =
    audioTracks.find((t) => opts.selectedAudioTrackId && t.id === String(opts.selectedAudioTrackId)) ||
    defaultAudioTrack(audioTracks, resolveDefaultAudioLanguage());
  let subtitleDelayMs = (() => {
    try { return clampSubtitleDelay(Number(localStorage.getItem("yt.subtitle-delay-ms")) || 0); }
    catch { return 0; }
  })();
  // Separate-audio-over-progressive/HLS: the video element's own
  // audio is muted and the picked track plays on the audio element.
  let separateAudio = false;
  // Audio-only mode: the <video> element itself sources the audio
  // stream (mode "audio"), the separate <audio> element is cleared
  // and every sync/quality/error path that would resurrect it or
  // re-source video is guarded on this flag. currentStream keeps
  // naming the video rendition so turning it off reloads that
  // rendition and the height getter keeps its label.
  let audioOnly = false;
  let audioOnlySeq = 0;
  let audioOnlyEntering = null;
  // The user's mute, from prefs — never from the reused element:
  // a previous separate-audio (dub) session force-mutes the video
  // element, and reading that back made the next video silent.
  let userMuted = (() => {
    try {
      const prefs = JSON.parse(localStorage.getItem("youtube.player.prefs")) || {};
      if (typeof prefs.muted === "boolean") return prefs.muted;
    } catch { /* ignore */ }
    return !!videoEl.muted;
  })();
  const bandwidthMemory = readBandwidthMemory();
  const startPlanOpts = opts.startCap
    ? { cap: opts.startCap, preferHeight: opts.startPreferHeight }
    : startCapForConnection(
        bandwidthMemory,
        typeof navigator !== "undefined" ? navigator.connection : null,
        isAndroid(),
      );
  const streamsForTrack = (trackId) => {
    const list = (Array.isArray(streams) ? streams : []).filter(
      (s) => s && String(s.audioTrackId ?? s.audioId ?? "") === String(trackId)
    );
    return list.length ? list : null;
  };
  const planStreams = (selectedAudio && streamsForTrack(selectedAudio.id)) || streams;
  const qoe = createQoeSession({
    videoId: opts.videoId || watchPayload.details?.id || appState.videoId || null,
  });
  if (typeof window !== "undefined") {
    window.youtubeQoe = () => ({ current: { ...qoe }, history: readQoeRing() });
  }
  const noteQoe = (type, fields) => {
    try { if (attemptIdRef.id != null) notePlayback(attemptIdRef.id, type, fields); } catch { /* ignore */ }
    try { opts.onQoe && opts.onQoe({ ...qoe }); } catch { /* ignore */ }
    try {
      if (typeof window !== "undefined" && typeof window.__youtubeQoeHook === "function") {
        window.__youtubeQoeHook({ ...qoe });
      }
    } catch { /* ignore */ }
  };
  const attemptIdRef = { id: null };
  // Preferred quality: 0 = Auto (ceiling 1080p), a number is a
  // manual cap. Mutable: a Settings change mid-video re-caps the
  // playing engine via QUALITY_PREF_EVENT instead of next-video.
  let qualityPref = normalizeQualityPref(opts.maxHeight);
  const capHeight = () => qualityCapHeight(qualityPref);
  const plan = pickStartQuality(planStreams, capHeight(), startPlanOpts);
  qoe.startHeight = plan.start ? plan.start.height || 0 : 0;
  qoe.targetHeight = plan.target ? plan.target.height || 0 : 0;
  let currentStream = plan.start;
  // Android plays on the src-swap path (load() skips MSE there), so
  // the post-start ramp is a full <video> re-source: the harness
  // measured 3-4 s of emptied element (black/held frame) 8 s into
  // every video, then the bandwidth engine immediately stepped the
  // 1080p ramp back down to 720p — the "plays a little, then
  // flickers" phone report. No start ramp there: the connection
  // plan picks the rendition, and Auto may still step DOWN on a
  // link that cannot carry it. Desktop MSE keeps the seamless ramp.
  let rampTarget = plan.ramp && !isAndroid() ? plan.target : null;
  let explicitQuality = false;
  // The exact height of the manual pick (HLS level lock), and a
  // generation bumped by every manual pick / Auto release: Auto
  // switches decided in an older generation may not land.
  let explicitHeight = 0;
  let qualityGen = 0;
  // Last quality change of any kind (ramp/adaptive/stall/manual):
  // the adaptive cooldowns run from here, attach included, so the
  // start plan gets its chance before adaptation argues with it.
  let lastQualitySwitchAt = Date.now();
  // Direct throughput from timed MSE segment fetches (kbps EMA).
  // Unlike buffer growth this stays measurable with a full buffer:
  // the pump keeps fetching segments as the playhead advances, and
  // each fetch's bytes/time is the connection's real speed. It is
  // what lets Auto climb back after a network recovery instead of
  // sticking under the cap on a stale estimate.
  let fetchKbpsEma = 0;
  let ramped = false;
  let playedSecs = 0;
  let lastTickTime = null;
  let firstFrameSeen = false;
  const attachStartedAt = typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
  let attemptId = null;
  try {
    attemptId = startPlaybackAttempt({
      source: "youtube",
      kind: currentStream ? currentStream.kind : null,
      startHeight: currentStream ? currentStream.height || 0 : 0,
      startWidth: currentStream ? currentStream.width || 0 : 0,
      startBitrateKbps: streamBitrateKbps(currentStream),
      startMime: currentStream ? currentStream.mime || "" : "",
      targetHeight: plan.target ? plan.target.height || 0 : 0,
      ramp: !!rampTarget,
    });
  } catch { attemptId = null; }
  attemptIdRef.id = attemptId;
  // Every step the playback path takes goes on the attempt record
  // (diagnostics.js), so an exported phone log says which URL, mode
  // and <video> error code stopped it instead of stopping at
  // "opening" with no events.
  const noteAttempt = (type, fields) => {
    try { if (attemptId != null) notePlayback(attemptId, type, fields); } catch { /* diagnostics never breaks playback */ }
  };
  const urlOriginOf = (u) => {
    try { const x = new URL(String(u || ""), "http://invalid.invalid"); return x.origin + x.pathname; } catch { return ""; }
  };
  const mediaErrorInfo = (el) => {
    const e = el && el.error;
    return {
      code: e ? (e.code || 0) : 0,
      message: e ? String(e.message || "") : "",
      readyState: el ? (el.readyState || 0) : 0,
      networkState: el ? (el.networkState || 0) : 0,
    };
  };
  // Fetches two bytes of a media URL from the page itself. Tells the
  // log apart "the element cannot play the bytes" (probe 206, element
  // error) from "the page cannot reach the proxy at all" (probe
  // TypeError / CSP violation).
  const probeMediaUrl = (url) => {
    if (!url || typeof fetch !== "function") return;
    try {
      fetch(url, { headers: { Range: "bytes=0-1" }, cache: "no-store" })
        .then(async (res) => {
          let bytes = null;
          try { bytes = (await res.arrayBuffer()).byteLength; } catch { /* body unreadable */ }
          noteAttempt("probe", { status: res.status, contentType: res.headers.get("content-type") || "", bytes, url: urlOriginOf(url) });
        })
        .catch((e) => noteAttempt("probe", { error: `${e?.name || "Error"}: ${e?.message || e}`, url: urlOriginOf(url) }));
    } catch { /* ignore */ }
  };
  // How the current stream is being loaded: "direct" | "proxy" | "hls".
  let mode = "direct";
  let loadStartedAt = Date.now();
  let waitingSince = null;
  let triedDirectFallback = false;
  // The separate audio track died while the video itself plays: keep
  // the picture and stop touching the dead element.
  let audioFailed = false;
  let audioReloads = 0;
  // opts.onExpired / opts.onError fire once per engine: a second error
  // event from the same failed source must not start a second recovery
  // chain concurrently (two racing engines, duplicate attempts).
  let expiredNotified = false;
  let errorNotified = false;
  let lastStallActionAt = 0;
  // Guards re-entry of the error handler while it switches sources.
  let busy = false;
  // A newer load() supersedes one still awaiting proxy / lazy hls.js.
  let loadSeq = 0;
  // MSE segment engine for dash_pair streams with segment info
  // (yt-mse.js); null on the src-swap / HLS paths. mseFailed
  // latches for the session after an MSE failure fell back to a
  // src swap, so quality switches do not flip-flop between paths
  // (each flip would discard the buffer the switch is avoiding).
  let mse = null;
  let mseFailed = false;
  let switchSeq = 0;
  const proxyCache = new Map(); // stream.url -> Promise<proxy result>

  /* ---- playback truth: declared stream vs decoded picture ---- */
  let lastTruthSig = "";
  const currentTruth = () => {
    let dropped = null, total = null;
    try {
      const q = typeof videoEl.getVideoPlaybackQuality === "function"
        ? videoEl.getVideoPlaybackQuality() : null;
      if (q) { dropped = q.droppedVideoFrames; total = q.totalVideoFrames; }
    } catch { /* not in this engine */ }
    return playbackTruth({
      stream: currentStream, mode,
      videoWidth: videoEl.videoWidth, videoHeight: videoEl.videoHeight,
      droppedFrames: dropped, totalFrames: total,
    });
  };
  const sampleTruth = (reason) => {
    const truth = currentTruth();
    qoe.actualWidth = truth.actualWidth;
    qoe.actualHeight = truth.actualHeight;
    qoe.streamWidth = truth.streamWidth;
    qoe.streamBitrateKbps = truth.streamBitrateKbps;
    qoe.codec = truth.codec;
    qoe.mismatch = truth.mismatch;
    qoe.droppedFrames = truth.droppedFrames;
    qoe.totalFrames = truth.totalFrames;
    // Note only changes (a switch landing, a mismatch appearing):
    // the attempt log is capped and must keep the events that
    // explain a glitch, not a 5s heartbeat.
    const sig = [truth.streamHeight, truth.actualWidth, truth.actualHeight,
      truth.mismatch, truth.mode].join("|");
    if (sig !== lastTruthSig && (truth.actualWidth || truth.streamHeight)) {
      lastTruthSig = sig;
      try {
        if (attemptId != null) {
          const { mime: _mime, ...rest } = truth;
          notePlayback(attemptId, "truth", { reason, ...rest });
        }
      } catch { /* diagnostics never breaks playback */ }
    }
    return truth;
  };
  /** A quality change landed (ramp/downshift/manual/MSE resize):
   *  refresh truth and let chrome repaint an open settings menu so
   *  the Quality row never shows the previous rendition. */
  const notifyQuality = (reason) => {
    const truth = sampleTruth(reason);
    try { opts.onQualityChange && opts.onQualityChange(truth); } catch { /* ignore */ }
    return truth;
  };
  // Decoded size changes exactly when a new rendition's frames
  // start presenting (MSE switch point included): the truthful
  // moment to update the label.
  const onVideoResize = () => notifyQuality("resize");
  videoEl.addEventListener("resize", onVideoResize);

  const status = document.createElement("div");
  status.className = "yt-player-status";
  if (!opts.onStatus) videoEl.parentElement && videoEl.parentElement.appendChild(status);
  const setStatus = (text) => {
    if (opts.onStatus) { opts.onStatus(text || ""); return; }
    status.textContent = text || "";
    status.hidden = !text;
  };

  const destroyHls = () => {
    if (hls) {
      try { hls.destroy(); } catch { /* ignore */ }
      hls = null;
    }
  };

  /* ---- last-frame hold (src-swap quality switches) ----
   * Re-pointing video.src paints black until the new rendition
   * presents. When a switch cannot take the MSE segment path,
   * capture the presented frame to a canvas laid over the video
   * (right after it in the DOM, so chrome stays on top) and keep
   * it there until the new rendition presents a frame at the
   * resume position. Inline styles only: no CSS file is touched.
   * A cross-origin frame taints the canvas, which still renders;
   * only pixel readback is blocked, and nothing reads it back. */
  let frameHold = null;
  const releaseFrameHold = () => {
    if (!frameHold) return;
    const hold = frameHold;
    frameHold = null;
    clearTimeout(hold.capTimer);
    clearTimeout(hold.releaseTimer);
    for (const [type, fn] of hold.listeners) videoEl.removeEventListener(type, fn);
    try { hold.canvas.remove(); } catch { /* ignore */ }
  };
  const holdLastFrame = (resumeAt) => {
    const at = Number(resumeAt) || 0;
    if (frameHold) {
      // Already holding (recovery chain): never re-capture the
      // black element; just re-aim the release at the new resume
      // point and extend the cap.
      frameHold.resumeAt = at;
      clearTimeout(frameHold.capTimer);
      frameHold.capTimer = setTimeout(releaseFrameHold, 6000);
      return true;
    }
    if (!frameHoldNeeded({
      firstFrameSeen, resumeAt: at,
      videoWidth: videoEl.videoWidth, readyState: videoEl.readyState,
    })) return false;
    if (typeof document === "undefined" || !videoEl.parentElement) return false;
    let canvas;
    try {
      canvas = document.createElement("canvas");
      const scale = Math.min(1, 960 / (videoEl.videoWidth || 960));
      canvas.width = Math.max(2, Math.round(videoEl.videoWidth * scale));
      canvas.height = Math.max(2, Math.round((videoEl.videoHeight || 540) * scale));
      canvas.getContext("2d").drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    } catch { return false; }
    canvas.className = "yt-frame-hold";
    canvas.setAttribute("aria-hidden", "true");
    let objectFit = "contain";
    try { objectFit = getComputedStyle(videoEl).objectFit || objectFit; } catch { /* ignore */ }
    // Match the video element's own box (aspect presets shrink
    // and centre it inside the shell), not the whole shell.
    const parent = videoEl.parentElement;
    let box = "inset:0;width:100%;height:100%;";
    try {
      const vr = videoEl.getBoundingClientRect();
      const pr = parent.getBoundingClientRect();
      if (vr.width > 0 && vr.height > 0) {
        box = `left:${vr.left - pr.left}px;top:${vr.top - pr.top}px;` +
          `width:${vr.width}px;height:${vr.height}px;`;
      }
    } catch { /* full-shell fallback */ }
    canvas.style.cssText =
      `position:absolute;${box}pointer-events:none;` +
      `object-fit:${objectFit};background:#000;`;
    try {
      if (getComputedStyle(parent).position === "static") parent.style.position = "relative";
    } catch { /* ignore */ }
    videoEl.after(canvas);
    const hold = { canvas, resumeAt: at, capTimer: null, releaseTimer: null, listeners: [] };
    frameHold = hold;
    // Release on the first frame the new rendition presents at
    // (near) the resume position: rVFC after canplay/seeked/
    // playing, with a short timer fallback for a paused switch
    // where rVFC may not fire. The 6s cap keeps a stalled switch
    // honest (spinner over black) instead of frozen forever.
    const armRelease = () => {
      if (frameHold !== hold) return;
      if ((videoEl.readyState || 0) < 2) return;
      if (Math.abs((videoEl.currentTime || 0) - hold.resumeAt) > 2.5) return;
      if (typeof videoEl.requestVideoFrameCallback === "function") {
        videoEl.requestVideoFrameCallback(() => {
          if (frameHold === hold) releaseFrameHold();
        });
      }
      clearTimeout(hold.releaseTimer);
      hold.releaseTimer = setTimeout(() => {
        if (frameHold === hold) releaseFrameHold();
      }, 400);
    };
    for (const type of ["canplay", "seeked", "playing"]) {
      hold.listeners.push([type, armRelease]);
      videoEl.addEventListener(type, armRelease);
    }
    hold.capTimer = setTimeout(releaseFrameHold, 6000);
    return true;
  };

  // Corrective audio seeks are rate-limited and never chase a
  // still-loading audio element: seeking it on every timeupdate
  // (its currentTime sits at 0 while the video advances) restarts
  // its range request each time, so the audio never buffers.
  let lastAudioSeekAt = 0;
  // First-frame audio gate: the separate <audio> (small, fast) used
  // to start on the video's `play` event while the video was still
  // buffering behind the poster, then the drift correction / the
  // loadedmetadata seekBoth dragged it back to the video position
  // — heard as audio first, then the same audio restarting when
  // the picture arrived. Until the first frame is presented the
  // audio element stays paused at the start timestamp and the
  // video's own audio (progressive/HLS) stays muted; the gate
  // opens on the presented frame (rVFC after `playing`, bounded
  // fallback) and both start together at the same timestamp.
  let audioGateOpen = false;
  let gateMutedVideo = false;
  let suppressVolumeSync = false;
  let audioHeldForStall = false;
  let gateFallbackTimer = null;
  const setVideoMuted = (m) => {
    suppressVolumeSync = true;
    try { videoEl.muted = m; } finally { suppressVolumeSync = false; }
  };
  const holdAudioUntilFrame = () => {
    // Audio-only has no picture to wait for: never re-mute the
    // element that is now the audible one, never hold its sound.
    if (audioGateOpen || audioOnly) return;
    if (currentAudioEl && !currentAudioEl.paused) currentAudioEl.pause();
    if (!separateAudio && !videoEl.muted) {
      gateMutedVideo = true;
      setVideoMuted(true);
    }
  };
  const openAudioGate = () => {
    if (audioGateOpen || stopped) return;
    audioGateOpen = true;
    if (gateFallbackTimer) { clearTimeout(gateFallbackTimer); gateFallbackTimer = null; }
    if (gateMutedVideo) {
      gateMutedVideo = false;
      if (!separateAudio) setVideoMuted(userMuted);
    }
    if (!audioOnly && !audioFailed && currentAudioEl && currentAudioEl.getAttribute("src")) {
      const at = firstFrameAudioSync(videoEl.currentTime, currentAudioEl.currentTime);
      if (at != null) {
        lastAudioSeekAt = Date.now();
        try { currentAudioEl.currentTime = at; } catch { /* ignore */ }
      }
      syncVolume();
      if (!videoEl.paused && !videoEl.ended) currentAudioEl.play().catch(() => {});
    }
  };
  let audioNudged = false;
  const seekAudioToVideo = (force = false) => {
    if (audioOnly || audioFailed || !currentAudioEl || !currentAudioEl.getAttribute("src")) return;
    const signed = (currentAudioEl.currentTime || 0) - (videoEl.currentTime || 0);
    if (!force) {
      // Small drift: nudge the rate instead of seeking. A seek
      // every couple of seconds (two clocks drifting apart) was
      // an audible glitch on its own; ±3% is inaudible and closes
      // 0.12-0.8s of drift in a few seconds.
      const { action, rateFactor } = audioDriftAction(signed);
      if (action === "none") {
        if (audioNudged) {
          audioNudged = false;
          applySpeed(currentAudioEl, videoEl.playbackRate || 1);
        }
        return;
      }
      if (action === "nudge") {
        if ((currentAudioEl.readyState || 0) >= 2) {
          audioNudged = true;
          applySpeed(currentAudioEl, (videoEl.playbackRate || 1) * rateFactor);
        }
        return;
      }
      if ((currentAudioEl.readyState || 0) < 2) return;
    }
    const now = Date.now();
    if (!force && now - lastAudioSeekAt < 2000) return;
    lastAudioSeekAt = now;
    audioNudged = false;
    applySpeed(currentAudioEl, videoEl.playbackRate || 1);
    qoe.audioSeeks++;
    try { currentAudioEl.currentTime = videoEl.currentTime || 0; } catch { /* ignore */ }
  };
  const syncAudio = () => {
    if (audioOnly || !currentAudioEl || audioFailed) return;
    if (!audioGateOpen) { holdAudioUntilFrame(); return; }
    if (audioHeldForStall) return; // resume on `playing`, never seek back
    seekAudioToVideo();
    if (videoEl.paused && !currentAudioEl.paused) currentAudioEl.pause();
    if (!videoEl.paused && currentAudioEl.paused) currentAudioEl.play().catch(() => {});
  };

  const onPlay = () => {
    if (audioOnly) return; // the video element is the audio element
    if (!audioGateOpen) { holdAudioUntilFrame(); return; }
    if (currentAudioEl && !audioFailed) { seekAudioToVideo(); currentAudioEl.play().catch(() => {}); }
  };
  const onPause = () => { if (!audioOnly && currentAudioEl && !audioFailed) currentAudioEl.pause(); };
  const onEnded = () => { if (!audioOnly && currentAudioEl && !audioFailed) currentAudioEl.pause(); opts.onEnded && opts.onEnded(); };
  const onSeeked = () => {
    if (audioOnly || !currentAudioEl || audioFailed) return;
    // Before the first frame a seek only repositions the held
    // audio (still silent); it must not start it early.
    seekAudioToVideo(true);
    if (audioGateOpen && !videoEl.paused) currentAudioEl.play().catch(() => {});
  };
  // A mid-play stall freezes the video clock while the audio would
  // run ahead; the old drift correction then seeked the audio back
  // to the frozen position — the same restart, mid-video. Hold the
  // audio for the stall and resume it on `playing` instead.
  const onWaiting = () => {
    if (audioOnly || !audioGateOpen || videoEl.paused || videoEl.ended) return;
    if (currentAudioEl && !currentAudioEl.paused) {
      audioHeldForStall = true;
      currentAudioEl.pause();
    }
  };
  const onRate = () => { if (!audioOnly && currentAudioEl) applySpeed(currentAudioEl, videoEl.playbackRate); };
  // The <audio> element has its own volume and mute state: follow the <video>
  // controls' volume slider and mute button.
  const syncVolume = () => {
    if (suppressVolumeSync) return;
    if (audioOnly) {
      // The video element carries the sound now: its mute IS the
      // user's mute. The cleared audio element stays untouched.
      userMuted = !!videoEl.muted;
      return;
    }
    if (!currentAudioEl) {
      // No audio element yet: still track the user's mute so the
      // gate restores the right state, unless the mute is ours.
      if (!gateMutedVideo) userMuted = !!videoEl.muted;
      return;
    }
    currentAudioEl.volume = videoEl.volume;
    if (separateAudio) {
      currentAudioEl.muted = userMuted;
      if (!videoEl.muted) setVideoMuted(true); // its own audio stays off
    } else if (gateMutedVideo && videoEl.muted) {
      // Our gate mute: the user's real mute state is unchanged.
      currentAudioEl.muted = userMuted;
    } else {
      // A user unmute during the gate wins: sound from here on.
      gateMutedVideo = false;
      currentAudioEl.muted = videoEl.muted;
      userMuted = !!videoEl.muted;
    }
  };

  // Starts playback by itself (like YouTube); if the webview refuses autoplay
  // the rejected promise is ignored and the user can press play in the controls.
  const tryPlay = () => {
    try {
      const p = videoEl.play();
      if (p && typeof p.catch === "function") {
        p.catch((e) => noteAttempt("play-rejected", { name: e?.name || "", message: e?.message || "" }));
      }
    } catch (e) {
      noteAttempt("play-rejected", { name: e?.name || "", message: e?.message || "" });
    }
  };

  /** Moves the video (and the audio track, when present) to `t`
   *  seconds. The audio element is only seeked when it is actually
   *  somewhere else (or `forceAudio`): on a quality switch the audio
   *  track is unchanged and already at `t`, and seeking it anyway
   *  flushes its buffer and adds a second rebuffer to the swap. */
  const seekBoth = (t, forceAudio = false) => {
    try { videoEl.currentTime = t; } catch { /* ignore */ }
    if (!audioOnly && currentAudioEl && currentAudioEl.getAttribute("src")) {
      const drift = Math.abs((currentAudioEl.currentTime || 0) - t);
      if (forceAudio || drift > 0.5) {
        lastAudioSeekAt = Date.now();
        try { currentAudioEl.currentTime = t; } catch { /* ignore */ }
      }
    }
  };

  /** Position a re-sourced video should resume at. When the audio
   *  kept playing through a quality/proxy switch it is ahead of
   *  the frozen video position: catch the VIDEO up to the audio
   *  instead of seeking the audio back over seconds already heard
   *  (the restart Shihab reported). Before the first frame the
   *  audio is held silent, so the plain resume point stands. */
  const resumeTarget = (at) => {
    if (!audioOnly && audioGateOpen && currentAudioEl && currentAudioEl.getAttribute("src") &&
        !currentAudioEl.paused && (currentAudioEl.currentTime || 0) > at + 0.35) {
      return currentAudioEl.currentTime;
    }
    return at;
  };

  /** Sets the audio element's source (only when it changes). */
  const ensureAudio = (audioSrc, separate = false) => {
    if (audioOnly) return; // never resurrect the separate element
    // A fresh audio URL (new stream / quality) gets a fresh chance
    // after the old track gave up.
    if (audioSrc && currentAudioEl && currentAudioEl.getAttribute("src") !== audioSrc) {
      audioFailed = false;
      audioReloads = 0;
    }
    separateAudio = !!separate && !!audioSrc;
    if (separateAudio) setVideoMuted(true);
    else if (videoEl.muted && !userMuted && audioGateOpen) setVideoMuted(false);
    if (audioSrc) {
      if (!currentAudioEl) {
        // Reuse the singleton #yt-audio: creating a fresh element
        // per attach stacked duplicates in the player root (the
        // ended video's paused element stayed first in the DOM).
        currentAudioEl = audioEl || document.getElementById("yt-audio") || document.createElement("audio");
        currentAudioEl.id = "yt-audio";
        if (!currentAudioEl.parentElement) {
          videoEl.parentElement && videoEl.parentElement.appendChild(currentAudioEl);
        }
        // A failed audio track also switches the pair to the proxy.
        currentAudioEl.addEventListener("error", onAudioError);
      }
      // The audio track is the same for every quality of a dash_pair stream:
      // only (re)load it when its URL changes, so switching quality keeps the
      // buffered audio playing instead of restarting it.
      if (currentAudioEl.getAttribute("src") !== audioSrc) {
        currentAudioEl.preload = "auto";
        currentAudioEl.src = audioSrc;
        currentAudioEl.load();
      }
      applySpeed(currentAudioEl, videoEl.playbackRate || 1);
      syncVolume();
      holdAudioUntilFrame();
    } else if (currentAudioEl) {
      currentAudioEl.pause();
      currentAudioEl.removeAttribute("src");
    }
  };

  /** Sets the video and (optional) audio sources. On a re-source
   *  at `resumeAt` the last frame is held over the element and
   *  the position is set before metadata arrives, so chrome
   *  paints the resume time on loadedmetadata, never 0:00. */
  const applySources = (videoSrc, audioSrc, separate = false, resumeAt = 0) => {
    ensureAudio(audioSrc, separate);
    // Re-pointing at the URL already loaded resets the element to
    // black until it re-buffers; a same-URL re-attach keeps the
    // presented frame instead.
    if (videoSrc && videoEl.getAttribute("src") === videoSrc && videoEl.readyState >= 2) return;
    holdLastFrame(resumeAt);
    // Buffer policy for progressive / dash_pair: Chromium's default
    // preload is metadata-only until play; "auto" lets it run ahead.
    videoEl.preload = "auto";
    videoEl.src = videoSrc;
    videoEl.load();
    noteAttempt("src-set", {
      mode,
      video: urlOriginOf(videoSrc),
      audio: audioSrc ? urlOriginOf(audioSrc) : "",
      separate: !!separate,
      resumeAt: resumeAt || 0,
    });
    if (resumeAt > 0) {
      try { videoEl.currentTime = resumeAt; } catch { /* loadedmetadata seek covers it */ }
    }
  };

  /* ---- MSE segment playback (seamless quality switching) ---- */

  const streamDurationSecs = (stream) =>
    (Number(stream?.approxDurationMs) || 0) / 1000 ||
    Number(opts.durationSecs) || watchPayload.details?.durationSecs || 0;

  /** Proxy registration for a stream, cached per signed URL. */
  const resolveProxy = (stream) => {
    let pending = proxyCache.get(stream.url);
    if (!pending) {
      pending = Promise.resolve().then(() => api.streamProxy(stream));
      proxyCache.set(stream.url, pending);
      pending.catch(() => proxyCache.delete(stream.url));
    }
    return pending;
  };

  /**
   * One bounded range through the media proxy, as bytes. Split
   * into 4MB spans so no request ever hits the proxy's upstream
   * range cap; a 410 stream_expired answer is tagged so the MSE
   * engine routes it to the re-resolve path, not a retry.
   */
  const fetchRange = async (url, start, end, signal) => {
    const chunks = [];
    let total = 0;
    const fetchStartedAt = Date.now();
    for (let at = start; at <= end; at += 4 * 1024 * 1024) {
      const spanEnd = Math.min(end, at + 4 * 1024 * 1024 - 1);
      // Card-intent prewarm retained the first span: init, index
      // and the first segment slice from memory, no network.
      const cachedSpan = mediaRangeCache.get(url, at, spanEnd);
      if (cachedSpan) {
        chunks.push(cachedSpan);
        total += cachedSpan.length;
        continue;
      }
      const res = await fetch(url, {
        headers: { Range: `bytes=${at}-${spanEnd}` },
        signal,
      });
      if (res.status === 410) {
        const marker = proxyErrorMarker(await res.text().catch(() => ""));
        const err = new Error(marker || "stream expired");
        err.code = "stream_expired";
        throw err;
      }
      if (res.status !== 206 && res.status !== 200) {
        throw new Error(`media proxy range failed (${res.status})`);
      }
      // A 200 means the range was ignored and the whole file is
      // coming: only the asked span is usable, and only when the
      // span starts at 0 is it certainly the right bytes. Never
      // arrayBuffer() that body — it waits for (and downloads)
      // the entire file at full speed behind the poster. Read
      // only the span, then cancel the rest; a 200 for a span
      // past 0 is unusable, so cancel and fail at once.
      const want = spanEnd - at + 1;
      if (res.status === 200 && at !== 0) {
        try { await res.body?.cancel(); } catch { /* already closed */ }
        throw new Error("media proxy range ignored (200 for a mid-file span)");
      }
      const usable = await readBoundedSpan(res, want);
      if (!usable || usable.length !== want) {
        throw new Error("media proxy range returned short bytes");
      }
      chunks.push(usable);
      total += usable.length;
    }
    // Timed segment throughput for Auto quality (see fetchKbpsEma).
    // Small init/index fetches say nothing; segments do.
    const fetchMs = Date.now() - fetchStartedAt;
    if (total >= 128 * 1024 && fetchMs >= 30) {
      const kbps = Math.round((total * 8) / fetchMs);
      if (kbps >= 150 && kbps <= 80000) {
        fetchKbpsEma = fetchKbpsEma > 0
          ? Math.round(fetchKbpsEma * 0.65 + kbps * 0.35)
          : kbps;
      }
    }
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
  };

  const destroyMse = () => {
    if (mse) { mse.destroy(); mse = null; }
  };

  /** MSE gave up (not expiry): fall back to a src swap in place. */
  const mseFallback = (err) => {
    if (stopped || mseFailed || audioOnly) return; // sb error + video error can both fire
    mseFailed = true;
    destroyMse();
    const t = firstFrameSeen ? videoEl.currentTime || 0 : Number(opts.startAt) || 0;
    const wasPlaying = !videoEl.paused && !videoEl.ended;
    try {
      if (attemptId != null) {
        notePlayback(attemptId, "mse-fallback", {
          message: String(err?.message || err || "").slice(0, 120),
          atSecs: Math.round(t),
        });
      }
    } catch { /* ignore */ }
    load(currentStream, { resumeAt: t, resumePlay: wasPlaying || !firstFrameSeen, forceSrcSwap: true });
  };

  /**
   * Starts the MSE engine for `stream`. The audio element is set
   * exactly as on the src path and then left alone; quality
   * switches after this never touch it.
   */
  const startMse = async (stream, resumeAt, resumePlay) => {
    const pr = await resolveProxy(stream);
    if (stopped) return false;
    const override = audioOverrideUrl();
    ensureAudio(streamAudioUrl(pr, stream) || override, false);
    // Starting MSE re-points src at the MediaSource blob: hold
    // the last frame until its first segment presents.
    holdLastFrame(resumeAt);
    mode = "mse";
    mse = new MseVideoEngine({
      videoEl,
      fetchRange,
      resolveUrl: async (s) => streamVideoUrl(await resolveProxy(s), s),
      durationSecs: streamDurationSecs(stream),
      onFirstAppend: () => { if (resumePlay) tryPlay(); },
      onSwitch: (s, switchTime) => {
        try {
          if (attemptId != null) {
            notePlayback(attemptId, "quality-switch-seamless", {
              toHeight: s.height || 0,
              atSecs: Math.round(switchTime),
            });
          }
        } catch { /* ignore */ }
      },
      onExpired: () => {
        if (audioOnly) return; // video segments expiring is moot now
        destroyMse();
        if (opts.onExpired) {
          setStatus("Stream refused, reloading…");
          opts.onExpired();
        } else {
          mseFallback(new Error("stream expired"));
        }
      },
      onFatal: (err) => mseFallback(err),
    });
    // Fire and forget: first frame, expiry and failure all arrive
    // through the callbacks above, like the media element's own
    // async load on the src path.
    mse.start(stream, { startAt: resumeAt }).catch((err) => {
      if (!stopped && mse) mseFallback(err);
    });
    setStatus("");
    return true;
  };

  /**
   * Moves playback to rendition `next`: a segment switch when the
   * MSE engine is live and `next` carries segment info (buffer,
   * position, play state and audio all keep going), else the old
   * src swap at the same position. A failed segment switch falls
   * back to that same src swap, once, and latches MSE off.
   */
  const switchQualityTo = async (next, { manual = false, gen = qualityGen } = {}) => {
    if (!next || audioOnly) return false; // no video re-source in audio-only
    const allowed = () => !stopped && qualitySwitchAllowed({
      manual, explicitQuality, gen, currentGen: qualityGen,
    });
    if (!allowed()) return false;
    // Prefer the MSE twin at the target height even when the
    // caller picked a src-only encode: segment switch, no black.
    const pool = (selectedAudio && streamsForTrack(selectedAudio.id)) || streams;
    next = pickSwitchStream(pool, next.height, { durationSecs: streamDurationSecs(next) }) || next;
    if (next === currentStream) return true;
    const seq = ++switchSeq;
    if (mse && mse.active && mseEligible(next, streamDurationSecs(next)) && mseSupported(next)) {
      const ok = await mse.switchTo(next);
      // A newer pick (or a manual lock over an Auto switch) owns
      // the state now: land nothing, fall back to nothing.
      if (seq !== switchSeq || !allowed()) return false;
      if (ok) {
        const prevAudioUrl = currentStream?.audioUrl || null;
        currentStream = next;
        // Same audio track for every quality: the element is only
        // re-pointed if this rendition somehow carries another.
        if ((next.audioUrl || null) !== prevAudioUrl && !audioOverrideUrl()) {
          try {
            const pr = await resolveProxy(next);
            if (!stopped && seq === switchSeq) ensureAudio(streamAudioUrl(pr, next), false);
          } catch { /* keep the playing audio */ }
        }
        notifyQuality("switch-seamless");
        return true;
      }
      if (mse && mse.expired) return false; // re-resolve already running
      mseFailed = true;
      destroyMse();
    }
    if (seq !== switchSeq || !allowed()) return false;
    // Fresh position at the moment of the swap: capturing it
    // before an MSE attempt rewound playback by the attempt's
    // duration when the fallback landed.
    const t = videoEl.currentTime || 0;
    const wasPlaying = !videoEl.paused && !videoEl.ended;
    await load(next, { resumeAt: t, resumePlay: wasPlaying, forceSrcSwap: !!mseFailed });
    if (seq === switchSeq && allowed()) notifyQuality("switch");
    return true;
  };

  /**
   * Binds hls.js ABR to the quality state: a manual pick locks
   * the exact level (ABR off — it must never move up or down),
   * Auto hands ABR back under the preferred-quality cap. Called
   * on manifest parse, on a manual pick / Auto release, and on a
   * Settings pref change while Auto owns quality.
   */
  const applyHlsQuality = () => {
    if (!hls) return;
    try {
      const levels = hls.levels || [];
      if (explicitQuality) {
        if (!levels.length) return; // manifest parse re-applies the lock
        const idx = hlsLevelIndexForHeight(levels, explicitHeight);
        if (idx >= 0) {
          hls.autoLevelCapping = -1;
          hls.currentLevel = idx; // setting a level disables ABR
          return;
        }
      }
      hls.currentLevel = -1; // ABR back on
      let cap = -1;
      levels.forEach((level, i) => {
        if ((level.height || 0) <= capHeight()) cap = i;
      });
      hls.autoLevelCapping = cap;
    } catch { /* ABR uncapped beats no playback */ }
  };

  /**
   * Re-points the current stream through the loopback proxy (right
   * User-Agent/Referer, bounded upstream ranges), keeping position
   * and play state. Returns true when the switch happened.
   */
  const switchToProxy = async (stream) => {
    if (audioOnly || !stream || !stream.url || typeof api.streamProxy !== "function") return false;
    const at = videoEl.currentTime || 0;
    const wasPlaying = !videoEl.paused && !videoEl.ended;
    let pr;
    try { pr = await api.streamProxy(stream); } catch { return false; }
    if (stopped) return false;
    const vUrl = streamVideoUrl(pr, stream);
    const aUrl = audioOverrideUrl() ? null : streamAudioUrl(pr, stream);
    if (!vUrl || vUrl === (videoEl.currentSrc || videoEl.src)) return false;
    destroyMse();
    mode = "proxy";
    loadStartedAt = Date.now();
    waitingSince = null;
    noteAttempt("proxy-ok", { video: urlOriginOf(vUrl), audio: aUrl ? urlOriginOf(aUrl) : "" });
    if (aUrl && currentAudioEl && currentAudioEl.getAttribute("src") !== aUrl) {
      if (currentAudioEl.getAttribute("src")) { audioFailed = false; audioReloads = 0; }
      currentAudioEl.preload = "auto";
      currentAudioEl.src = aUrl;
      currentAudioEl.load();
    }
    const seq = ++loadSeq;
    videoEl.addEventListener("loadedmetadata", () => {
      if (seq !== loadSeq) return; // superseded: never seek back
      seekBoth(resumeTarget(at));
      if (wasPlaying || !firstFrameSeen) tryPlay();
    }, { once: true });
    holdLastFrame(at);
    videoEl.preload = "auto";
    videoEl.src = vUrl;
    videoEl.load();
    if (at > 0) {
      try { videoEl.currentTime = at; } catch { /* loadedmetadata seek covers it */ }
    }
    setStatus("");
    return true;
  };

  /**
   * Falls back to the direct googlevideo URLs (proxy path errored),
   * keeping position and play state.
   */
  const switchToDirect = (stream) => {
    if (audioOnly || !stream || !stream.url) return false;
    const at = videoEl.currentTime || 0;
    const wasPlaying = !videoEl.paused && !videoEl.ended;
    destroyMse();
    mode = "direct";
    loadStartedAt = Date.now();
    waitingSince = null;
    const override = audioOverrideUrl();
    const aUrl = override || (stream.kind === "dash_pair" && stream.audioUrl ? stream.audioUrl : null);
    const seq = ++loadSeq;
    videoEl.addEventListener("loadedmetadata", () => {
      if (seq !== loadSeq) return; // superseded: never seek back
      seekBoth(resumeTarget(at));
      if (wasPlaying || !firstFrameSeen) tryPlay();
    }, { once: true });
    applySources(stream.url, aUrl, !!override && stream.kind !== "dash_pair", at);
    setStatus("");
    return true;
  };

  const onVideoError = async () => {
    if (stopped || busy) return;
    if (audioOnly) {
      // The audio source itself failed (expired/refused). Never
      // switchToProxy/Direct — those re-source VIDEO. Hand back
      // for a re-resolve once; chrome reapplies the audio-only
      // pref on the fresh engine.
      if (!videoEl.getAttribute("src") && !videoEl.currentSrc) return;
      noteAttempt("video-error", {
        mode,
        ...mediaErrorInfo(videoEl),
        src: urlOriginOf(videoEl.currentSrc || videoEl.getAttribute("src") || ""),
      });
      if (opts.onExpired) {
        if (expiredNotified) return;
        expiredNotified = true;
        setStatus("Stream refused, reloading…");
        opts.onExpired();
        return;
      }
      if (errorNotified) return;
      errorNotified = true;
      const detail = `audio stream failed (${formatVideoError(videoEl.error)})`;
      noteAttempt("give-up", { reason: "error", detail });
      setStatus("Could not play this video — " + detail);
      opts.onError && opts.onError(new Error(detail));
      return;
    }
    if (mode === "mse" && mse) {
      // The MediaSource itself errored (decode): one src-swap
      // fallback at the same position, MSE latched off.
      mseFallback(new Error(`MSE playback error (${formatVideoError(videoEl.error)})`));
      return;
    }
    // An error with no source is the element being torn down or
    // re-sourced, not a stream failure.
    if (!videoEl.getAttribute("src") && !videoEl.currentSrc) return;
    const failedSrc = videoEl.currentSrc || videoEl.getAttribute("src") || "";
    noteAttempt("video-error", {
      mode,
      ...mediaErrorInfo(videoEl),
      src: urlOriginOf(failedSrc),
      triedDirect: triedDirectFallback,
    });
    busy = true;
    try {
      const stream = currentStream;
      // 1. One path failed: try the other (proxy first, direct
      //    fallback; a direct stall may already have switched back).
      if (mode === "proxy" && stream && stream.url && !triedDirectFallback) {
        triedDirectFallback = true;
        probeMediaUrl(failedSrc);
        noteAttempt("switch-direct", {});
        setStatus("Trying the direct stream…");
        if (switchToDirect(stream)) return;
      }
      if (mode === "direct" && stream && stream.url) {
        noteAttempt("switch-proxy", {});
        setStatus("Trying the media proxy…");
        if (await switchToProxy(stream)) return;
      }
      // 2. Both paths failed. The signed URL itself is being
      //    refused (expired, or range-limited for this visitor: an
      //    open-ended Range gets 403 while a 1-byte probe succeeds,
      //    so probing cannot tell). The only recovery is minting
      //    fresh streams — hand back to the page to re-resolve.
      //    The caller caps auto-retries and offers a manual retry.
      //    The proxy saw the upstream 403/410 and invalidated the
      //    cached resolution, so the re-resolve mints fresh URLs
      //    instead of being handed the same dead ones.
      if (opts.onExpired) {
        if (expiredNotified) return; // one recovery per engine, never two racing chains
        expiredNotified = true;
        probeMediaUrl(failedSrc);
        noteAttempt("give-up", { reason: "expired", mode, code: videoEl.error ? (videoEl.error.code || 0) : 0 });
        setStatus("Stream refused, reloading…");
        opts.onExpired();
        return;
      }
      if (errorNotified) return;
      errorNotified = true;
      const detail = `${mode} stream failed (${formatVideoError(videoEl.error)})`;
      noteAttempt("give-up", { reason: "error", detail });
      setStatus("Could not play this video — " + detail);
      opts.onError && opts.onError(new Error(detail));
    } finally {
      busy = false;
    }
  };
  /** The audio track of a dash_pair failed. When the video element
   *  itself is healthy the picture keeps playing: the audio track is
   *  reloaded once, then left out (video stays audible where it has
   *  its own sound). Only an audio failure on a video that shows
   *  nothing goes through the video's error recovery. */
  const onAudioError = () => {
    if (stopped || busy || audioOnly) return;
    const aInfo = mediaErrorInfo(currentAudioEl);
    noteAttempt("audio-error", { mode, ...aInfo, videoError: videoEl.error ? (videoEl.error.code || 0) : 0 });
    const videoHealthy = !videoEl.error && !!(videoEl.getAttribute("src") || videoEl.currentSrc) &&
      (videoEl.readyState >= 2 || (!videoEl.paused && !videoEl.ended));
    if (!videoHealthy) {
      onVideoError();
      return;
    }
    if (!audioFailed && audioReloads < 1 && currentAudioEl && currentAudioEl.getAttribute("src")) {
      audioReloads++;
      const src = currentAudioEl.getAttribute("src");
      noteAttempt("audio-reload", { attempt: audioReloads, src: urlOriginOf(src) });
      try {
        currentAudioEl.src = src;
        currentAudioEl.load();
        if (audioGateOpen && !videoEl.paused && !videoEl.ended) currentAudioEl.play().catch(() => {});
      } catch { /* ignore */ }
      return;
    }
    audioFailed = true;
    noteAttempt("audio-gone", {});
    try { currentAudioEl && currentAudioEl.pause(); } catch { /* ignore */ }
    // The audio URL is dead for good (its reload failed too): a picture
    // without sound is not a playable video. Hand back to the page to
    // re-resolve — the backend drops a range-limited visionOS source and
    // mints the next client's streams — at the same position, capped and
    // once per engine like any other recovery.
    if (opts.onExpired && !expiredNotified) {
      expiredNotified = true;
      noteAttempt("give-up", { reason: "audio-expired", mode });
      setStatus("Stream refused, reloading…");
      opts.onExpired();
    }
  };
  videoEl.addEventListener("play", onPlay);
  videoEl.addEventListener("pause", onPause);
  videoEl.addEventListener("ended", onEnded);
  videoEl.addEventListener("seeked", onSeeked);
  videoEl.addEventListener("ratechange", onRate);
  videoEl.addEventListener("volumechange", syncVolume);
  videoEl.addEventListener("error", onVideoError);
  videoEl.addEventListener("timeupdate", syncAudio);
  videoEl.addEventListener("waiting", onWaiting);

  const onTimeUpdate = () => { checkSponsorSkip(); };
  videoEl.addEventListener("timeupdate", onTimeUpdate);

  // First frame: measure attach -> first "playing" into diagnostics
  // (and opts.onFirstFrame when the caller wants it live).
  const onPlaying = () => {
    // Stall recovery: resume the held audio where it stopped. The
    // video clock froze during the stall, so positions still line
    // up; only a real drift earns one alignment seek.
    if (audioHeldForStall) {
      audioHeldForStall = false;
      if (!audioOnly && currentAudioEl && currentAudioEl.getAttribute("src") && !videoEl.ended) {
        seekAudioToVideo();
        currentAudioEl.play().catch(() => {});
      }
    }
    if (!audioGateOpen) {
      // `playing` alone can precede the presented frame (poster
      // still covering): open on rVFC, with a bounded fallback so
      // sound can never stay trapped if rVFC does not fire.
      if (typeof videoEl.requestVideoFrameCallback === "function") {
        videoEl.requestVideoFrameCallback(() => openAudioGate());
        if (!gateFallbackTimer) gateFallbackTimer = setTimeout(openAudioGate, 350);
      } else {
        openAudioGate();
      }
    }
    if (firstFrameSeen) return;
    firstFrameSeen = true;
    const now = typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
    const ms = Math.max(0, Math.round(now - attachStartedAt));
    try {
      if (attemptId != null) {
        markPlaybackPlaying(attemptId);
        const truth = sampleTruth("first-frame");
        notePlayback(attemptId, "first-frame", {
          msToFirstFrame: ms,
          startHeight: currentStream ? currentStream.height || 0 : 0,
          actualWidth: truth.actualWidth, actualHeight: truth.actualHeight,
          streamBitrateKbps: truth.streamBitrateKbps, codec: truth.codec,
          mismatch: truth.mismatch,
        });
      }
    } catch { /* diagnostics never breaks playback */ }
    qoe.firstFrameMs = ms;
    noteQoe("first-frame", { msToFirstFrame: ms });
    try { opts.onFirstFrame && opts.onFirstFrame(ms); } catch { /* ignore */ }
  };
  videoEl.addEventListener("playing", onPlaying);

  // Ramp check on the same cadence as the SponsorBlock/sync ticks.
  // playedSecs accumulates real playback only: seek and SponsorBlock
  // jumps are excluded by the delta cap.
  const onRampCheck = () => {
    const t = videoEl.currentTime || 0;
    if (lastTickTime != null && !videoEl.paused) {
      const dt = t - lastTickTime;
      if (dt > 0 && dt < 1.5) playedSecs += dt;
    }
    lastTickTime = t;
    if (!rampTarget || stopped || busy || audioOnly) return;
    if (!shouldRamp({
      explicit: explicitQuality,
      ramped,
      paused: !!videoEl.paused,
      ended: !!videoEl.ended,
      seamless: !!(mse && mse.active),
      fastRamp: isAndroid(),
      playedSecs,
      bufferedAhead: bufferedAheadAt(videoEl.buffered, t),
      currentTime: t,
      duration: videoEl.duration || 0,
    })) return;
    const target = rampTarget;
    rampTarget = null;
    ramped = true;
    lastQualitySwitchAt = Date.now();
    try {
      if (attemptId != null) {
        notePlayback(attemptId, "quality-ramp", {
          fromHeight: currentStream ? currentStream.height || 0 : 0,
          toHeight: target.height || 0,
          atSecs: Math.round(t),
        });
      }
    } catch { /* ignore */ }
    qoe.qualitySwitches.push({
      from: currentStream ? currentStream.height || 0 : 0,
      to: target.height || 0, atSecs: Math.round(t), manual: false,
      seamless: !!(mse && mse.active),
    });
    noteQoe("quality-ramp", { toHeight: target.height || 0 });
    // Same switch as a manual quality change: on MSE a segment
    // switch (buffer/position/audio keep playing), else a src
    // swap keeping position and the buffered audio track.
    switchQualityTo(target, { gen: qualityGen });
  };
  videoEl.addEventListener("timeupdate", onRampCheck);

  async function load(stream, opts = {}) {
    if (!stream) {
      setStatus("No playable stream available.");
      return;
    }
    if (audioOnly) {
      // A load while audio-only (an audio-track switch is the
      // only caller left: quality/adaptive/stall are guarded
      // before they get here) re-points the element at the new
      // stream's audio, never its video. A stream with no
      // standalone audio cannot stay audio-only: exit honestly
      // and load it normally — the audioOnly getter then tells
      // chrome the truth instead of a label over a picture.
      currentStream = stream;
      if (!audioOnlyEligible(stream, audioOverrideUrl())) {
        audioOnly = false;
        return load(stream, opts);
      }
      // Eligible: enterAudioOnly resolving false here means a
      // newer toggle/switch superseded this one and owns the
      // state — never fall through to a video load on top of it.
      await enterAudioOnly({
        resumeAt: opts.resumeAt, resumePlay: opts.resumePlay,
      });
      return;
    }
    const resumeAt = Number(opts.resumeAt) || 0;
    // Autoplay once the new stream's metadata is in; a quality switch while
    // the video was paused passes `resumePlay: false` to stay paused.
    const resumePlay = opts.resumePlay !== false;
    const seq = ++loadSeq;
    currentStream = stream;
    loadStartedAt = Date.now();
    waitingSince = null;
    triedDirectFallback = false;
    noteAttempt("load", {
      kind: stream.kind || "",
      height: stream.height || 0,
      resumeAt,
      forceSrc: !!opts.forceSrcSwap,
      android: isAndroid(),
    });
    destroyHls();
    busy = false;
    // Segment playback first: a dash_pair stream with init/index
    // ranges plays through MSE, so this and every later quality
    // change is a segment switch, not a src swap. A dash->dash
    // load while the engine is live (audio-track change,
    // re-resolve) is that same seamless switch. Any failure
    // latches MSE off and falls through to the src path below at
    // the same position.
    // Android WebView MSE appends produce no buffered range on the
    // phone (measured: segment downloads at full speed, poster +
    // spinner, then PLAYBACK FAILED after the bounded fallback).
    // The src path through the streaming loopback proxy is the
    // phone's playback path; desktop keeps MSE segment switching.
    if (!isAndroid() && !opts.forceSrcSwap && stream.kind === "dash_pair" && !mseFailed &&
        typeof api.streamProxy === "function" &&
        mseEligible(stream, streamDurationSecs(stream)) && mseSupported(stream)) {
      if (mse && mse.active) {
        const ok = await mse.switchTo(stream);
        if (stopped || seq !== loadSeq) return;
        if (ok) {
          try {
            const pr = await resolveProxy(stream);
            if (!stopped && seq === loadSeq) {
              const before = currentAudioEl?.getAttribute("src");
              ensureAudio(streamAudioUrl(pr, stream) || audioOverrideUrl(), false);
              // A changed audio track (not a quality switch: same
              // src, untouched) starts at the playhead, not at 0.
              if (currentAudioEl && currentAudioEl.getAttribute("src") !== before) {
                const at = videoEl.currentTime || 0;
                const seekAudio = () => {
                  try { currentAudioEl.currentTime = videoEl.currentTime || at; } catch { /* ignore */ }
                  if (audioGateOpen && !videoEl.paused && !videoEl.ended) currentAudioEl.play().catch(() => {});
                };
                if (currentAudioEl.readyState >= 1) seekAudio();
                else currentAudioEl.addEventListener("loadedmetadata", seekAudio, { once: true });
              }
            }
          } catch { /* keep the playing audio */ }
          mode = "mse";
          setStatus("");
          return;
        }
        if (mse && mse.expired) return; // re-resolve already running
        mseFailed = true;
        destroyMse();
      } else {
        try {
          if (await startMse(stream, resumeAt, resumePlay)) return;
          if (stopped || seq !== loadSeq) return;
        } catch { mseFailed = true; destroyMse(); }
      }
    }
    destroyMse();
    videoEl.addEventListener("loadedmetadata", () => {
      // A superseded load's handler must not seek the element
      // back to its stale resume point (position flash/replay).
      if (seq !== loadSeq) return;
      noteAttempt("loadedmetadata", {
        mode,
        videoW: videoEl.videoWidth || 0,
        videoH: videoEl.videoHeight || 0,
        duration: Number.isFinite(videoEl.duration) ? Math.round(videoEl.duration) : null,
        ...mediaErrorInfo(videoEl),
      });
      // Explicit, incl. 0: a reused element must not keep the last
      // video's position. resumeTarget only moves this forward to
      // audio that kept playing through a switch (never back).
      seekBoth(resumePlay ? resumeTarget(resumeAt) : resumeAt);
      if (resumePlay) tryPlay();
    }, { once: true });
    if (stream.kind === "hls") {
      // HLS needs the loopback proxy: hls.js fetches the playlists and the
      // proxy rewrites every URI in the master playlist to go through /media.
      mode = "hls";
      setStatus("Loading stream…");
      let proxyResult;
      try {
        proxyResult = await api.streamProxy(stream);
      } catch (e) {
        noteAttempt("hls-proxy-failed", { message: (e && e.message) || String(e) });
        setStatus("Could not start the media proxy.");
        opts.onError && opts.onError(e);
        return;
      }
      noteAttempt("hls-proxy-ok", { video: urlOriginOf(streamVideoUrl(proxyResult, stream)) });
      if (stopped || seq !== loadSeq) return;
      const vUrl = streamVideoUrl(proxyResult, stream);
      // hls.js is lazy (frontend agent's window.__loadHls): only an
      // actual HLS stream pays its parse cost. It may resolve to the
      // constructor or just install window.Hls; both are accepted,
      // and a missing/failed loader falls back to the global.
      let HlsCtor = typeof window !== "undefined" ? window.Hls : null;
      if (!HlsCtor && typeof window !== "undefined" && typeof window.__loadHls === "function") {
        try { HlsCtor = (await window.__loadHls()) || window.Hls || null; }
        catch { HlsCtor = window.Hls || null; }
        if (stopped || seq !== loadSeq) return;
      }
      if (HlsCtor && HlsCtor.isSupported && HlsCtor.isSupported()) {
        holdLastFrame(resumeAt);
        hls = new HlsCtor({
          ...HLS_BUFFER_CONFIG,
          // Start level from remembered bandwidth instead of the
          // 500kbps default guess (which starts HLS at the bottom).
          abrEwmaDefaultEstimate: Math.max(500000, (bandwidthMemory?.kbps || 0) * 1000),
          // Resume inside hls.js so the element never sits at 0.
          startPosition: resumeAt > 0 ? resumeAt : -1,
        });
        hls.loadSource(vUrl);
        hls.attachMedia(videoEl);
        if (resumeAt > 0) {
          try { videoEl.currentTime = resumeAt; } catch { /* startPosition covers it */ }
        }
        // hls.js ABR is the adaptive engine on this path; the
        // preferred-quality cap binds it in Auto, and a manual
        // pick locks the exact level (applyHlsQuality).
        if (HlsCtor.Events.MANIFEST_PARSED) {
          hls.on(HlsCtor.Events.MANIFEST_PARSED, () => applyHlsQuality());
        }
        hls.on(HlsCtor.Events.ERROR, (_evt, data) => {
          if (data && data.fatal) {
            if (opts.onExpired) {
              setStatus("Stream refused, reloading…");
              opts.onExpired();
            } else {
              setStatus("HLS playback error.");
              opts.onError && opts.onError(new Error(data.type || "hls error"));
            }
          }
        });
      } else {
        holdLastFrame(resumeAt);
        videoEl.preload = "auto";
        videoEl.src = vUrl;
        if (resumeAt > 0) {
          try { videoEl.currentTime = resumeAt; } catch { /* loadedmetadata seek covers it */ }
        }
      }
      // A picked dub over HLS plays on the audio element, video muted.
      const hlsOverride = audioOverrideUrl();
      if (hlsOverride) applySeparateAudio(hlsOverride);
      setStatus("");
      return;
    }
    // dash_pair / progressive: loopback proxy first (module header),
    // direct googlevideo URLs only if the proxy is unavailable.
    const override = audioOverrideUrl();
    const aUrl = override || (stream.kind === "dash_pair" && stream.audioUrl ? stream.audioUrl : null);
    if (typeof api.streamProxy === "function") {
      try {
        const pr = await api.streamProxy(stream);
        if (stopped || seq !== loadSeq) return;
        const vUrl = streamVideoUrl(pr, stream);
        const pUrl = override || streamAudioUrl(pr, stream);
        if (vUrl) {
          mode = "proxy";
          noteAttempt("proxy-ok", { video: urlOriginOf(vUrl), audio: pUrl ? urlOriginOf(pUrl) : "" });
          applySources(vUrl, pUrl, !!override && stream.kind !== "dash_pair", resumeAt);
          setStatus("");
          return;
        }
        noteAttempt("proxy-empty", { base: pr && pr.base ? urlOriginOf(pr.base) : "", keys: pr ? Object.keys(pr).slice(0, 8) : [] });
      } catch (e) {
        noteAttempt("proxy-register-failed", { message: (e && e.message) || String(e) });
        /* proxy unavailable: direct below */
      }
    }
    if (stopped || seq !== loadSeq) return;
    mode = "direct";
    noteAttempt("use-direct", {});
    applySources(stream.url, aUrl, !!override && stream.kind !== "dash_pair", resumeAt);
    setStatus("");
  }

  /**
   * Points the <video> element itself at the current stream's
   * audio (proxy audio URL preferred, direct audioUrl fallback; a
   * picked dub's override URL is used as-is, like every other
   * path). Position and play state carry over; the separate
   * <audio> element is paused and cleared so no second clock —
   * and no video bytes — download after the switch. Returns false
   * without touching playback when the stream has no standalone
   * audio (progressive/HLS without a dub override).
   */
  async function enterAudioOnly({ resumeAt = null, resumePlay = null } = {}) {
    const stream = currentStream;
    const override = audioOverrideUrl();
    if (stopped || !audioOnlyEligible(stream, override)) return false;
    const seq = ++audioOnlySeq;
    let src = override;
    if (!src && typeof api.streamProxy === "function") {
      try {
        const pr = await resolveProxy(stream);
        src = audioOnlySourceUrl(pr, stream, null);
      } catch { src = null; /* direct fallback below */ }
    }
    if (!src) src = audioOnlySourceUrl(null, stream, override);
    if (!src || stopped || seq !== audioOnlySeq) return false;
    if (currentStream !== stream) {
      // A switch landed while the proxy resolved: re-aim at the
      // stream that is actually current, position recaptured.
      return enterAudioOnly();
    }
    const at = resumeAt != null ? Number(resumeAt) || 0 : videoEl.currentTime || 0;
    const wasPlaying = resumePlay != null
      ? !!resumePlay
      : !videoEl.paused && !videoEl.ended;
    // Flag first: teardown below (clearing the audio element,
    // destroying MSE/HLS) can fire error/sync handlers, and every
    // one of them must already see audio-only and stand down.
    audioOnly = true;
    separateAudio = false;
    audioHeldForStall = false;
    rampTarget = null; // the start climb is moot; no double re-source on exit
    lastQualitySwitchAt = Date.now();
    destroyMse();
    destroyHls();
    releaseFrameHold();
    if (currentAudioEl) {
      try {
        currentAudioEl.pause();
        currentAudioEl.removeAttribute("src");
        currentAudioEl.load(); // abort its download, not just pause it
      } catch { /* ignore */ }
    }
    // Invalidate any in-flight load / quality switch decided
    // before the toggle: neither may land video on top of this.
    const loadSeqAt = ++loadSeq;
    switchSeq++;
    mode = "audio";
    loadStartedAt = Date.now();
    waitingSince = null;
    gateMutedVideo = false;
    setVideoMuted(userMuted);
    noteAttempt("audio-only", { on: true, atSecs: Math.round(at), src: urlOriginOf(src) });
    videoEl.addEventListener("loadedmetadata", () => {
      if (loadSeqAt !== loadSeq || !audioOnly) return;
      try { videoEl.currentTime = at; } catch { /* ignore */ }
      if (wasPlaying) tryPlay();
    }, { once: true });
    videoEl.preload = "auto";
    videoEl.src = src;
    videoEl.load();
    if (at > 0) {
      try { videoEl.currentTime = at; } catch { /* loadedmetadata seek covers it */ }
    }
    setStatus("");
    return true;
  }

  /**
   * Audio-only toggle for chrome. ON resolves true only when the
   * element actually re-sourced to audio; an ineligible stream
   * (progressive/HLS, no dub override) resolves false and keeps
   * playing video. OFF reloads the current rendition at the same
   * position/play state. Idempotent: asking for the state already
   * in effect resolves true without a re-source. The last toggle
   * wins over one still resolving its proxy URL.
   */
  async function setAudioOnly(on) {
    if (stopped) return false;
    if (on) {
      if (audioOnly) return true;
      // A second ON while the first still resolves its proxy URL
      // joins that attempt instead of superseding it into a
      // false the caller would read as a refusal.
      if (!audioOnlyEntering) {
        audioOnlyEntering = enterAudioOnly()
          .finally(() => { audioOnlyEntering = null; });
      }
      return audioOnlyEntering;
    }
    audioOnlySeq++; // cancel a still-pending enter
    if (!audioOnly) return true;
    const at = videoEl.currentTime || 0;
    const wasPlaying = !videoEl.paused && !videoEl.ended;
    audioOnly = false; // before load(), whose guard keys on it
    lastQualitySwitchAt = Date.now();
    noteAttempt("audio-only", { on: false, atSecs: Math.round(at) });
    if (!currentStream) return false;
    await load(currentStream, { resumeAt: at, resumePlay: wasPlaying });
    return true;
  }

  /* ---- player extras: audio picker, subtitle delay, storyboard,
     chapters/heatmap, QoE/bandwidth (injected into AniFam chrome;
     yt-chrome.js itself is another worker's file) ---- */
  const extraCleanups = [];
  const onExtra = (target, type, fn, options) => {
    if (!target || !target.addEventListener) return;
    target.addEventListener(type, fn, options);
    extraCleanups.push(() => target.removeEventListener(type, fn, options));
  };
  const playerRoot = () =>
    (typeof document !== "undefined" && document.getElementById("player-root")) || null;
  let toastTimer = null;
  const playerToast = (msg, ms = 2400) => {
    if (opts.onToast) { opts.onToast(msg, ms); return; }
    const t = typeof document !== "undefined" && document.getElementById("p-toast");
    if (!t) return;
    t.classList.remove("aspect");
    t.textContent = msg;
    t.classList.add("on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("on"), ms);
  };

  /** The picked track's own audio URL, when it differs from the stream's. */
  function audioOverrideUrl() {
    if (!selectedAudio || !selectedAudio.url) return null;
    if (currentStream && currentStream.audioUrl === selectedAudio.url) return null;
    if (currentStream && String(currentStream.audioTrackId ?? currentStream.audioId ?? "") === selectedAudio.id) return null;
    return selectedAudio.url;
  }

  /** Plays `url` on the audio element over a muted video element. */
  function applySeparateAudio(url) {
    if (audioOnly) {
      // The picked dub is the audio-only source now; the caller
      // already recorded it as selectedAudio, so enterAudioOnly
      // resolves it through audioOverrideUrl().
      enterAudioOnly();
      return;
    }
    if (!currentAudioEl) {
      currentAudioEl = audioEl || document.getElementById("yt-audio") || document.createElement("audio");
      currentAudioEl.id = "yt-audio";
      if (!currentAudioEl.parentElement) {
        videoEl.parentElement && videoEl.parentElement.appendChild(currentAudioEl);
      }
      currentAudioEl.addEventListener("error", onAudioError);
    }
    separateAudio = true;
    setVideoMuted(true);
    if (currentAudioEl.getAttribute("src") !== url) {
      currentAudioEl.src = url;
      currentAudioEl.preload = "auto";
      currentAudioEl.load();
    }
    applySpeed(currentAudioEl, videoEl.playbackRate || 1);
    syncVolume();
    seekBoth(videoEl.currentTime || 0);
    if (audioGateOpen && !videoEl.paused && !videoEl.ended) currentAudioEl.play().catch(() => {});
    else holdAudioUntilFrame();
  }

  /**
   * Switches audio track keeping position and play state, like a
   * quality switch. Returns true when the switch actually happened;
   * a metadata-only track (no URL, no stream naming it, no resolver)
   * is reported, never faked.
   */
  async function setAudioTrack(trackId) {
    const track = audioTracks.find((t) => t.id === String(trackId));
    if (!track) return false;
    if (selectedAudio && selectedAudio.id === track.id) return true;
    const t = videoEl.currentTime || 0;
    const wasPlaying = !videoEl.paused && !videoEl.ended;
    const trackStream = streamForAudioTrack(streams, track.id, currentStream?.height || 0);
    let resolvedUrl = track.url || null;
    if (!trackStream && !resolvedUrl && typeof opts.resolveAudioTrack === "function") {
      try {
        const r = await opts.resolveAudioTrack(track);
        resolvedUrl = typeof r === "string" ? r : r?.url || r?.audioUrl || null;
        if (r && typeof r === "object" && r.kind) {
          selectedAudio = track;
          await load(r, { resumeAt: t, resumePlay: wasPlaying });
          return finishAudioSwitch(track);
        }
      } catch { /* honest failure below */ }
    }
    if (trackStream && trackStream !== currentStream) {
      selectedAudio = track;
      await load(trackStream, { resumeAt: t, resumePlay: wasPlaying });
      return finishAudioSwitch(track);
    }
    if (resolvedUrl) {
      selectedAudio = { ...track, url: resolvedUrl };
      audioTracks = audioTracks.map((x) => (x.id === track.id ? selectedAudio : x));
      if (audioOnly) {
        // Re-point the element at the new dub; the separate
        // <audio> element stays cleared.
        await enterAudioOnly({ resumeAt: t, resumePlay: wasPlaying });
        return finishAudioSwitch(track);
      }
      if (currentStream && currentStream.kind === "dash_pair") {
        separateAudio = false;
        if (videoEl.muted && !userMuted && audioGateOpen) setVideoMuted(false);
        if (!currentAudioEl) {
          applySeparateAudio(resolvedUrl);
          separateAudio = false;
          gateMutedVideo = !audioGateOpen && !userMuted;
          setVideoMuted(userMuted || !audioGateOpen);
          syncVolume();
        }
        else {
          if (currentAudioEl.getAttribute("src") !== resolvedUrl) {
            currentAudioEl.src = resolvedUrl;
            currentAudioEl.preload = "auto";
            currentAudioEl.load();
          }
          applySpeed(currentAudioEl, videoEl.playbackRate || 1);
          syncVolume();
          seekBoth(t);
          if (wasPlaying && audioGateOpen) currentAudioEl.play().catch(() => {});
        }
      } else {
        applySeparateAudio(resolvedUrl);
      }
      return finishAudioSwitch(track);
    }
    if (trackStream === currentStream) {
      selectedAudio = track;
      // Leaving a dub override for the stream's own audio (or the
      // reverse) changes the audio-only source: re-point it.
      if (audioOnly) await enterAudioOnly({ resumeAt: t, resumePlay: wasPlaying });
      return finishAudioSwitch(track);
    }
    playerToast(`Audio track "${audioTrackLabel(track)}" has no playable stream in this video`, 3600);
    return false;
  }
  function finishAudioSwitch(track) {
    qoe.audioSwitches++;
    noteQoe("audio-switch", { language: track.language || track.id, isAutoDubbed: track.isAutoDubbed });
    // Recorded for a future explicit default-audio setting only;
    // the next video still starts on Original. Not in incognito.
    if (!incognitoNow()) {
      try { localStorage.setItem("yt.audio-language", track.language || track.id); } catch { /* ignore */ }
    }
    playerToast(`Audio ${audioTrackLabel(track)}`, 1800);
    try { opts.onAudioTrack && opts.onAudioTrack(track); } catch { /* ignore */ }
    repaintExtras();
    return true;
  }

  /* ---- subtitle delay ---- */
  const applySubtitleDelay = () => {
    try {
      for (const track of videoEl.textTracks || []) {
        if (track.mode === "showing" && track.cues) {
          applySubtitleDelayToCues([...track.cues], subtitleDelayMs);
        }
      }
    } catch { /* ignore */ }
  };
  const setSubtitleDelay = (ms, announce = true) => {
    subtitleDelayMs = clampSubtitleDelay(ms);
    try { localStorage.setItem("yt.subtitle-delay-ms", String(subtitleDelayMs)); } catch { /* ignore */ }
    applySubtitleDelay();
    if (announce) playerToast(`Subtitle delay ${formatSubtitleDelay(subtitleDelayMs)}`, 1600);
    repaintExtras();
    return subtitleDelayMs;
  };
  let lastCuePoll = 0;
  onExtra(videoEl, "timeupdate", () => {
    const now = Date.now();
    if (subtitleDelayMs && now - lastCuePoll > 600) {
      lastCuePoll = now;
      applySubtitleDelay(); // cues that loaded after the offset was set
    }
  });
  try {
    if (videoEl.textTracks && videoEl.textTracks.addEventListener) {
      onExtra(videoEl.textTracks, "addtrack", () => setTimeout(applySubtitleDelay, 300));
    }
  } catch { /* ignore */ }
  // G/H subtitle delay, VLC style (G -, H +, Shift = 5 steps).
  // No popup row: the toast shows the delay in ms.
  onExtra(typeof document !== "undefined" ? document : null, "keydown", (e) => {
    if (stopped || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code !== "KeyG" && e.code !== "KeyH") return;
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    const root = playerRoot();
    if (root && root.hidden) return;
    e.preventDefault();
    const step = SUBTITLE_DELAY_STEP_MS * (e.shiftKey ? 5 : 1);
    setSubtitleDelay(subtitleDelayMs + (e.code === "KeyH" ? step : -step));
  });

  // While a dub plays over a muted progressive/HLS video, the mute
  // button / M key must toggle the dub, not unmute the original.
  const toggleSeparateMute = () => {
    userMuted = !userMuted;
    try {
      const prefs = JSON.parse(localStorage.getItem("youtube.player.prefs")) || {};
      localStorage.setItem("youtube.player.prefs", JSON.stringify({ ...prefs, muted: userMuted }));
    } catch { /* ignore */ }
    syncVolume();
    const btn = document.getElementById("p-mute");
    if (btn) btn.innerHTML = icon(userMuted || videoEl.volume === 0 ? "volumeOff" : "volume", 18);
    const vol = document.getElementById("p-vol");
    if (vol && document.activeElement !== vol) vol.value = Math.round((userMuted ? 0 : videoEl.volume) * 100);
  };
  if (typeof window !== "undefined") {
    onExtra(window, "click", (e) => {
      if (!separateAudio || stopped) return;
      if (e.target.closest && e.target.closest("#p-mute")) {
        e.preventDefault();
        e.stopPropagation();
        toggleSeparateMute();
      }
    }, true);
    onExtra(window, "keydown", (e) => {
      if (!separateAudio || stopped || e.code !== "KeyM" || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      e.preventDefault();
      e.stopPropagation();
      toggleSeparateMute();
    }, true);
  }

  /* ---- QoE rebuffer + bandwidth sampling ---- */
  let rebufferStartedAt = null;
  onExtra(videoEl, "waiting", () => {
    if (firstFrameSeen && !videoEl.seeking && !stopped && rebufferStartedAt == null) {
      rebufferStartedAt = Date.now();
    }
  });
  onExtra(videoEl, "playing", () => {
    if (rebufferStartedAt != null) {
      const ms = Date.now() - rebufferStartedAt;
      rebufferStartedAt = null;
      if (ms > 120) {
        qoe.rebufferCount++;
        qoe.rebufferMs += ms;
        noteQoe("rebuffer", { ms, count: qoe.rebufferCount });
      }
    }
  });
  let bwSample = null;
  let bwMemory = bandwidthMemory;
  let bwFreshSamples = 0; // samples proven this session, not remembered
  let bwWrittenAt = 0;
  // Auto quality, mid-video: on the bandwidth sampler's cadence,
  // ask yt-auto-quality.js whether the measured connection still
  // earns the current rendition (or a higher one), under the
  // preferred-quality cap. The ramp owns the start-of-video climb
  // and the stall watchdog owns emergencies; this owns the long
  // middle where the network changes under a playing video. An
  // explicit popup pick is never overridden.
  const maybeAdaptQuality = (now = Date.now()) => {
    if (stopped || busy || !currentStream || mode === "hls" || explicitQuality || audioOnly) return null;
    if (!firstFrameSeen || videoEl.paused || videoEl.ended || videoEl.seeking) return null;
    const pool = (selectedAudio && streamsForTrack(selectedAudio.id)) || streams;
    const byHeight = new Map();
    for (const s of Array.isArray(pool) ? pool : []) {
      if (!s || !s.url || s.kind === "hls" || !(s.height > 0)) continue;
      byHeight.set(s.height, betterSameHeight(byHeight.get(s.height), s));
    }
    const ladder = [...byHeight.values()].map((s) => ({
      height: s.height, bitrateKbps: approxBitrateKbps(s.height, s),
    }));
    const t = videoEl.currentTime || 0;
    const duration = videoEl.duration || 0;
    let connectionKbps = 0;
    try {
      const downlink = Number(navigator?.connection?.downlink) || 0; // Mbps
      if (downlink > 0) connectionKbps = Math.round(downlink * 1000);
    } catch { /* no Network Information API */ }
    const decision = adaptiveQualityDecision({
      ladder,
      currentHeight: currentStream.height || 0,
      capHeight: capHeight(),
      // Remembered bandwidth shaped the start plan; only samples
      // proven in this session may move quality mid-video: buffer
      // growth, or timed MSE segment fetches (fetchKbpsEma).
      estimateKbps: Math.max(bwFreshSamples > 0 ? bwMemory?.kbps || 0 : 0, fetchKbpsEma),
      connectionKbps,
      bufferedAhead: bufferedAheadAt(videoEl.buffered, t),
      explicit: explicitQuality,
      paused: !!videoEl.paused,
      ended: !!videoEl.ended,
      seamless: !!(mse && mse.active),
      sinceSwitchMs: now - lastQualitySwitchAt,
      playedSecs,
      remainingSecs: duration > 0 ? Math.max(0, duration - t) : 0,
    });
    if (!decision) return null;
    if (rampTarget && decision.action === "up") return null; // ramp owns the climb
    // On the Android src-swap path any quality change re-sources the
    // <video> (a visible reload), so Auto only steps DOWN there — a
    // rendition the link cannot carry. Climbing is the start plan's
    // job (bandwidth memory) and the user's manual pick.
    if (decision.action === "up" && isAndroid() && !(mse && mse.active)) return null;
    // Same path, down: a src re-source throws away the buffer, so
    // an estimate-only downshift while seconds of buffer remain
    // causes the stall it claims to prevent (loading + flicker
    // on a link that was coping). Android Auto steps down only
    // when the buffer is actually draining toward empty; the
    // stall watchdog owns the emergency case.
    if (decision.action === "down" && isAndroid() && !(mse && mse.active) &&
        bufferedAheadAt(videoEl.buffered, t) >= 4) return null;
    const target = pickQuality(pool, decision.targetHeight);
    if (!target || target === currentStream || (target.height || 0) > capHeight()) return null;
    if (decision.action === "down") rampTarget = null;
    lastQualitySwitchAt = now;
    qoe.qualitySwitches.push({
      from: currentStream.height || 0, to: target.height || 0,
      atSecs: Math.round(t), manual: false, auto: decision.action,
      estimateKbps: decision.estimateKbps, seamless: !!(mse && mse.active),
    });
    noteQoe(`quality-auto-${decision.action}`, {
      toHeight: target.height || 0, estimateKbps: decision.estimateKbps,
      reason: decision.reason,
    });
    try {
      if (attemptId != null) {
        notePlayback(attemptId, `quality-auto-${decision.action}`, {
          fromHeight: qoe.qualitySwitches[qoe.qualitySwitches.length - 1].from,
          toHeight: target.height || 0, estimateKbps: decision.estimateKbps,
          reason: decision.reason, atSecs: Math.round(t),
        });
      }
    } catch { /* diagnostics never breaks playback */ }
    // No toast for Auto moves: the Quality row label follows the
    // rendition (notifyQuality), and a toast on every network
    // downshift was repeated noise over the picture.
    switchQualityTo(target, { gen: qualityGen });
    return decision;
  };
  // Settings changed the preferred quality mid-video: re-cap now.
  // A lowered cap comes down at once (decision reason "cap"); a
  // raised cap / Auto earns its climb through the normal gates.
  // A manual popup pick outranks the setting: the new pref is
  // stored for the next Auto release and moves nothing now —
  // not adaptive, not the ramp, not the HLS level.
  if (typeof window !== "undefined") {
    onExtra(window, QUALITY_PREF_EVENT, (e) => {
      if (stopped) return;
      qualityPref = normalizeQualityPref(e.detail?.maxHeight);
      if (explicitQuality) return;
      if (rampTarget && (rampTarget.height || 0) > capHeight()) {
        const pool = (selectedAudio && streamsForTrack(selectedAudio.id)) || streams;
        const next = pickSwitchStream(pool, capHeight());
        rampTarget = next && (next.height || 0) > (currentStream?.height || 0) ? next : null;
      }
      applyHlsQuality();
      maybeAdaptQuality();
    });
  }
  const bufferedEndAt = (t) => {
    try {
      for (let i = 0; i < videoEl.buffered.length; i++) {
        if (videoEl.buffered.start(i) <= t + 0.5) return videoEl.buffered.end(i);
      }
    } catch { /* ignore */ }
    return 0;
  };
  onExtra(videoEl, "timeupdate", () => {
    if (audioOnly) { bwSample = null; return; }
    if (stopped || videoEl.paused || videoEl.seeking || !firstFrameSeen) return;
    const now = Date.now();
    const end = bufferedEndAt(videoEl.currentTime || 0);
    if (!bwSample) { bwSample = { at: now, end }; return; }
    const wallSecs = (now - bwSample.at) / 1000;
    if (wallSecs < 2) return;
    const gainedSecs = end - bwSample.end;
    bwSample = { at: now, end };
    // Buffered seconds gained per wall second, at this rendition's
    // bitrate, is the throughput the connection just proved —
    // unless the buffer is deep and Chromium stopped downloading
    // ahead, in which case the sample proves nothing (see
    // bandwidthSampleKbps) and must not drag the memory down.
    sampleTruth("tick");
    const kbps = bandwidthSampleKbps({
      gainedSecs, wallSecs,
      bufferedAhead: Math.max(0, end - (videoEl.currentTime || 0)),
      height: currentStream?.height, stream: currentStream,
    });
    if (kbps) {
      bwMemory = foldBandwidthSample(bwMemory, kbps, qoe.rebufferCount === 0 ? qoe.startHeight : 0);
      bwFreshSamples++;
      if (now - bwWrittenAt > 5000) {
        bwWrittenAt = now;
        writeBandwidthMemory(bwMemory);
      }
    }
    // Adapt even on a no-sample tick: a draining buffer or a
    // changed downlink is signal enough for the decision.
    maybeAdaptQuality(now);
  });

  /* ---- settings popup injection (AniFam one-line dropdown) ---- */
  let audioSelectOpen = false;
  let chaptersSelectOpen = false;
  const elx = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "html") node.innerHTML = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (k === "hidden") node.hidden = !!v;
      else node.setAttribute(k, v);
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      node.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return node;
  };
  // AniFam _selectField, copied: label + one-line box (current value
  // + chevron) + overlay list that never grows the sheet.
  const selectFieldX = (label, open, currentLabel, options, onToggle) => {
    const menu = elx("div", { class: "pm-list pm-lang-menu pm-select-menu", role: "listbox", hidden: !open },
      options.map((o) => elx("button", {
        class: "pm-row" + (o.active ? " on" : ""), type: "button", role: "option",
        "aria-selected": String(!!o.active),
        onclick: o.onclick,
      }, elx("span", { class: "pm-row-name" }, o.label),
         elx("span", { class: "pm-row-check", html: icon("check", 14) }))));
    return elx("div", { class: "pm-field pm-select-field", "data-yt-extra": label.toLowerCase() },
      elx("span", { class: "pm-field-label" }, label),
      elx("div", { class: "pm-select" },
        elx("button", {
          class: "pm-lang-btn" + (open ? " on" : ""), type: "button",
          "aria-haspopup": "listbox", "aria-expanded": String(open), title: label,
          onclick: onToggle,
        }, elx("span", { class: "pm-lang-name" }, currentLabel),
           elx("span", { class: "pm-lang-chev", html: icon("chevronDown", 14) })),
        menu));
  };
  const durationSecs = () =>
    videoEl.duration || opts.durationSecs || watchPayload.details?.durationSecs || 0;
  const currentChapters = () => normalizeChapters(extras.chapters, durationSecs());

  function injectMenuExtras(menu) {
    if (!menu || menu.hidden || menu.querySelector("[data-yt-extra]")) return;
    const groupEl = menu.querySelector(".pm-group");
    if (!groupEl) return;
    const fields = [...groupEl.querySelectorAll(":scope > .pm-field")];
    const fieldByLabel = (name) =>
      fields.find((f) => f.querySelector(".pm-field-label")?.textContent.trim() === name);
    let anchor = fieldByLabel("Quality") || fieldByLabel("Speed") || fields[fields.length - 1] || null;
    const insertAfter = (node) => {
      if (anchor && anchor.parentElement === groupEl) anchor.after(node);
      else groupEl.append(node);
      anchor = node;
    };
    // Audio: AniFam hides the field at one track; with more, the
    // box shows the current voice and every track lists inside,
    // Original first.
    if (audioTracks.length > 1) {
      insertAfter(selectFieldX(
        "Audio", audioSelectOpen, audioTrackLabel(selectedAudio),
        audioTracks.map((track) => ({
          label: audioTrackLabel(track),
          active: !!selectedAudio && selectedAudio.id === track.id,
          onclick: async () => {
            audioSelectOpen = false;
            await setAudioTrack(track.id);
            repaintExtras();
          },
        })),
        () => { audioSelectOpen = !audioSelectOpen; chaptersSelectOpen = false; repaintExtras(); }
      ));
    }
    const chapters = currentChapters();
    if (chapters.length) {
      const active = chapterAt(chapters, videoEl.currentTime || 0);
      insertAfter(selectFieldX(
        "Chapters", chaptersSelectOpen,
        active ? active.title : "Chapters",
        chapters.map((c) => ({
          label: `${formatDuration(c.start)}  ${c.title}`,
          active: !!active && active.start === c.start,
          onclick: () => {
            chaptersSelectOpen = false;
            seekBoth(c.start + 0.01);
            if (videoEl.paused) videoEl.play().catch(() => {});
            repaintExtras();
          },
        })),
        () => { chaptersSelectOpen = !chaptersSelectOpen; audioSelectOpen = false; repaintExtras(); }
      ));
    }
    // Flip an open dropdown upward when the sheet bottom would clip it.
    requestAnimationFrame(() => {
      const open = menu.querySelector("[data-yt-extra] .pm-select-menu:not([hidden])");
      if (!open) return;
      const sheet = menu.getBoundingClientRect();
      const box = open.parentElement.getBoundingClientRect();
      const list = open.getBoundingClientRect();
      if (list.height > sheet.bottom - box.bottom && box.top - sheet.top > sheet.bottom - box.bottom) {
        open.classList.add("pm-select-up");
      }
    });
  }
  function repaintExtras() {
    const menu = typeof document !== "undefined" && document.getElementById("p-menu");
    if (!menu || menu.hidden) return;
    menu.querySelectorAll("[data-yt-extra]").forEach((n) => n.remove());
    injectMenuExtras(menu);
  }
  let menuObserver = null;
  const watchMenu = () => {
    const menu = document.getElementById("p-menu");
    if (!menu || typeof MutationObserver === "undefined") return;
    menuObserver = new MutationObserver(() => injectMenuExtras(menu));
    menuObserver.observe(menu, { childList: true });
    extraCleanups.push(() => menuObserver && menuObserver.disconnect());
    injectMenuExtras(menu);
  };

  /* ---- seekbar: storyboard sprite, chapter segments, heatmap ---- */
  let spriteEl = null;
  let tipChapterEl = null;
  const paintTipExtras = (t) => {
    const tip = document.getElementById("p-tip");
    if (!tip) return;
    const frame = tip.querySelector(".seek-tip-frame");
    const clone = tip.querySelector(".seek-tip-video");
    const sb = storyboardFrameAt(extras.storyboard, t, durationSecs());
    if (sb && frame) {
      if (!spriteEl) {
        spriteEl = elx("span", { class: "seek-tip-sprite", "aria-hidden": "true" });
        frame.append(spriteEl);
      }
      const scale = 160 / sb.width;
      spriteEl.style.backgroundImage = `url("${sb.url.replace(/"/g, "%22")}")`;
      spriteEl.style.backgroundSize = `${sb.columns * 160}px ${sb.rows * sb.height * scale}px`;
      spriteEl.style.backgroundPosition = `${-sb.x * scale}px ${-sb.y * scale}px`;
      spriteEl.hidden = false;
      if (clone) clone.style.visibility = "hidden";
      frame.hidden = false;
      frame.style.aspectRatio = `${sb.width} / ${sb.height}`;
    } else if (spriteEl) {
      // No storyboard: the clone-frame preview stays in charge.
      spriteEl.hidden = true;
      if (clone) clone.style.visibility = "";
      if (frame) frame.style.aspectRatio = "";
    }
    const chapters = currentChapters();
    const chapter = chapters.length ? chapterAt(chapters, t) : null;
    if (chapter) {
      if (!tipChapterEl) {
        tipChapterEl = elx("span", { class: "seek-tip-chapter" });
        tip.prepend(tipChapterEl);
      }
      tipChapterEl.textContent = chapter.title;
      tipChapterEl.hidden = false;
    } else if (tipChapterEl) {
      tipChapterEl.hidden = true;
    }
  };
  const paintSeekbarExtras = () => {
    const track = document.getElementById("p-track");
    if (!track) return;
    track.querySelectorAll(".yt-chapter-segs, .yt-heatmap").forEach((n) => n.remove());
    const dur = durationSecs();
    const chapters = currentChapters();
    if (chapters.length && dur > 0) {
      const segs = elx("div", { class: "yt-chapter-segs", "aria-hidden": "true" },
        chapters.map((c) => elx("span", {
          class: "yt-chapter-seg",
          title: c.title,
          style: `left:${(c.start / dur) * 100}%;width:calc(${((c.end - c.start) / dur) * 100}% - 3px)`,
        })));
      track.prepend(segs);
    }
    const points = normalizeHeatmap(extras.heatmap, dur);
    if (points.length && dur > 0) {
      const path = heatmapPath(points, dur);
      if (path) {
        const heat = elx("div", {
          class: "yt-heatmap", "aria-hidden": "true",
          html: `<svg viewBox="0 0 100 100" preserveAspectRatio="none"><path d="${path}"></path></svg>`,
        });
        track.prepend(heat);
      }
    }
  };
  const mountSeekbarExtras = () => {
    const track = document.getElementById("p-track");
    const seek = document.getElementById("p-seek");
    if (!track) return;
    paintSeekbarExtras();
    // Registered after chrome's own handlers, so the sprite/chapter
    // label paints over the clone-frame tip chrome just drew.
    onExtra(track, "mousemove", (e) => {
      const rect = track.getBoundingClientRect();
      if (!rect.width) return;
      const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      paintTipExtras(frac * durationSecs());
    }, { passive: true });
    if (seek) {
      onExtra(seek, "input", () => {
        paintTipExtras((Number(seek.value) / 1000) * durationSecs());
      });
    }
    onExtra(track, "mouseleave", () => {
      if (spriteEl) spriteEl.hidden = true;
      if (tipChapterEl) tipChapterEl.hidden = true;
      const clone = track.querySelector(".seek-tip-video");
      if (clone) clone.style.visibility = "";
    }, { passive: true });
    onExtra(videoEl, "loadedmetadata", paintSeekbarExtras);
  };
  if (typeof window !== "undefined") {
    onExtra(window, PLAYER_PREFS_EVENT, (e) => {
      if (stopped || e.detail?.audioPref === undefined || audioTracks.length < 2) return;
      const target = pickPreferredAudioTrack(audioTracks, readPlayerPrefs().audioPref);
      if (target && target.id !== selectedAudio?.id) setAudioTrack(target.id);
    });
  }
  const mountExtras = () => {
    if (typeof document === "undefined") return;
    watchMenu();
    mountSeekbarExtras();
    if (subtitleDelayMs) setTimeout(applySubtitleDelay, 400);
  };
  const cleanupExtras = () => {
    extraCleanups.splice(0).forEach((fn) => { try { fn(); } catch { /* ignore */ } });
    const track = typeof document !== "undefined" && document.getElementById("p-track");
    if (track) track.querySelectorAll(".yt-chapter-segs, .yt-heatmap").forEach((n) => n.remove());
    if (spriteEl) { spriteEl.remove(); spriteEl = null; }
    if (tipChapterEl) { tipChapterEl.remove(); tipChapterEl = null; }
    const menu = typeof document !== "undefined" && document.getElementById("p-menu");
    if (menu) menu.querySelectorAll("[data-yt-extra]").forEach((n) => n.remove());
    // Finalise QoE + bandwidth memory for the next start.
    qoe.endedAt = new Date().toISOString();
    if (qoe.firstFrameMs != null) {
      // The QoE ring names videos watched: no write in incognito.
      if (!incognitoNow()) {
        try {
          const ring = pushQoeRing(readQoeRing(), { ...qoe });
          localStorage.setItem(QOE_KEY, JSON.stringify(ring));
        } catch { /* ignore */ }
      }
      if (bwMemory) writeBandwidthMemory(bwMemory);
      sampleTruth("summary");
      noteQoe("qoe-summary", {
        firstFrameMs: qoe.firstFrameMs,
        rebufferCount: qoe.rebufferCount,
        rebufferMs: qoe.rebufferMs,
        qualitySwitches: qoe.qualitySwitches.length,
        actualWidth: qoe.actualWidth, actualHeight: qoe.actualHeight,
        streamBitrateKbps: qoe.streamBitrateKbps, codec: qoe.codec,
        mismatch: qoe.mismatch,
        droppedFrames: qoe.droppedFrames, totalFrames: qoe.totalFrames,
        audioSeeks: qoe.audioSeeks,
      });
    }
  };

  /* ---- stall watchdog ----
   * A throttled direct URL and an over-cap quality both present as
   * endless buffering with no error event. Once a second: if the
   * element has been waiting (or has no first frame) past the
   * threshold, switch direct -> proxy, else downshift Auto quality
   * one step. Actions are spaced so each gets time to prove itself. */
  const checkStall = async () => {
    if (stopped || busy || !currentStream || mode === "hls" || audioOnly) return;
    if (videoEl.paused || videoEl.ended || videoEl.seeking) {
      waitingSince = null;
      loadStartedAt = Date.now(); // a pause is not a stall
      return;
    }
    if (!videoEl.getAttribute("src") && !videoEl.currentSrc) return;
    const now = Date.now();
    const ready = (videoEl.readyState || 0) >= 3;
    if (ready) { waitingSince = null; return; }
    if (waitingSince == null) waitingSince = firstFrameSeen ? now : loadStartedAt;
    const stallStart = Math.max(waitingSince, lastStallActionAt);
    const pool = (selectedAudio && streamsForTrack(selectedAudio.id)) || streams;
    const lower = pickDownshift(pool, currentStream);
    const action = stallAction({
      // MSE fetches already go through the proxy: a stall there
      // is a connection limit, so it takes the downshift branch.
      mode: mode === "mse" ? "proxy" : mode,
      explicit: explicitQuality,
      currentHeight: currentStream.height || 0,
      lowerHeight: lower ? lower.height || 0 : 0,
      stallMs: now - stallStart,
      firstFrameSeen,
      bufferedAhead: bufferedAheadAt(videoEl.buffered, videoEl.currentTime || 0),
      sinceLastActionMs: lastStallActionAt ? now - lastStallActionAt : Infinity,
    });
    // MSE data buffered but no frame presented for 10s: the
    // decoder is not going to present this rendition here.
    // Bounded end instead of downshifting/spinning forever —
    // mseFallback latches MSE off and src-swaps in place.
    if (mseStallFallback({
      mode, firstFrameSeen, stallMs: now - stallStart,
      bufferedAhead: bufferedAheadAt(videoEl.buffered, videoEl.currentTime || 0),
    })) {
      mseFallback(new Error("MSE buffered but no first frame presented"));
      return;
    }
    if (!action) {
      if (mode === "mse" && mse) mse.wake(); // nudge the fetch pump
      return;
    }
    lastStallActionAt = now;
    waitingSince = now;
    if (action === "proxy") {
      busy = true;
      try {
        noteQoe("stall-proxy", { atSecs: Math.round(videoEl.currentTime || 0) });
        await switchToProxy(currentStream);
      } finally { busy = false; }
      return;
    }
    if (lower) {
      rampTarget = null;
      lastQualitySwitchAt = now;
      qoe.qualitySwitches.push({
        from: currentStream.height || 0, to: lower.height || 0,
        atSecs: Math.round(videoEl.currentTime || 0), manual: false,
        seamless: !!(mse && mse.active),
      });
      noteQoe("stall-downshift", { toHeight: lower.height || 0 });
      // No toast: Auto quality moves stay silent (see adaptive).
      switchQualityTo(lower, { gen: qualityGen });
    }
  };
  const stallTimer = typeof setInterval === "function"
    ? setInterval(() => { checkStall().catch(() => {}); }, 1000)
    : null;

  holdAudioUntilFrame();
  await load(currentStream, { resumeAt: Number(opts.startAt) || 0 });
  mountExtras();

  return {
    async setQuality(maxHeight, { explicit = true } = {}) {
      // No quality to switch in audio-only, and no lock to take:
      // the pick is dropped, not stored to land on exit.
      if (audioOnly) return;
      // Auto (0 / "auto"): the only release of a manual lock.
      // Hand quality back to the adaptive engine under the
      // preferred-quality cap, and evaluate at once instead of
      // waiting out the switch cooldown — picking Auto is itself
      // the user's explicit action.
      if (maxHeight === 0 || maxHeight === "auto" || maxHeight == null) {
        explicitQuality = false;
        explicitHeight = 0;
        qualityGen++;
        rampTarget = null;
        lastQualitySwitchAt = Date.now() - 60000;
        applyHlsQuality();
        maybeAdaptQuality();
        return;
      }
      // A non-explicit (Auto-path) move never overrides a manual
      // lock: only the user's Auto pick above releases it.
      if (!explicit && explicitQuality) return;
      const pool = (selectedAudio && streamsForTrack(selectedAudio.id)) || streams;
      const next = pickSwitchStream(pool, maxHeight);
      // A popup pick is exact and locks: cancel the ramp, any
      // pending MSE Auto switch and any in-flight Auto load, and
      // bump the generation so nothing decided earlier can land
      // on top of it. The lock holds even when the pick is the
      // rendition already playing.
      if (explicit) {
        explicitQuality = true;
        explicitHeight = next?.height || Number(maxHeight) || 0;
        rampTarget = null;
        qualityGen++;
        // Invalidate an in-flight Auto load — but never the
        // initial load when the pick is the starting rendition
        // and no frame has presented yet (nothing would reload).
        if (next !== currentStream || firstFrameSeen) loadSeq++;
        switchSeq++;
        if (mse) mse.cancelDesired();
        applyHlsQuality();
      }
      lastQualitySwitchAt = Date.now();
      if (next && next !== currentStream) {
        qoe.qualitySwitches.push({
          from: currentStream ? currentStream.height || 0 : 0,
          to: next.height || 0,
          atSecs: Math.round(videoEl.currentTime || 0), manual: !!explicit,
          seamless: !!(mse && mse.active),
        });
        noteQoe("quality-switch", { toHeight: next.height || 0 });
        // Segment switch on MSE (no restart, audio untouched);
        // src swap at the same position otherwise, last frame
        // held over the element until the new rendition presents.
        await switchQualityTo(next, { manual: !!explicit, gen: qualityGen });
      } else if (explicit) {
        notifyQuality("manual-lock");
      }
    },
    stop() {
      stopped = true;
      qualityGen++;
      releaseFrameHold();
      offSponsorBlock?.();
      // Hand the element back with the USER's mute state, not our
      // forced separate-audio/gate mute (silent-next-video bug).
      if (separateAudio || gateMutedVideo) setVideoMuted(userMuted);
      gateMutedVideo = false;
      if (stallTimer != null) clearInterval(stallTimer);
      cleanupExtras();
      destroyMse();
      destroyHls();
      videoEl.removeEventListener("play", onPlay);
      videoEl.removeEventListener("pause", onPause);
      videoEl.removeEventListener("ended", onEnded);
      videoEl.removeEventListener("seeked", onSeeked);
      videoEl.removeEventListener("ratechange", onRate);
      videoEl.removeEventListener("volumechange", syncVolume);
      videoEl.removeEventListener("error", onVideoError);
      videoEl.removeEventListener("timeupdate", syncAudio);
      videoEl.removeEventListener("waiting", onWaiting);
      if (gateFallbackTimer) { clearTimeout(gateFallbackTimer); gateFallbackTimer = null; }
      videoEl.removeEventListener("timeupdate", onTimeUpdate);
      videoEl.removeEventListener("timeupdate", onRampCheck);
      videoEl.removeEventListener("playing", onPlaying);
      videoEl.removeEventListener("resize", onVideoResize);
      if (currentAudioEl) currentAudioEl.removeEventListener("error", onAudioError);
      try { videoEl.pause(); } catch { /* ignore */ }
      if (currentAudioEl) {
        try { currentAudioEl.pause(); } catch { /* ignore */ }
        try { currentAudioEl.removeAttribute("src"); currentAudioEl.load(); } catch { /* ignore */ }
      }
      try { videoEl.removeAttribute("src"); videoEl.load(); } catch { /* ignore */ }
      if (status.parentElement) status.remove();
    },
    getTime() { return videoEl.currentTime || 0; },
    seekTo(t) { seekBoth(Math.max(0, Number(t) || 0), true); },
    setSpeed(rate) {
      applySpeed(videoEl, rate);
      if (!audioOnly && currentAudioEl) applySpeed(currentAudioEl, videoEl.playbackRate);
    },
    setSponsorBlock(on, segments) {
      sponsorOn = !!on;
      if (Array.isArray(segments) && segments.length) {
        sponsorSegments = segments;
        sponsorFetchedFor = sponsorVideoId;
      }
      if (sponsorOn) { ensureSponsorSegments(); checkSponsorSkip(); }
    },
    setStreams(nextStreams, nextSegments) {
      streams = Array.isArray(nextStreams) ? nextStreams : streams;
      if (mse && mse.active && Array.isArray(nextStreams)) {
        // Fresh signed URLs for the same video: point the segment
        // engine (and any pending switch) at them so upcoming
        // segment fetches do not ride the expiring URLs.
        const fresh = nextStreams.find((s) => s && s.kind === "dash_pair" &&
          currentStream && s.height === currentStream.height);
        if (fresh && fresh.url !== currentStream.url) {
          mse.retarget(fresh);
          currentStream = fresh;
        }
        mse.replaceDesired(nextStreams);
      }
      if (Array.isArray(nextStreams)) {
        audioTracks = normalizeAudioTracks(extras.audioTracks, streams);
        if (selectedAudio && !audioTracks.some((t) => t.id === selectedAudio.id)) {
          selectedAudio = defaultAudioTrack(audioTracks, resolveDefaultAudioLanguage());
        }
        repaintExtras();
      }
      if (Array.isArray(nextSegments)) {
        sponsorSegments = nextSegments;
        if (nextSegments.length) sponsorFetchedFor = sponsorVideoId;
      }
      // Fresh URLs for the same video: point a pending ramp at the
      // new list's cap pick instead of a stale signed URL.
      if (rampTarget && !explicitQuality && !ramped) {
        const next = pickSwitchStream(streams, capHeight());
        rampTarget = next && (next.height || 0) > (currentStream?.height || 0) ? next : null;
      }
    },
    setAudioTrack,
    setAudioOnly,
    get audioOnly() { return audioOnly; },
    get audioTracks() { return [...audioTracks]; },
    get audioTrack() { return selectedAudio; },
    setSubtitleDelay,
    get subtitleDelayMs() { return subtitleDelayMs; },
    get chapters() { return currentChapters(); },
    qoe() { return { ...qoe }; },
    /** Late-arriving watch extras (re-resolve / integration). */
    setWatchExtras(next = {}) {
      if (next.audioTracks) {
        extras.audioTracks = next.audioTracks;
        audioTracks = normalizeAudioTracks(next.audioTracks, streams);
        if (!selectedAudio || !audioTracks.some((t) => t.id === selectedAudio.id)) {
          selectedAudio = defaultAudioTrack(audioTracks, resolveDefaultAudioLanguage());
        }
      }
      if (next.storyboard !== undefined) extras.storyboard = next.storyboard;
      if (next.chapters !== undefined) extras.chapters = next.chapters;
      if (next.heatmap !== undefined) extras.heatmap = next.heatmap;
      paintSeekbarExtras();
      repaintExtras();
    },
    get audioEl() { return currentAudioEl; },
    get height() { return currentStream ? currentStream.height || 0 : 0; },
    truth() { return sampleTruth("menu"); },
    truthLine() { return formatTruthLine(sampleTruth("menu")); },
    get duration() { return videoEl.duration || 0; },
    get stream() { return currentStream; },
    get mode() { return mode; },
    get seamless() { return !!(mse && mse.active); },
    get rampPending() { return !!rampTarget; },
    get explicitQuality() { return explicitQuality; },
    /** True while Auto owns quality (no exact popup pick). */
    get autoQuality() { return !explicitQuality; },
    /** Preferred quality in effect: 0 = Auto, else the manual cap. */
    get qualityPref() { return qualityPref; },
  };
}

/** The quality picker options for the available streams (heights, best first).
 *  The label is derived from the height, never trusted blindly: a
 *  backend label whose number disagrees with its own height field
 *  ("720p" on a 480 stream) is replaced, while a matching label
 *  keeps its suffix ("720p60", "1080p Premium"). */
export function qualityOptions(streams) {
  const byHeight = new Map();
  const consider = (s) => {
    if (!s.height) return;
    byHeight.set(s.height, betterSameHeight(byHeight.get(s.height), s));
  };
  for (const s of streams || []) if (s.kind === "dash_pair") consider(s);
  if (!byHeight.size) {
    for (const s of streams || []) if (s.kind !== "hls") consider(s);
  }
  const opts = [...byHeight.values()].map((s) => {
    const label = String(s.label || "");
    const claimed = Number((label.match(/^(\d+)\s*p/i) || [])[1]) || 0;
    const base = claimed === s.height ? label : `${s.height}p`;
    return {
      value: s.height,
      label: /^(2160p|1440p|1080p)$/.test(base)
        ? base + (s.height >= 2160 ? " 4K" : " HD")
        : base,
    };
  });
  opts.sort((a, b) => b.value - a.value);
  return opts;
}
