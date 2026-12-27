// Downloads page + modal + offline playback: AniFam's downloads
// system ported to the YouTube file pair.
//
// AniFam (downloads.js + anifam-core/downloads.rs): at most two
// grabs at once with a FIFO Waiting queue, Pause/Resume that never
// refetches saved work, retry with backoff, a smoothed live speed,
// failed/paused/interrupted downloads parked on disk with Resume,
// quality + subtitle choices and an estimated size in the modal,
// Pause all / Resume all / Cancel all.
//
// Here the transfer is one video+audio file pair, so pause/resume
// rides on HTTP Range over the saved `.part` files (backend:
// youtube/downloads.rs + yt_commands.rs). The modal also offers
// audio-only (the pair's audio file alone) and one subtitle track
// saved as WebVTT for offline playback. Size comes from the
// stream's contentLength / bitrate estimate, in one place only.
//
// Offline playback plays the downloaded pair (or audio file) in
// the AniFam player chrome, with next/previous and auto-next
// walking the completed downloads queue.

import { escapeHtml, formatDuration, bestThumbnail, state } from "./yt-state.js";
import { icon } from "./icons.js";
import { formatBytes } from "./yt-player.js";
import { videoMeta } from "./yt-cache.js";
import {
  skeletonRowsPage,
  emptyState,
  errorState,
  wireStateActions,
  isOfflineError,
  paintPage,
  toast,
  confirmModal,
  openModal,
} from "./yt-shell.js";
import { openSession, closeSession, enterMini, hasSession, currentVideoId, bindMediaSession } from "./yt-chrome.js";

/* --------------------------- backend calls -------------------------- */
// All through the yt-bridge api (window.youtube): pause, resume,
// cancel and start-with-options are bridge methods there. No
// direct Tauri invoke from the page.

export async function downloadPause(api, id) {
  if (typeof api?.downloadPause !== "function") {
    throw new Error("Pause needs the updated backend");
  }
  return api.downloadPause(id);
}

export async function downloadResume(api, id) {
  // False (not a throw) when resume is unavailable, so callers can
  // fall back to a fresh start with the parked options.
  if (typeof api?.downloadResume !== "function") return false;
  return api.downloadResume(id);
}

export async function downloadCancel(api, id) {
  if (typeof api?.downloadCancel !== "function") {
    throw new Error("Cancel is unavailable");
  }
  return api.downloadCancel(id);
}

/** Starts with the modal's options (audio-only, subtitle track,
 *  exact audio rendition/track). */
export async function downloadStartEx(api, videoId, height, opts = {}) {
  if (typeof api?.downloadStart !== "function") {
    throw new Error("Downloads need the updated backend");
  }
  return api.downloadStart(videoId, height, {
    audioOnly: !!opts.audioOnly,
    // null = backend default track, "" = no subtitles.
    subtitleLang: opts.subtitleLang ?? null,
    audioItag: opts.audioItag || null,
    audioTrackId: opts.audioTrackId || null,
  });
}

/* --------------------------- active registry ------------------------ */
// Downloads started this session, keyed by video id, so the page can
// show live progress even when the download was started from the
// watch page. Events are wired once at app start (yt-app).

const active = new Map();
const listeners = new Set();

export function listActiveDownloads() {
  return [...active.values()];
}

function notifyActive() {
  for (const fn of [...listeners]) {
    try { fn(listActiveDownloads()); } catch { /* listener gone */ }
  }
}

export function onActiveDownloadsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function metaFor(id) {
  try {
    const m = videoMeta.get(id);
    if (!m) return {};
    return {
      title: m.title || "",
      channel: m.channelName || "",
      thumb: bestThumbnail(m.thumbnails, 360) || m.thumb || "",
    };
  } catch {
    return {};
  }
}

/** Registers a download the user just started (title/channel/thumb). */
export function registerActiveDownload(info) {
  if (!info?.id) return;
  const prev = active.get(info.id);
  active.set(info.id, {
    id: info.id,
    title: info.title || prev?.title || "Downloading",
    channel: info.channel || prev?.channel || "",
    thumb: info.thumb || prev?.thumb || "",
    done: info.done ?? prev?.done ?? 0,
    total: info.total ?? prev?.total ?? 0,
    speedBps: 0,
    state: info.state || "queued",
    queuePos: info.queuePos || 0,
    quality: info.quality || prev?.quality || 0,
    audioOnly: !!info.audioOnly,
    audioItag: Number(info.audioItag) || prev?.audioItag || 0,
    audioBitrate: Number(info.audioBitrate) || prev?.audioBitrate || 0,
    audioMime: info.audioMime || prev?.audioMime || "",
    audioTrackId: info.audioTrackId || prev?.audioTrackId || "",
    subtitleLang: info.subtitleLang ?? prev?.subtitleLang ?? null,
    error: "",
    pct: prev?.pct || 0,
    lastAt: Date.now(),
    addedAt: prev?.addedAt || Date.now(),
  });
  notifyActive();
}

export function noteDownloadProgress(p) {
  if (!p?.videoId) return;
  const prev = active.get(p.videoId);
  const meta = prev?.title && prev.title !== "Downloading" ? {} : metaFor(p.videoId);
  const now = Date.now();
  const done = Number(p.done) || 0;
  const total = Number(p.total) || 0;
  const st = ["downloading", "queued", "paused"].includes(p.state) ? p.state : "downloading";
  // Speed: the backend's smoothed value when sent, else derived
  // from the byte delta; smoothed once more so it glides (AniFam).
  let speed = Number(p.speedBps) || 0;
  if (!speed && st === "downloading" && prev && done > prev.done && now > prev.lastAt) {
    speed = ((done - prev.done) / (now - prev.lastAt)) * 1000;
  }
  if (st === "downloading" && prev?.speedBps && speed) speed = prev.speedBps * 0.5 + speed * 0.5;
  active.set(p.videoId, {
    id: p.videoId,
    title: p.title || prev?.title || meta.title || "Downloading",
    channel: p.channel || prev?.channel || meta.channel || "",
    thumb: prev?.thumb || meta.thumb || "",
    done,
    total,
    speedBps: st === "downloading" ? speed : 0,
    state: st,
    queuePos: Number(p.queuePos) || 0,
    quality: Number(p.quality) || prev?.quality || 0,
    audioOnly: p.audioOnly ?? prev?.audioOnly ?? false,
    audioItag: Number(p.audioItag) || prev?.audioItag || 0,
    audioBitrate: Number(p.audioBitrate) || prev?.audioBitrate || 0,
    audioMime: p.audioMime || prev?.audioMime || "",
    audioTrackId: p.audioTrackId || prev?.audioTrackId || "",
    subtitleLang: prev?.subtitleLang ?? null,
    error: "",
    // The bar never runs backwards when the audio file's size
    // joins the total mid-download.
    pct: Math.max(prev?.pct || 0, progressPct({ done, total })),
    lastAt: now,
    addedAt: prev?.addedAt || now,
  });
  notifyActive();
}

export function noteDownloadDone(item) {
  if (item?.id) active.delete(item.id);
  notifyActive();
}

export function noteDownloadError(e) {
  if (!e?.videoId) {
    notifyActive();
    return;
  }
  if (e.cancelled || e.error === "cancelled") {
    active.delete(e.videoId);
    notifyActive();
    return;
  }
  // A failed download does not vanish (AniFam): it parks with its
  // saved bytes and a Resume/Retry button.
  const prev = active.get(e.videoId);
  const meta = prev ? {} : metaFor(e.videoId);
  active.set(e.videoId, {
    id: e.videoId,
    title: prev?.title || meta.title || "Download",
    channel: prev?.channel || meta.channel || "",
    thumb: prev?.thumb || meta.thumb || "",
    done: prev?.done || 0,
    total: prev?.total || 0,
    speedBps: 0,
    state: "error",
    queuePos: 0,
    quality: prev?.quality || 0,
    audioOnly: prev?.audioOnly || false,
    audioItag: prev?.audioItag || 0,
    audioBitrate: prev?.audioBitrate || 0,
    audioMime: prev?.audioMime || "",
    audioTrackId: prev?.audioTrackId || "",
    subtitleLang: prev?.subtitleLang ?? null,
    error: String(e.error || "Download failed"),
    pct: prev?.pct || 0,
    lastAt: Date.now(),
    addedAt: prev?.addedAt || Date.now(),
  });
  notifyActive();
}

/** Drops one registry entry (cancel/delete from the page). */
export function forgetActiveDownload(id) {
  if (active.delete(id)) notifyActive();
}

/** Test hook: clears the registry. */
export function clearActiveDownloads() {
  active.clear();
  notifyActive();
}

/* ------------------------------ pure bits --------------------------- */

export function progressPct(p) {
  const total = Number(p?.total) || 0;
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, ((Number(p.done) || 0) / total) * 100));
}

/** Live speed, AniFam style. */
export function formatSpeed(bps) {
  const n = Number(bps) || 0;
  if (n <= 0) return "0 KB/s";
  const kb = n / 1024;
  if (kb < 1024) return kb < 100 ? `${kb.toFixed(1)} KB/s` : `${Math.round(kb)} KB/s`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB/s`;
}

/** "52s left" / "3m 20s left" / "1h 5m left"; "" when unknown. */
export function formatEta(p) {
  const done = Number(p?.done) || 0;
  const total = Number(p?.total) || 0;
  const speed = Number(p?.speedBps) || 0;
  if (total <= done || speed <= 0) return "";
  const secs = Math.round((total - done) / speed);
  if (secs < 60) return `${secs}s left`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ${secs % 60}s left`;
  return `${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m left`;
}

function shortError(error) {
  const text = String(error || "network error")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^[a-z_]+:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 90 ? `${text.slice(0, 90)}…` : text;
}

/** One-line status under an active/parked card, per state. */
export function progressMeta(p, queuePos = 0) {
  const done = Number(p?.done) || 0;
  const total = Number(p?.total) || 0;
  const pct = Math.floor(p?.pct ?? progressPct(p));
  const sizeBit = total > 0 ? `${formatBytes(done)} of ${formatBytes(total)}` : formatBytes(done);
  switch (p?.state) {
    case "queued": {
      const pos = queuePos || p.queuePos || 0;
      return `Waiting${pos ? ` · #${pos} in line` : ""}${done ? ` · ${formatBytes(done)} saved` : ""}`;
    }
    case "paused":
      return `Paused · ${pct}% · ${sizeBit}${p.quality ? ` · ${p.quality}p` : ""}`;
    case "error":
      return `Failed — ${shortError(p.error)}${done ? ` · ${formatBytes(done)} saved, Resume continues from here` : " · Resume tries again"}`;
    case "interrupted":
      return `Interrupted · ${pct}% · ${sizeBit} saved`;
    default: {
      if (!total && !done) return `Starting · ${formatSpeed(p?.speedBps)}`;
      const eta = formatEta(p);
      return `${pct}% · ${sizeBit} · ${formatSpeed(p?.speedBps)}${eta ? ` · ${eta}` : ""}`;
    }
  }
}

/** A persisted incomplete entry as a progress-card model. */
export function entryToProgress(item) {
  const e = item || {};
  return {
    id: e.id,
    title: e.title || e.id || "Download",
    channel: e.channel || "",
    thumb: e.thumbnailPath ? fileUrl(e.thumbnailPath) : e.thumb || "",
    done: Number(e.bytes) || 0,
    total: Number(e.totalBytes) || 0,
    speedBps: 0,
    state: ["paused", "error", "interrupted", "queued", "downloading"].includes(e.state)
      ? e.state
      : "interrupted",
    queuePos: 0,
    quality: Number(e.quality) || 0,
    audioOnly: !!e.audioOnly,
    audioItag: Number(e.audioItag) || 0,
    audioBitrate: Number(e.audioBitrate) || 0,
    audioMime: e.audioMime || "",
    audioTrackId: e.audioTrackId || "",
    subtitleLang: e.subtitleLang || null,
    error: e.error || "",
    pct: progressPct({ done: e.bytes, total: e.totalBytes }),
    addedAt: 0,
  };
}

/** Completed downloads grouped by channel, channels in first-seen order. */
export function groupCompleted(items) {
  const groups = new Map();
  for (const item of items || []) {
    if (!item?.id || item.complete === false) continue;
    const key = item.channel || "Downloaded videos";
    if (!groups.has(key)) groups.set(key, { channel: key, items: [], bytes: 0 });
    const g = groups.get(key);
    g.items.push(item);
    g.bytes += Number(item.bytes) || 0;
  }
  return [...groups.values()];
}

/** Downloadable quality heights from the watch streams, best first.
 *  One entry per height (the ladder's first encode at that height:
 *  VP9 SDR before H.264/AV1/HDR), carrying resolution, bitrates and
 *  the stream itself so the modal can show size per quality. */
export function downloadQualityChoices(streams) {
  const seen = new Set();
  const out = [];
  for (const s of streams || []) {
    if ((s.kind === "dash_pair" || s.kind === "progressive") && s.height && !seen.has(s.height)) {
      seen.add(s.height);
      const base = s.label || `${s.height}p`;
      out.push({
        height: s.height,
        label: /^(2160p|1440p|1080p)$/.test(base)
          ? base + (s.height >= 2160 ? " 4K" : " HD") : base,
        width: Number(s.width) || 0,
        bitrate: Number(s.bitrate) || 0,
        audioBitrate: Number(s.audioBitrate) || 0,
        stream: s,
      });
    }
  }
  return out.sort((a, b) => b.height - a.height);
}

/**
 * Audio renditions for the modal's Audio box: every bitrate/codec
 * YouTube offers for the selected track, best first. The backend
 * lists them on each dash_pair stream (`audioOptions`, metadata
 * only); the stream's own `audioItag` is the playback default and
 * stays preselected. Older payloads without options synthesize
 * the one rendition they carry.
 */
export function downloadAudioChoices(streams) {
  const pairs = (streams || []).filter((st) => st.kind === "dash_pair" && st.audioUrl);
  const source = pairs.reduce(
    (best, st) => ((st.audioOptions?.length || 0) > (best?.audioOptions?.length || 0) ? st : best),
    pairs[0]
  );
  if (!source) return [];
  const raw = source.audioOptions?.length
    ? source.audioOptions
    : [{
        itag: source.audioItag || 0,
        bitrate: source.audioBitrate || 0,
        mime: source.audioMime || "",
        codec: "",
        contentLength: null,
        approxDurationMs: source.approxDurationMs || null,
      }];
  const seen = new Set();
  const out = [];
  for (const o of raw) {
    const itag = Number(o.itag) || 0;
    if (seen.has(itag)) continue;
    seen.add(itag);
    const mime = String(o.mime || "");
    const codec = o.codec || (mime.includes("opus") ? "Opus" : mime.includes("mp4a") ? "AAC" : "");
    out.push({
      itag,
      bitrate: Number(o.bitrate) || 0,
      mime,
      codec,
      contentLength: Number(o.contentLength) || 0,
      approxDurationMs: Number(o.approxDurationMs) || 0,
      trackId: source.audioTrackId || "",
      isDefault: !!source.audioItag && itag === Number(source.audioItag),
      label: [formatBitrate(o.bitrate), codec].filter(Boolean).join(" · ") || "Audio",
    });
  }
  return out.sort((a, b) => b.bitrate - a.bitrate || b.itag - a.itag);
}

/** Estimated bytes for one audio rendition, 0 unknown. */
export function downloadAudioChoiceBytes(choice, durationSecs = 0) {
  if (!choice) return 0;
  if (choice.contentLength > 0) return choice.contentLength;
  const secs = Number(durationSecs) || (Number(choice.approxDurationMs) || 0) / 1000;
  return choice.bitrate && secs > 0 ? Math.round((choice.bitrate / 8) * secs) : 0;
}

/** "137 kbps Opus" badge for cards, "" when unknown. */
export function audioBadge(item) {
  const bitrate = Number(item?.audioBitrate) || 0;
  if (!bitrate) return "";
  const mime = String(item?.audioMime || "");
  const codec = mime.includes("opus") ? "Opus" : mime.includes("mp4a") ? "AAC" : "";
  return [formatBitrate(bitrate), codec].filter(Boolean).join(" ");
}

/** "16.6 Mbps" / "128 kbps" for the modal rows. */
export function formatBitrate(bps) {
  const b = Number(bps) || 0;
  if (!b) return "";
  return b >= 1000000 ? `${(b / 1000000).toFixed(1)} Mbps` : `${Math.round(b / 1000)} kbps`;
}

/** Estimated total bytes for a choice (video + chosen audio). */
export function downloadChoiceBytes(choice, durationSecs = 0, audioChoice = null) {
  if (!choice) return 0;
  const video = streamSizeEstimate(choice.stream, durationSecs);
  const secs = Number(durationSecs) ||
    (Number(choice.stream?.approxDurationMs) || 0) / 1000;
  const audio = audioChoice
    ? downloadAudioChoiceBytes(audioChoice, secs)
    : choice.audioBitrate && secs > 0
      ? Math.round((choice.audioBitrate / 8) * secs) : 0;
  return video ? video + audio : 0;
}

/** Default modal quality: highest choice at or under the cap. */
export function defaultDownloadHeight(choices, cap) {
  const list = choices || [];
  if (!list.length) return cap || 1080;
  const under = list.filter((c) => c.height <= (cap || 1080));
  return (under[0] || list[list.length - 1]).height;
}

/**
 * Estimated bytes for one stream choice: the declared
 * contentLength, else bitrate × duration. 0 when neither is known.
 */
export function streamSizeEstimate(stream, durationSecs = 0) {
  const st = stream || {};
  const declared = Number(st.contentLength || st.bytes || st.sizeBytes || 0);
  if (declared > 0) return declared;
  const bitrate = Number(st.bitrate) || 0;
  const secs = Number(durationSecs) || (Number(st.approxDurationMs) || 0) / 1000;
  if (bitrate > 0 && secs > 0) return Math.round((bitrate / 8) * secs);
  return 0;
}

/**
 * The one size line for the modal. The video file's size is known
 * from the stream; the audio file's is not declared, so the line
 * says so instead of inventing a total.
 */
export function downloadSizeLine(streams, height, opts = {}) {
  const st = (streams || []).find(
    (x) => (x.kind === "dash_pair" || x.kind === "progressive") && x.height === height
  ) || (streams || []).find((x) => x.kind === "dash_pair" && x.audioUrl);
  const secs = Number(opts.durationSecs) ||
    (Number(st?.approxDurationMs) || 0) / 1000;
  const picked = opts.audioChoice || null;
  const audioBytes = picked
    ? downloadAudioChoiceBytes(picked, secs)
    : st?.audioBitrate && secs > 0
      ? Math.round((st.audioBitrate / 8) * secs) : 0;
  if (opts.audioOnly) {
    const rate = picked
      ? ` · ${picked.label}`
      : st?.audioBitrate ? ` · ${formatBitrate(st.audioBitrate)}` : "";
    return audioBytes > 0
      ? `Audio only${rate} · about ${formatBytes(audioBytes)}.`
      : `Audio only${rate} · size is not known until the download starts.`;
  }
  const bytes = streamSizeEstimate(st, opts.durationSecs);
  if (bytes > 0) {
    if (st.kind === "dash_pair" && audioBytes > 0) {
      return `About ${formatBytes(bytes + audioBytes)} total · video ${formatBytes(bytes)} + audio ${formatBytes(audioBytes)}.`;
    }
    return st.kind === "dash_pair"
      ? `About ${formatBytes(bytes)} for the video, plus the audio file.`
      : `About ${formatBytes(bytes)} · audio included with the video.`;
  }
  return "Size is not known until the download starts · audio is included with the video.";
}

/**
 * Download modal size from the player it was opened over.
 * AniFam's download dialog is the reference: take the room the
 * fields need instead of squeezing them into a compact card.
 * Width follows the player at 52%, clamped 400-500px and to the
 * viewport; height takes what the fields need, capped by the
 * viewport (a windowed player is shorter than the open list).
 * No player (opened elsewhere): AniFam's roomy 460px.
 */
export function downloadModalSize(playerRect, viewport = {}) {
  const vw = Number(viewport.width) || 0;
  const vh = Number(viewport.height) || 0;
  const pw = Number(playerRect?.width) || 0;
  const ph = Number(playerRect?.height) || 0;
  let width = pw > 0 ? Math.round(pw * 0.52) : 460;
  width = Math.max(400, Math.min(500, width));
  if (vw > 0) width = Math.min(width, Math.round(vw * 0.92));
  let maxHeight = vh > 0 ? 680 : ph > 0 ? Math.round(ph * 0.96) : 680;
  maxHeight = Math.max(420, Math.min(680, maxHeight));
  if (vh > 0) maxHeight = Math.min(maxHeight, Math.round(vh * 0.92));
  return { width, maxHeight };
}

/**
 * AniFam download confirmation, copied from AniFam
 * downloads.js flashStarted + styles-auth.css .dl-flash/.df-disc:
 * 74px disc, ring and tick draw themselves, no fill, no glow,
 * no accent colour. Shihab: no visible text, so AniFam's
 * .df-text line is dropped; the words live in aria-label only.
 */
export function downloadConfirmationHtml(kind = "started", label = "Download started") {
  return (
    `<div class="df-disc" role="img" aria-label="${escapeHtml(label)}">` +
    '<svg viewBox="0 0 52 52" aria-hidden="true"><circle class="df-ring" cx="26" cy="26" r="23"/><path class="df-tick" d="M15 27.5 22.5 35 37 19.5"/></svg>' +
    `</div>`
  );
}

/**
 * AniFam timing exactly: fade in, hold 1500ms, fade out, remove
 * after 240ms. Hosted in the fullscreen element when there is
 * one so it shows over fullscreen video too. Pointer-events
 * none (AniFam), so it never blocks the player.
 */
export function downloadConfirmation({ title = "Download started", kind = "" } = {}) {
  const node = document.createElement("div");
  node.className = "dl-flash";
  node.setAttribute("role", "status");
  node.innerHTML = downloadConfirmationHtml(kind, title);
  (document.fullscreenElement || document.body).append(node);
  requestAnimationFrame(() => node.classList.add("in"));
  let gone = false;
  const close = () => {
    if (gone) return;
    gone = true;
    node.classList.remove("in");
    setTimeout(() => node.remove(), 240);
  };
  setTimeout(close, 1500);
  return close;
}

/** Local file path -> playable URL (Tauri asset protocol when present). */
export function fileUrl(path) {
  const p = String(path || "");
  if (!p) return "";
  if (/^(https?:|blob:|data:|asset:)/.test(p)) return p;
  const convert = window.__TAURI__?.core?.convertFileSrc;
  if (typeof convert === "function") {
    try { return convert(p); } catch { /* fall through */ }
  }
  return p;
}

/* ------------------------------ rendering --------------------------- */

function thumbHtml(src, iconName = "download") {
  return src
    ? `<img class="dl-thumb yt-dl-thumb" src="${escapeHtml(src)}" alt="" loading="lazy" data-thumb-fallback="1" />`
    : `<div class="dl-thumb yt-dl-thumb placeholder">${icon(iconName, 20)}</div>`;
}

/** Inline handlers are CSP-blocked; wire thumb fallbacks after paint. */
export function wireThumbFallbacks(root) {
  root?.querySelectorAll?.("img[data-thumb-fallback]").forEach((img) => {
    if (img.dataset.wired) return;
    img.dataset.wired = "1";
    img.addEventListener("error", () => {
      const div = document.createElement("div");
      div.className = "dl-thumb yt-dl-thumb placeholder";
      div.innerHTML = icon("download", 20);
      img.replaceWith(div);
    });
  });
}

const ACTIVE_ORDER = { downloading: 0, queued: 1, paused: 2, interrupted: 3, error: 4 };

/** One active/parked download card with AniFam state buttons. */
export function renderActiveCard(p, queuePos = 0) {
  const pct = Math.max(0, Math.min(100, p.pct ?? progressPct(p)));
  const st = p.state || "downloading";
  const id = escapeHtml(p.id);
  const buttons = [];
  if (st === "downloading" || st === "queued") {
    buttons.push(`<button type="button" class="btn small yt-download-pause" data-download-id="${id}">${icon("pause", 12)} Pause</button>`);
  }
  if (st === "paused") {
    buttons.push(`<button type="button" class="btn small yt-download-resume" data-download-id="${id}">${icon("play", 12)} Resume</button>`);
  }
  if (st === "error" || st === "interrupted") {
    buttons.push(`<button type="button" class="btn small yt-download-resume" data-download-id="${id}">${icon("refresh", 12)} Retry</button>`);
  }
  buttons.push(`<button type="button" class="btn small danger yt-download-cancel" data-download-id="${id}">Cancel</button>`);
  const badges = [
    p.audioOnly ? "Audio only" : p.quality ? `${p.quality}p` : "",
    audioBadge(p),
    p.subtitleLang ? `Subtitles ${p.subtitleLang}` : "",
  ].filter(Boolean).join(" · ");
  return (
    `<div class="dl-card busy ${escapeHtml(st)} yt-download-active" data-download-id="${id}">` +
    thumbHtml(p.thumb) +
    `<div class="dl-body"><div class="dl-title">${escapeHtml(p.title || "Downloading")}</div>` +
    (p.channel || badges ? `<div class="dl-sub">${escapeHtml([p.channel, badges].filter(Boolean).join(" · "))}</div>` : "") +
    `<div class="bar" role="progressbar" aria-valuenow="${Math.floor(pct)}" aria-valuemin="0" aria-valuemax="100" aria-label="Download progress"><i class="dl-fill" style="width:${pct.toFixed(1)}%"></i></div>` +
    `<div class="dl-meta dl-progress-meta">${escapeHtml(progressMeta(p, queuePos))}</div></div>` +
    `<div class="dl-actions">${buttons.join("")}</div>` +
    `</div>`
  );
}

/** One completed download row (AniFam dl-ep). */
export function renderDownloadItem(item, opts = {}) {
  const d = item || {};
  const meta = [
    d.channel || "",
    d.durationSecs ? formatDuration(d.durationSecs) : "",
    d.bytes ? formatBytes(d.bytes) : "",
    d.audioOnly ? "Audio only" : d.quality ? `${d.quality}p` : d.audioPath ? "Video + audio" : "",
    audioBadge(d),
    d.subtitlePath ? `Subtitles${d.subtitleLang ? ` ${d.subtitleLang}` : ""}` : "",
    d.complete === false ? "Incomplete" : "",
  ].filter(Boolean).join(" · ");
  const thumb = d.thumbnailPath ? fileUrl(d.thumbnailPath) : d.thumb || "";
  return (
    `<div class="dl-ep yt-download-item" data-download-id="${escapeHtml(d.id)}">` +
    thumbHtml(thumb, "play") +
    `<div class="dl-body"><div class="dl-ep-title">${escapeHtml(d.title || d.id || "")}</div>` +
    (meta ? `<div class="dl-meta">${escapeHtml(meta)}</div>` : "") +
    `</div>` +
    `<div class="dl-actions">` +
    `<a class="btn small yt-download-play" href="#/downloads/play/${escapeHtml(d.id)}">${icon("play", 12)} Play</a>` +
    `<button type="button" class="btn small danger yt-download-remove" data-download-id="${escapeHtml(d.id)}"${opts.busy ? ' disabled title="Cancel the download first"' : ""}>Delete</button>` +
    `</div></div>`
  );
}

/**
 * The downloads page: active + parked cards first (AniFam order),
 * completed grouped by channel. `activeList` defaults to the live
 * registry; parked entries come from the persisted list.
 */
export function renderDownloadsPage(items, activeList = listActiveDownloads()) {
  const list = Array.isArray(items) ? items : [];
  const act = [...(Array.isArray(activeList) ? activeList : [])].sort(
    (a, b) => (ACTIVE_ORDER[a.state] ?? 9) - (ACTIVE_ORDER[b.state] ?? 9) || (a.addedAt || 0) - (b.addedAt || 0)
  );
  const activeIds = new Set(act.map((a) => a.id));
  const parked = list
    .filter((i) => i.complete === false && !activeIds.has(i.id))
    .map(entryToProgress)
    .sort((a, b) => (ACTIVE_ORDER[a.state] ?? 9) - (ACTIVE_ORDER[b.state] ?? 9));
  const complete = list.filter((i) => i.complete !== false);
  const groups = groupCompleted(complete);
  const totalBytes = complete.reduce((n, d) => n + (Number(d.bytes) || 0), 0);
  const queuePositions = new Map();
  act.filter((a) => a.state === "queued").forEach((a, i) => queuePositions.set(a.id, a.queuePos || i + 1));
  const live = act.filter((a) => a.state === "downloading" || a.state === "queued");
  const resumable = [...act, ...parked].filter((a) => ["paused", "error", "interrupted"].includes(a.state));
  const cancellable = [...act, ...parked];
  let body = "";
  if (act.length || parked.length) {
    body += `<div class="yt-dl-group-head">Downloading</div>` +
      act.map((p) => renderActiveCard(p, queuePositions.get(p.id) || 0)).join("") +
      parked.map((p) => renderActiveCard(p)).join("");
  }
  for (const g of groups) {
    body +=
      `<div class="yt-dl-group-head">${escapeHtml(g.channel)}` +
      `<span>${g.items.length} video${g.items.length === 1 ? "" : "s"}${g.bytes ? ` · ${formatBytes(g.bytes)}` : ""}</span></div>` +
      g.items.map((item) => renderDownloadItem(item, { busy: activeIds.has(item.id) })).join("");
  }
  if (!act.length && !parked.length && !complete.length) {
    body = emptyState({
      iconName: "download",
      title: "No downloads yet",
      sub: "Use the Download button on a video and it will show up here.",
    });
  }
  const bulk = [
    live.length ? `<button type="button" class="btn small" id="yt-dl-pause-all">Pause all</button>` : "",
    resumable.length ? `<button type="button" class="btn small" id="yt-dl-resume-all">Resume all</button>` : "",
    cancellable.length > 1 ? `<button type="button" class="btn small" id="yt-dl-cancel-all">Cancel all</button>` : "",
  ].join("");
  return (
    `<div class="yt-page yt-downloads">` +
    `<div class="yt-dl-head"><h1 class="yt-page-title">Downloads</h1>` +
    (complete.length ? `<span class="yt-dl-total">${complete.length} saved · ${formatBytes(totalBytes)}</span>` : "") +
    `<span class="grow"></span>` + bulk +
    `<button type="button" class="btn small" id="yt-dl-open-folder">${icon("download", 14)} Open folder</button></div>` +
    `<div class="dl-list yt-dl-list">${body}</div>` +
    `</div>`
  );
}

/* ------------------------------- modal ------------------------------ */

/**
 * AniFam download-options modal: format on top, quality and
 * subtitle boxes in the player-settings popup style, format
 * (video+audio / audio-only), subtitle track, one size line,
 * Download/Cancel. `subtitles` (watch tracks) is optional; without
 * it the choice is default-track-or-none and the backend picks.
 * Returns the close function.
 */
/**
 * Subtitle choices for the modal: auto-translated variants out,
 * one entry per language (a manual track beats the ASR one, since
 * the backend saves by language and picks manual first anyway).
 */
export function downloadSubtitleTracks(subtitles) {
  const byLang = new Map();
  for (const t of subtitles || []) {
    if (!t?.languageCode || t.kind === "asr-translated") continue;
    const prev = byLang.get(t.languageCode);
    if (!prev || (prev.isAutoGenerated && !t.isAutoGenerated)) {
      byLang.set(t.languageCode, t);
    }
  }
  return [...byLang.values()];
}

/**
 * The preselected track, mirroring the backend's default pick
 * (yt_commands pick_subtitle): English manual, else the default
 * track, else manual, else the first. "" when there are none.
 */
export function defaultSubtitleLang(tracks) {
  const list = tracks || [];
  const pick =
    list.find((t) => t.languageCode.startsWith("en") && !t.isAutoGenerated) ||
    list.find((t) => t.isDefault) ||
    list.find((t) => !t.isAutoGenerated) ||
    list[0];
  return pick?.languageCode || "";
}

export function openDownloadModal({ api, videoId, details = {}, streams = [], subtitles, onStarted } = {}) {
  const choices = downloadQualityChoices(streams);
  const hasPair = (streams || []).some((st) => st.kind === "dash_pair" && st.audioUrl);
  let height = defaultDownloadHeight(choices, state.maxHeight);
  let audioOnly = false;
  const allTracks = downloadSubtitleTracks(subtitles);
  let subtitleLang = subtitles ? defaultSubtitleLang(allTracks) : null; // null = backend default
  // AniFam subtitle switch: on shows the language box, off means
  // no subtitles at all (""). The last language is remembered so
  // turning it back on restores the pick instead of resetting it.
  let subsOn = subtitleLang !== "";
  let lastSubtitleLang = subtitleLang;
  // Preselected track first so it sits in the box's first rows.
  const tracks = [
    ...allTracks.filter((t) => t.languageCode === subtitleLang),
    ...allTracks.filter((t) => t.languageCode !== subtitleLang),
  ];
  const durationSecs = details.durationSecs || 0;
  // Audio renditions (Shihab: one bitrate only was wrong — YouTube
  // offers several). The box morphs Quality <-> Audio with the
  // format; the pick applies to audio-only and to the pair alike.
  const audioChoices = downloadAudioChoices(streams);
  let audioItag = (audioChoices.find((a) => a.isDefault) || audioChoices[0])?.itag || 0;
  const pickedAudio = () => audioChoices.find((a) => a.itag === audioItag) || audioChoices[0] || null;
  // Quality dropdown rows: label + resolution, bitrate + size,
  // with the picked audio rendition in the total.
  const choiceMeta = (c) => [
    c.width ? `${c.width}×${c.height}` : "",
    formatBitrate(c.bitrate + (pickedAudio()?.bitrate || c.audioBitrate || 0)),
    downloadChoiceBytes(c, durationSecs, pickedAudio())
      ? `~${formatBytes(downloadChoiceBytes(c, durationSecs, pickedAudio()))}` : "",
  ].filter(Boolean).join(" · ");
  const audioRowMeta = (a) => {
    const bytes = downloadAudioChoiceBytes(a, durationSecs);
    return bytes ? `~${formatBytes(bytes)}` : "";
  };
  // Quality + Subtitles are player-settings boxes (Shihab): label
  // left, pm-lang-btn box right, the list expands in flow under the
  // box showing 3 rows with the rest scrolling — the exact
  // pm-field/pm-select/pm-row structure yt-chrome.js selectField
  // builds, so the two popups read as one system.
  const qualityRows = choices.length
    ? choices.map((c) =>
        `<button type="button" class="pm-row${c.height === height ? " on" : ""}" data-dl-height="${c.height}" role="option" aria-selected="${c.height === height}">` +
        `<span class="pm-row-name">${escapeHtml(c.label)}</span>` +
        `<span class="dl-row-meta" data-dl-meta="${c.height}">${escapeHtml(choiceMeta(c))}</span>` +
        `<span class="pm-row-check">${icon("check", 14)}</span></button>`
      ).join("")
    : `<div class="pm-row"><span class="pm-row-name">Best available quality</span></div>`;
  const audioRows = audioChoices.length
    ? audioChoices.map((a) =>
        `<button type="button" class="pm-row${a.itag === audioItag ? " on" : ""}" data-dl-audio="${a.itag}" role="option" aria-selected="${a.itag === audioItag}">` +
        `<span class="pm-row-name">${escapeHtml(a.label)}</span>` +
        `<span class="dl-row-meta">${escapeHtml(audioRowMeta(a))}</span>` +
        `<span class="pm-row-check">${icon("check", 14)}</span></button>`
      ).join("")
    : `<div class="pm-row"><span class="pm-row-name">Best available audio</span></div>`;
  const qualityBoxRows =
    `<div id="yt-dl-quality-rows">${qualityRows}</div>` +
    `<div id="yt-dl-audio-rows" hidden>${audioRows}</div>`;
  // No "None" row: the AniFam on/off switch above the box owns
  // that choice, the box only picks the language.
  const subtitleOptions = subtitles
    ? tracks.map((t) => ({ value: t.languageCode, label: t.name || t.languageCode }))
    : [{ value: "__default", label: "English / default if available" }];
  const subtitleRows = subtitleOptions.map((o) => {
    const on = o.value === "__default" ? subtitleLang === null : o.value === subtitleLang;
    return `<button type="button" class="pm-row${on ? " on" : ""}" data-dl-subtitle="${escapeHtml(o.value)}" role="option" aria-selected="${on}">` +
      `<span class="pm-row-name">${escapeHtml(o.label)}</span>` +
      `<span class="pm-row-check">${icon("check", 14)}</span></button>`;
  }).join("");
  const selectBox = (label, id, rows, labelId = "") =>
    `<div class="pm-field pm-select-field">` +
    `<span class="pm-field-label"${labelId ? ` id="${labelId}"` : ""}>${label}</span>` +
    `<div class="pm-select">` +
    `<button type="button" class="pm-lang-btn" id="${id}-btn" aria-haspopup="listbox" aria-expanded="false" title="${label}">` +
    `<span class="pm-lang-name" id="${id}-name"></span>` +
    `<span class="pm-lang-chev">${icon("chevronDown", 14)}</span></button>` +
    `<div class="pm-list pm-lang-menu pm-select-menu" id="${id}-list" role="listbox" hidden>${rows}</div>` +
    `</div></div>`;
  // AniFam's subtitle row: label + switch on one line, the
  // language box below it only while the switch is on.
  const subtitleField =
    `<div class="pm-field dl-subs-field">` +
    `<div class="dl-subs-head">` +
    `<span class="pm-field-label">Subtitles <span class="dl-subs-with">with this video</span></span>` +
    `<button type="button" class="opt-switch" id="yt-dl-subs-switch" role="switch" ` +
    `aria-checked="${subsOn}" aria-label="Download subtitles"${subtitleOptions.length ? "" : " disabled"}><i></i></button>` +
    `</div>` +
    `<div class="pm-select" id="yt-dl-subtitles-box"${subsOn ? "" : " hidden"}>` +
    `<button type="button" class="pm-lang-btn" id="yt-dl-subtitles-btn" aria-haspopup="listbox" aria-expanded="false" title="Subtitles">` +
    `<span class="pm-lang-name" id="yt-dl-subtitles-name"></span>` +
    `<span class="pm-lang-chev">${icon("chevronDown", 14)}</span></button>` +
    `<div class="pm-list pm-lang-menu pm-select-menu" id="yt-dl-subtitles-list" role="listbox" hidden>${subtitleRows}</div>` +
    `</div></div>`;
  const refreshSize = () => {
    const size = document.getElementById("yt-dl-size");
    if (size) size.textContent = downloadSizeLine(streams, height, { audioOnly, durationSecs, audioChoice: pickedAudio() });
  };
  // AniFam-sized popup, scaled to the player it was opened over
  // (fullscreen player = the screen; windowed = the watch slot).
  const playerEl = document.getElementById("player-root");
  const playerRect = playerEl && !playerEl.hidden ? playerEl.getBoundingClientRect() : null;
  const modalSize = downloadModalSize(playerRect, {
    width: typeof window !== "undefined" ? window.innerWidth : 0,
    height: typeof window !== "undefined" ? window.innerHeight : 0,
  });
  const close = openModal({
    title: "Download video",
    className: "dl-modal",
    width: modalSize.width,
    maxHeight: modalSize.maxHeight,
    bodyHtml:
      `<p class="m-sub">${escapeHtml(details.title || "")}</p>` +
      `<div class="dl-pm">` +
      (hasPair
        ? `<div class="pm-field"><span class="pm-field-label">Format</span>` +
          `<div class="pm-chips" id="yt-dl-format">` +
          `<button type="button" class="pm-chip on" data-dl-format="video">Video + audio</button>` +
          `<button type="button" class="pm-chip" data-dl-format="audio">Audio only</button></div></div>`
        : "") +
      selectBox("Quality", "yt-dl-quality", qualityBoxRows, "yt-dl-quality-label") +
      subtitleField +
      `</div>` +
      `<div class="dl-size-line" id="yt-dl-size">${escapeHtml(downloadSizeLine(streams, height, { durationSecs, audioChoice: pickedAudio() }))}</div>` +
      `<p class="opt-hint">Plays offline from Downloads. At most two download at once; the rest wait in line.</p>`,
    actions: [
      { label: "Cancel" },
      {
        label: "Download",
        primary: true,
        onClick: () => {
          (async () => {
            // Already here? Resume a parked copy, never duplicate.
            try {
              const items = typeof api.downloadList === "function" ? await api.downloadList() : [];
              const existing = (items || []).find((i) => i.id === videoId);
              const picked = pickedAudio();
              const samePick = !!existing &&
                (existing.quality || height) === height &&
                !!existing.audioOnly === audioOnly &&
                (!existing.audioItag || !picked?.itag || existing.audioItag === picked.itag) &&
                (existing.audioTrackId || "") === (picked?.trackId || "");
              if (existing && existing.complete !== false && samePick) {
                downloadConfirmation({ title: "Already downloaded" });
                return;
              }
              if (existing && existing.complete === false && samePick && (await downloadResume(api, videoId))) {
                registerActiveDownload({
                  id: videoId,
                  title: details.title || existing.title || "Downloading",
                  channel: details.channelName || existing.channel || "",
                  thumb: bestThumbnail(details.thumbnails, 360),
                  done: existing.bytes || 0,
                  total: existing.totalBytes || 0,
                  state: "queued",
                  quality: existing.quality || height,
                  audioOnly: !!existing.audioOnly,
                  audioItag: existing.audioItag || picked?.itag || 0,
                  audioBitrate: existing.audioBitrate || picked?.bitrate || 0,
                  audioMime: existing.audioMime || picked?.mime || "",
                  audioTrackId: existing.audioTrackId || picked?.trackId || "",
                });
                downloadConfirmation({ title: "Resuming download" });
                onStarted?.(height);
                return;
              }
            } catch { /* list unavailable: start and let the backend guard */ }
            if (active.has(videoId) && ["downloading", "queued"].includes(active.get(videoId).state)) {
              downloadConfirmation({ title: "Already downloading" });
              return;
            }
            registerActiveDownload({
              id: videoId,
              title: details.title || "Downloading",
              channel: details.channelName || "",
              thumb: bestThumbnail(details.thumbnails, 360),
              state: "queued",
              quality: height,
              audioOnly,
              audioItag: pickedAudio()?.itag || 0,
              audioBitrate: pickedAudio()?.bitrate || 0,
              audioMime: pickedAudio()?.mime || "",
              audioTrackId: pickedAudio()?.trackId || "",
              subtitleLang,
            });
            try {
              await downloadStartEx(api, videoId, height, {
                audioOnly,
                subtitleLang,
                audioItag: pickedAudio()?.itag || null,
                audioTrackId: pickedAudio()?.trackId || null,
              });
              downloadConfirmation({ title: "Download started" });
              onStarted?.(height);
            } catch (e) {
              forgetActiveDownload(videoId);
              toast("Download failed: " + (e?.message || e));
            }
          })();
        },
      },
    ],
  });
  const qBtn = document.getElementById("yt-dl-quality-btn");
  const qList = document.getElementById("yt-dl-quality-list");
  const sBtn = document.getElementById("yt-dl-subtitles-btn");
  const sList = document.getElementById("yt-dl-subtitles-list");
  // One box open at a time, like the player sheet's openSelect.
  const setBoxOpen = (btn, list, open) => {
    if (!btn || !list) return;
    list.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
    btn.classList.toggle("on", open);
    if (open) {
      const active = list.querySelector(".pm-row.on");
      if (active && active.offsetTop + active.offsetHeight > list.clientHeight) {
        list.scrollTop = active.offsetTop - 4;
      }
    }
  };
  const paintQualityBox = () => {
    const name = document.getElementById("yt-dl-quality-name");
    const label = document.getElementById("yt-dl-quality-label");
    if (label) label.textContent = audioOnly ? "Audio" : "Quality";
    const qRows = document.getElementById("yt-dl-quality-rows");
    const aRows = document.getElementById("yt-dl-audio-rows");
    if (qRows) qRows.hidden = audioOnly;
    if (aRows) aRows.hidden = !audioOnly;
    if (audioOnly) {
      const a = pickedAudio();
      if (name) name.textContent = a
        ? [a.label, audioRowMeta(a)].filter(Boolean).join(" · ")
        : "Best available audio";
    } else {
      const c = choices.find((x) => x.height === height) || choices[0];
      if (name) name.textContent = c ? [c.label, choiceMeta(c)].filter(Boolean).join(" · ") : "Best available quality";
    }
    if (qBtn) qBtn.disabled = audioOnly ? audioChoices.length <= 1 : !choices.length;
    document.querySelectorAll("#yt-dl-quality-list [data-dl-height]").forEach((b) => {
      const on = Number(b.dataset.dlHeight) === height;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
    });
    document.querySelectorAll("#yt-dl-quality-list [data-dl-audio]").forEach((b) => {
      const on = Number(b.dataset.dlAudio) === audioItag;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
    });
    // Video row totals follow the picked audio rendition.
    document.querySelectorAll("#yt-dl-quality-list [data-dl-meta]").forEach((el) => {
      const c = choices.find((x) => x.height === Number(el.dataset.dlMeta));
      if (c) el.textContent = choiceMeta(c);
    });
  };
  const paintSubtitleBox = () => {
    const sw = document.getElementById("yt-dl-subs-switch");
    if (sw) sw.setAttribute("aria-checked", String(subsOn));
    const box = document.getElementById("yt-dl-subtitles-box");
    if (box) box.hidden = !subsOn;
    if (!subsOn) setBoxOpen(sBtn, sList, false);
    const name = document.getElementById("yt-dl-subtitles-name");
    const current = subtitleOptions.find((o) =>
      o.value === "__default" ? subtitleLang === null : o.value === subtitleLang);
    if (name) name.textContent = current?.label || "None";
    document.querySelectorAll("#yt-dl-subtitles-list [data-dl-subtitle]").forEach((b) => {
      const on = b.dataset.dlSubtitle === "__default"
        ? subtitleLang === null : b.dataset.dlSubtitle === subtitleLang;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
    });
  };
  qBtn?.addEventListener("click", () => {
    setBoxOpen(sBtn, sList, false);
    setBoxOpen(qBtn, qList, qList.hidden);
  });
  sBtn?.addEventListener("click", () => {
    setBoxOpen(qBtn, qList, false);
    setBoxOpen(sBtn, sList, sList.hidden);
  });
  document.querySelectorAll("#yt-dl-quality-list [data-dl-height]").forEach((btn) => {
    btn.addEventListener("click", () => {
      height = Number(btn.dataset.dlHeight) || height;
      setBoxOpen(qBtn, qList, false);
      paintQualityBox();
      refreshSize();
    });
  });
  document.querySelectorAll("#yt-dl-quality-list [data-dl-audio]").forEach((btn) => {
    btn.addEventListener("click", () => {
      audioItag = Number(btn.dataset.dlAudio) || audioItag;
      setBoxOpen(qBtn, qList, false);
      paintQualityBox();
      refreshSize();
    });
  });
  document.querySelectorAll("#yt-dl-format [data-dl-format]").forEach((btn) => {
    btn.addEventListener("click", () => {
      audioOnly = btn.dataset.dlFormat === "audio";
      document.querySelectorAll("#yt-dl-format .pm-chip").forEach((b) =>
        b.classList.toggle("on", b === btn)
      );
      setBoxOpen(qBtn, qList, false);
      paintQualityBox();
      refreshSize();
    });
  });
  document.querySelectorAll("#yt-dl-subtitles-list [data-dl-subtitle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      subtitleLang = btn.dataset.dlSubtitle === "__default" ? null : btn.dataset.dlSubtitle;
      lastSubtitleLang = subtitleLang;
      setBoxOpen(sBtn, sList, false);
      paintSubtitleBox();
    });
  });
  document.getElementById("yt-dl-subs-switch")?.addEventListener("click", () => {
    subsOn = !subsOn;
    if (subsOn) {
      subtitleLang = lastSubtitleLang === "" ? (subtitles ? defaultSubtitleLang(allTracks) : null) : lastSubtitleLang;
      paintSubtitleBox();
      // Turning it on opens the language box straight away, like
      // AniFam revealing its language list.
      setBoxOpen(qBtn, qList, false);
      setBoxOpen(sBtn, sList, true);
    } else {
      lastSubtitleLang = subtitleLang;
      subtitleLang = ""; // off = no subtitles
      paintSubtitleBox();
    }
  });
  paintQualityBox();
  paintSubtitleBox();
  return close;
}

/* ------------------------------- mounts ----------------------------- */

function mountError(root, e, retry) {
  root.innerHTML = `<div class="yt-page">${errorState({ message: e?.message || "", offline: isOfflineError(e) })}</div>`;
  wireStateActions(root, { onRetry: retry });
}

/** Mounts the downloads page with live active cards. */
export async function mountDownloads(root, deps = {}) {
  const api = deps.youtube || window.youtube;
  root.innerHTML = skeletonRowsPage("Downloads");
  let items = [];
  try {
    items = await api.downloadList();
  } catch (e) {
    mountError(root, e, () => mountDownloads(root, deps));
    return;
  }
  let disposed = false;
  const paint = () => {
    if (disposed || !root.isConnected) return;
    root.innerHTML = renderDownloadsPage(items);
    paintPage(root);
    wireThumbFallbacks(root);
    wire();
  };
  const relist = async () => {
    try { items = await api.downloadList(); } catch { /* keep the last list */ }
    paint();
  };
  const resumeOne = async (id) => {
    const parked = items.find((i) => i.id === id);
    const entry = active.get(id);
    registerActiveDownload({
      id,
      title: parked?.title || entry?.title,
      channel: parked?.channel || entry?.channel,
      thumb: parked?.thumbnailPath ? fileUrl(parked.thumbnailPath) : entry?.thumb,
      done: parked?.bytes ?? entry?.done ?? 0,
      total: parked?.totalBytes ?? entry?.total ?? 0,
      state: "queued",
      quality: parked?.quality || entry?.quality || 0,
      audioOnly: parked?.audioOnly ?? entry?.audioOnly ?? false,
      audioItag: parked?.audioItag || entry?.audioItag || 0,
      audioBitrate: parked?.audioBitrate || entry?.audioBitrate || 0,
      audioMime: parked?.audioMime || entry?.audioMime || "",
      audioTrackId: parked?.audioTrackId || entry?.audioTrackId || "",
    });
    const resumed = await downloadResume(api, id).catch(() => false);
    if (!resumed) {
      await downloadStartEx(api, id, parked?.quality || entry?.quality || 0, {
        audioOnly: parked?.audioOnly ?? entry?.audioOnly ?? false,
        subtitleLang: parked?.subtitleLang || null,
        audioItag: parked?.audioItag || entry?.audioItag || null,
        audioTrackId: parked?.audioTrackId || entry?.audioTrackId || null,
      });
    }
  };
  const cancelOne = async (id) => {
    await downloadCancel(api, id);
    forgetActiveDownload(id);
  };
  const wire = () => {
    root.querySelector("#yt-dl-open-folder")?.addEventListener("click", async () => {
      try {
        if (typeof api.downloadReveal !== "function") throw new Error("unavailable");
        await api.downloadReveal();
      } catch {
        toast("Could not open the downloads folder");
      }
    });
    root.querySelectorAll(".yt-download-pause").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await downloadPause(api, btn.getAttribute("data-download-id"));
        } catch {
          btn.disabled = false;
          toast("Could not pause the download");
        }
      });
    });
    root.querySelectorAll(".yt-download-resume").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await resumeOne(btn.getAttribute("data-download-id"));
        } catch (e) {
          btn.disabled = false;
          toast("Could not resume: " + (e?.message || e));
          relist();
        }
      });
    });
    root.querySelectorAll(".yt-download-cancel").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-download-id");
        const title = active.get(id)?.title || items.find((i) => i.id === id)?.title || "this download";
        const ok = await confirmModal({
          title: "Cancel download?",
          body: `“${title}” and its downloaded part will be removed.`,
          confirmLabel: "Cancel download",
          danger: true,
        });
        if (!ok) return;
        btn.disabled = true;
        try {
          await cancelOne(id);
          await relist();
        } catch {
          btn.disabled = false;
          toast("Could not cancel the download");
        }
      });
    });
    root.querySelector("#yt-dl-pause-all")?.addEventListener("click", async () => {
      for (const p of listActiveDownloads().filter((a) => ["downloading", "queued"].includes(a.state))) {
        await downloadPause(api, p.id).catch(() => {});
      }
    });
    root.querySelector("#yt-dl-resume-all")?.addEventListener("click", async () => {
      const ids = new Set([
        ...listActiveDownloads().filter((a) => ["paused", "error"].includes(a.state)).map((a) => a.id),
        ...items.filter((i) => i.complete === false).map((i) => i.id),
      ]);
      for (const id of ids) await resumeOne(id).catch(() => {});
    });
    root.querySelector("#yt-dl-cancel-all")?.addEventListener("click", async () => {
      const ok = await confirmModal({
        title: "Cancel all downloads?",
        body: "Every active and paused download and its downloaded part will be removed. Completed downloads stay.",
        confirmLabel: "Cancel all",
        danger: true,
      });
      if (!ok) return;
      const ids = new Set([
        ...listActiveDownloads().map((a) => a.id),
        ...items.filter((i) => i.complete === false).map((i) => i.id),
      ]);
      for (const id of ids) await cancelOne(id).catch(() => {});
      await relist();
    });
    root.querySelectorAll(".yt-download-remove").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-download-id");
        const ok = await confirmModal({
          title: "Delete download?",
          body: "The downloaded files for this video will be deleted.",
          confirmLabel: "Delete",
          danger: true,
        });
        if (!ok) return;
        btn.disabled = true;
        try {
          if (currentVideoId() === id) closeSession();
          await api.downloadRemove(id);
          items = items.filter((d) => d.id !== id);
          toast("Download deleted");
          paint();
        } catch {
          btn.disabled = false;
          toast("Could not delete the download");
        }
      });
    });
  };
  paint();
  // Live progress: update the card in place; structural changes
  // (a download finishing) re-list from the backend.
  let lastSignature = listActiveDownloads().map((a) => `${a.id}:${a.state}:${a.queuePos}`).join("|");
  const off = onActiveDownloadsChange(async (act) => {
    if (disposed || !root.isConnected) return;
    const signature = act.map((a) => `${a.id}:${a.state}:${a.queuePos}`).join("|");
    if (signature === lastSignature && act.length) {
      for (const p of act) {
        const card = root.querySelector(`.yt-download-active[data-download-id="${CSS.escape(p.id)}"]`);
        if (!card) continue;
        const pct = Math.max(0, Math.min(100, p.pct ?? progressPct(p)));
        const fill = card.querySelector(".dl-fill");
        if (fill) fill.style.width = `${pct.toFixed(1)}%`;
        card.querySelector(".bar")?.setAttribute("aria-valuenow", String(Math.floor(pct)));
        const meta = card.querySelector(".dl-progress-meta");
        if (meta) meta.textContent = progressMeta(p, p.queuePos);
      }
      return;
    }
    lastSignature = signature;
    await relist();
  });
  // Speed decays when progress stalls instead of freezing on the
  // last burst (AniFam).
  const decayTimer = setInterval(() => {
    if (disposed || !root.isConnected) return;
    const now = Date.now();
    for (const p of listActiveDownloads()) {
      if (p.state !== "downloading" || !p.speedBps || now - p.lastAt < 1500) continue;
      p.speedBps = Math.round(p.speedBps * 0.6);
      const meta = root.querySelector(
        `.yt-download-active[data-download-id="${CSS.escape(p.id)}"] .dl-progress-meta`
      );
      if (meta) meta.textContent = progressMeta(p, p.queuePos);
    }
  }, 1000);
  return () => {
    disposed = true;
    clearInterval(decayTimer);
    off();
  };
}

/**
 * Offline watch page: the downloaded pair in the AniFam player
 * chrome, queue = every completed download (next/previous and
 * auto-next walk it). Returns { stop({mini}) } like mountWatch.
 */
export async function mountOfflineWatch(root, videoId, deps = {}) {
  const api = deps.youtube || window.youtube;
  const sameSession = hasSession() && currentVideoId() === videoId;
  if (!sameSession) root.innerHTML = skeletonRowsPage("Downloads");
  let items = [];
  try {
    items = await api.downloadList();
  } catch (e) {
    mountError(root, e, () => mountOfflineWatch(root, videoId, deps));
    return { stop() {} };
  }
  const complete = items.filter((d) => d.complete !== false && d.path);
  const item = complete.find((d) => d.id === videoId);
  if (!item) {
    root.innerHTML =
      `<div class="yt-page">` +
      emptyState({
        iconName: "download",
        title: "This download is not ready",
        sub: "It may have been deleted, or its download has not finished. Resume it from Downloads.",
        actionLabel: "Back to Downloads",
      }) +
      `</div>`;
    wireStateActions(root, { onAction: () => { location.hash = "#/downloads"; } });
    return { stop() {} };
  }
  const details = {
    id: item.id,
    title: item.title || item.id,
    channelName: item.channel || "",
    durationSecs: item.durationSecs || 0,
  };
  const thumb = item.thumbnailPath ? fileUrl(item.thumbnailPath) : "";
  const queue = complete.map((d) => ({ id: d.id, title: d.title || d.id }));
  const audioOnly = !!item.audioOnly;
  const meta = [
    item.channel || "",
    item.durationSecs ? formatDuration(item.durationSecs) : "",
    item.bytes ? formatBytes(item.bytes) : "",
    audioOnly ? "Audio only" : item.quality ? `${item.quality}p` : "",
    audioBadge(item),
    item.subtitlePath ? `Subtitles${item.subtitleLang ? ` ${item.subtitleLang}` : ""}` : "",
    "Downloaded",
  ].filter(Boolean).join(" · ");
  root.innerHTML =
    `<div class="wp yt-watch yt-offline-watch">` +
    `<div class="wp-main">` +
    `<div class="wp-slot" id="yt-player-slot">` +
    `<div class="wp-mini-placeholder" id="yt-mini-placeholder" hidden>` +
    (thumb ? `<div class="wp-mini-poster" style="background-image:url(&quot;${escapeHtml(thumb)}&quot;)"></div>` : "") +
    `<div class="wp-mini-copy"><strong>${escapeHtml(details.title)}</strong>` +
    `<span>Playing in the mini player</span>` +
    `<button type="button" class="wp-pill on" id="yt-mini-restore">Back to player</button></div></div>` +
    `</div>` +
    `<h1 class="wp-title">${escapeHtml(details.title)}</h1>` +
    `<div class="wp-meta">${escapeHtml(meta)}</div>` +
    `<div class="wp-actions yt-watch-actions">` +
    `<a class="wp-pill" href="#/downloads"><span class="wp-pill-ico">${icon("download", 16)}</span><span class="wp-pill-label">All downloads</span></a>` +
    `<button type="button" class="wp-pill" id="yt-offline-folder"><span class="wp-pill-ico">${icon("download", 16)}</span><span class="wp-pill-label">Open folder</span></button>` +
    `<button type="button" class="wp-pill" id="yt-offline-delete"><span class="wp-pill-ico">${icon("trash", 16)}</span><span class="wp-pill-label">Delete</span></button>` +
    `</div></div>` +
    `<aside class="wp-side">` +
    `<div class="wp-panel-head yt-upnext-head"><h2>Downloaded videos</h2></div>` +
    complete
      .map((d) => {
        const t = d.thumbnailPath ? fileUrl(d.thumbnailPath) : "";
        const m = [d.channel || "", d.durationSecs ? formatDuration(d.durationSecs) : ""].filter(Boolean).join(" · ");
        return (
          `<a class="wp-rec${d.id === videoId ? " on" : ""}" href="#/downloads/play/${escapeHtml(d.id)}">` +
          `<span class="wp-rec-thumb">${t ? `<img src="${escapeHtml(t)}" alt="" loading="lazy" data-thumb-fallback="1" />` : ""}` +
          (d.durationSecs ? `<span class="yt-card-dur">${escapeHtml(formatDuration(d.durationSecs))}</span>` : "") +
          `</span><span class="wp-rec-body"><span class="wp-rec-title">${escapeHtml(d.title || d.id)}</span>` +
          (m ? `<span class="wp-rec-meta">${escapeHtml(m)}</span>` : "") +
          `</span></a>`
        );
      })
      .join("") +
    `</aside></div>`;

  wireThumbFallbacks(root);
  const slot = root.querySelector("#yt-player-slot");
  const placeholder = root.querySelector("#yt-mini-placeholder");
  const setPlaceholder = (mini) => { if (placeholder) placeholder.hidden = !mini; };
  root.querySelector("#yt-mini-restore")?.addEventListener("click", () => {
    location.hash = `#/downloads/play/${videoId}`;
    mountOfflineWatch(root, videoId, deps);
  });
  root.querySelector("#yt-offline-folder")?.addEventListener("click", async () => {
    try { await api.downloadReveal(); } catch { toast("Could not open the downloads folder"); }
  });
  root.querySelector("#yt-offline-delete")?.addEventListener("click", async () => {
    const ok = await confirmModal({
      title: "Delete download?",
      body: "The downloaded files for this video will be deleted.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    try {
      if (currentVideoId() === videoId) closeSession();
      await api.downloadRemove(videoId);
      toast("Download deleted");
      location.hash = "#/downloads";
    } catch {
      toast("Could not delete the download");
    }
  });

  let autoplay = true;
  try { autoplay = !["off", "0"].includes(localStorage.getItem("yt.autoplay-next")); } catch { /* ignore */ }
  const session = {
    videoId,
    details,
    thumb,
    streams: [audioOnly
      ? {
          kind: "progressive",
          url: fileUrl(item.path),
          audioUrl: null,
          label: "Audio",
          height: 0,
          mime: item.audioMime || (String(item.path || "").endsWith(".webm") ? "audio/webm" : "audio/mp4"),
        }
      : {
          kind: item.audioPath ? "dash_pair" : "progressive",
          url: fileUrl(item.path),
          audioUrl: item.audioPath ? fileUrl(item.audioPath) : null,
          label: item.quality ? `${item.quality}p` : "Downloaded",
          height: item.quality || 0,
          mime: "video/mp4",
          audioMime: item.audioMime || (String(item.audioPath || "").endsWith(".webm") ? "audio/webm" : "audio/mp4"),
          audioBitrate: item.audioBitrate || null,
          audioItag: item.audioItag || null,
        }],
    subtitles: item.subtitlePath
      ? [{
          url: fileUrl(item.subtitlePath),
          languageCode: item.subtitleLang || "en",
          name: item.subtitleName || "Subtitles",
          isDefault: true,
          isAutoGenerated: false,
          kind: "manual",
        }]
      : [],
    sponsorSegments: [],
    queue,
    autoplayNext: autoplay,
    startAt: 0,
    youtube: api,
    onNavigate: (id) => { location.hash = `#/downloads/play/${id}`; },
    onExpand: (id) => { location.hash = `#/downloads/play/${id}`; },
    onBack: () => { location.hash = "#/downloads"; },
    onDownload: () => toast("Already downloaded"),
    onMiniChange: (mini) => setPlaceholder(mini),
  };
  await openSession(session, slot);
  setPlaceholder(false);
  bindMediaSession(details, thumb);
  deps.onTitle?.(details);
  return {
    stop(opts = {}) {
      if (opts.mini && hasSession() && currentVideoId() === videoId) enterMini();
      else if (!opts.keepSession) closeSession();
    },
  };
}
