// PiP window (round 6): the always-on-top 480x270 window, rebound
// from AniFam episodes to the YouTube session. The main player hands
// over {kind:"youtube", videoId, streams, subtitles,
// sponsorSegments, queue, time, playing, ...} through the Rust
// pip_* commands; this window plays it with the same yt-player.js
// engine, reports its state back (pipReport heartbeat), and returns
// position/state on expand/close (pipReturn). Next/prev walk the
// queue; advancing re-resolves through yt_watch (window.youtube).

import { icon } from "./icons.js";
import { attachPlayer, qualityOptions } from "./yt-player.js";
import { escapeHtml, formatDuration } from "./yt-state.js";
import { liftCues, cueLines, cueFontPx, SUB_COLORS, SUB_EDGES, SUB_BGS, segmentEnabled, queueStep, pictureClickAction, playbackEnded, IDLE_MS, CLICK_MS } from "./yt-chrome.js";
import { SPEEDS, normalizeSpeed, formatSpeed, preservePitch } from "./yt-speed.js";
import { setTip, wireTooltips } from "./yt-tooltip.js";

// PiP is its own window (boot.js does not load here): same native
// context-menu suppression as the main window, text fields exempt.
document.addEventListener("contextmenu", (e) => {
  const t = e.target;
  const textField = t?.closest?.(
    'textarea, [contenteditable="true"], input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]):not([type="file"]):not([type="button"]):not([type="submit"]):not([type="reset"])'
  );
  if (!t?.isContentEditable && !textField) e.preventDefault();
});

const $ = (id) => document.getElementById(id);
const video = $("pip-video");

const CC_SVG = (on) =>
  `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true">` +
  `<rect x="2.5" y="5" width="19" height="14" rx="3" fill="${on ? "#fff" : "none"}" stroke="#fff" stroke-width="1.9"/>` +
  `<path d="M10.2 10.2a2.3 2.3 0 1 0 0 3.6M17.2 10.2a2.3 2.3 0 1 0 0 3.6" fill="none" stroke="${on ? "#111" : "#fff"}" stroke-width="1.7" stroke-linecap="round"/></svg>`;
const UPNEXT_SVG =
  `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
  `<path d="M11 6h10M11 12h10M11 18h10"/><path d="M4 4.5v5l4.5-2.5z" fill="currentColor" stroke="none"/><path d="M4 13.5v5l4.5-2.5z" fill="currentColor" stroke="none"/></svg>`;

let S = null;
let engine = null;
let panel = null;
let countdown = null;
let returned = false;
let endedHandled = false;
let hasPlayed = false;

function toast(msg, ms = 3000) {
  const t = $("pip-toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}
function setLoading(on, label) {
  $("pip-loading").hidden = !on;
  // Poster cover over the black stage while loading (pip.css
  // #pip-stage.loading #pip-poster) — never a white/blank window.
  $("pip-stage").classList.toggle("loading", !!on);
  if (label) $("pip-stage-label").textContent = label;
}
function paintPlay() {
  $("pip-play").innerHTML = icon(video.paused || video.ended ? "play" : "pause", 18);
}

/* Clean chrome, same rule as the watch player (yt-chrome.js): a left
 * click on the picture hides every control, the next click (or any
 * mouse move / hover) brings them back; the click NEVER pauses or
 * resumes — that is the mouse play button only (no Space/K in PiP,
 * Shihab 2026-12-27; the watch player keeps Space/K). While
 * playing, chrome also auto-hides after IDLE_MS with no mouse move;
 * paused, a panel, the countdown or an error keeps it up so the
 * controls stay reachable. */
let idleTimer = null;
let lastWake = 0;
let overChrome = false;
function chromeHeld() {
  return video.paused || video.ended || !!panel || !!countdown || !$("pip-error").hidden;
}
function wakeChrome() {
  const stage = $("pip-stage");
  stage.classList.remove("idle", "chrome-hidden");
  lastWake = performance.now();
  clearTimeout(idleTimer);
  idleTimer = null;
  if (chromeHeld() || overChrome) return;
  const tick = () => {
    const remain = IDLE_MS - (performance.now() - lastWake);
    if (remain > 0) { idleTimer = setTimeout(tick, remain); return; }
    idleTimer = null;
    if (!chromeHeld() && !overChrome) stage.classList.add("idle");
  };
  idleTimer = setTimeout(tick, IDLE_MS);
}
function hideChrome() {
  clearTimeout(idleTimer);
  idleTimer = null;
  $("pip-stage").classList.add("idle", "chrome-hidden");
}
function chromeHidden() {
  const stage = $("pip-stage");
  return stage.classList.contains("idle") || stage.classList.contains("chrome-hidden");
}
function paintCc() {
}
function paintTime() {
  const d = video.duration || 0;
  $("pip-cur").textContent = formatDuration(video.currentTime || 0);
  $("pip-dur").textContent = d ? formatDuration(d) : "--:--";
  const seek = $("pip-seek");
  if (document.activeElement !== seek) {
    seek.value = d > 0 ? Math.round(((video.currentTime || 0) / d) * 1000) : 0;
  }
  const pct = d > 0 ? Math.min(100, Math.max(0, ((video.currentTime || 0) / d) * 100)) : 0;
  seek.style.background = `linear-gradient(to right, #ff0033 ${pct}%, rgba(255,255,255,0.28) ${pct}%)`;
}
function statePayload() {
  return {
    ...S,
    time: video.currentTime || 0,
    playing: !video.paused && !video.ended,
    speed: video.playbackRate,
    volume: video.volume,
    muted: video.muted,
    qualityHeight: engine?.height || S?.qualityHeight || 0,
    audioTracks: engine?.audioTracks || S?.audioTracks || [],
    selectedAudioTrackId: engine?.audioTrack?.id || S?.selectedAudioTrackId || null,
  };
}
function report() {
  if (S && !returned) window.desktop?.pipReport?.(statePayload()).catch(() => {});
}

let captionTrack = null;
async function applyCaptions() {
  if (!captionTrack) {
    captionTrack = document.createElement("track");
    captionTrack.kind = "subtitles";
    captionTrack.dataset.ytCc = "1";
    video.append(captionTrack);
  }
  paintCc();
  const subs = S?.subtitles || [];
  if (!S?.captionsOn || S.captionIndex < 0 || !subs[S.captionIndex]) {
    if (captionTrack.track) captionTrack.track.mode = "disabled";
    captionTrack.removeAttribute("src");
    renderCues();
    return;
  }
  const sub = subs[S.captionIndex];
  let src = sub.url;
  try {
    const resp = await fetch(sub.url);
    if (!resp.ok) throw new Error(String(resp.status));
    const text = await resp.text();
    if (/WEBVTT/.test(text.slice(0, 200))) {
      src = URL.createObjectURL(new Blob([liftCues(text, 84)], { type: "text/vtt" }));
    }
  } catch { /* direct track fallback */ }
  captionTrack.label = sub.name || sub.languageCode || "Subtitles";
  captionTrack.srclang = sub.languageCode || "en";
  if (captionTrack.getAttribute("src") !== src) {
    captionTrack.src = src;
    cueText = null;
    if (captionTrack.track && !captionTrack.track._cueWired) {
      captionTrack.track._cueWired = true;
      captionTrack.track.addEventListener("cuechange", renderCues);
    }
  }
  // Hidden: timing/activeCues only, the DOM overlay paints (native
  // ::cue ignored the subtitle style picks in WebView2).
  if (captionTrack.track) captionTrack.track.mode = "hidden";
  renderCues();
}

let cueText = null;
function renderCues() {
  const ov = $("pip-cue");
  if (!ov) return;
  const track = captionTrack?.track;
  const on = S?.captionsOn && S.captionIndex >= 0 && track && track.mode !== "disabled";
  const text = on ? cueLines([...(track.activeCues || [])].map((c) => c.text)).join("\n") : "";
  if (cueText === text) return;
  cueText = text;
  ov.firstChild.textContent = text;
  ov.hidden = !text;
}

/** Cue paint follows the main player's subtitle style (handed over
 *  in the payload); wire() runs before the handoff, so this paints
 *  again on every loadSession. DOM overlay, same contract as the
 *  main player — native ::cue ignored the picks in WebView2. */
function paintCueStyle() {
  const ov = $("pip-cue");
  if (!ov) return;
  const st = S?.subStyle || {};
  ov.dataset.color = SUB_COLORS.some((c) => c[0] === st.color) ? st.color : "white";
  ov.dataset.edge = SUB_EDGES.some((c) => c[0] === st.edge) ? st.edge : "shadow";
  ov.dataset.bg = SUB_BGS.some((c) => c[0] === st.bg) ? st.bg : "soft";
  const stageH = $("pip-stage")?.clientHeight || 270;
  const px = Math.max(12, Math.min(28, cueFontPx(st.size, stageH) || 16));
  ov.style.setProperty("--cue-px", `${px}px`);
  const pos = Number.isFinite(S?.subPos) ? S.subPos : 84;
  ov.style.setProperty("--cue-top", `${Math.max(8, Math.min(92, pos))}%`);
}

async function loadSession(payload, { startAt, resumePlay } = {}) {
  S = payload;
  paintCueStyle();
  returned = false;
  endedHandled = false;
  hasPlayed = false;
  dismissCountdown();
  closePanel();
  $("pip-title").textContent = S.title || "YouTube";
  $("pip-sub").textContent = S.channelName || "";
  document.title = "YouTube";
  if (S.thumb) $("pip-poster").style.backgroundImage = `url("${S.thumb.replace(/"/g, "%22")}")`;
  video.volume = Number.isFinite(S.volume) ? S.volume : 1;
  video.muted = !!S.muted;
  $("pip-vol").value = Math.round((video.muted ? 0 : video.volume) * 100);
  $("pip-mute").innerHTML = icon(video.muted || video.volume === 0 ? "volumeOff" : "volume", 18);
  if (engine) { engine.stop(); engine = null; }
  setLoading(true, "Loading video…");
  $("pip-error").hidden = true;
  const at = startAt != null ? startAt : S.time || 0;
  engine = await attachPlayer(video, null, S.streams || [], {
    youtube: window.youtube,
    videoId: S.videoId,
    // Start AT the handoff position: without startAt the engine
    // buffered from 0, then loadSession seeked after metadata and
    // rebuffered — the 2s+ PiP play delay. Same for the start
    // quality: PiP is 480px wide, start at the handed-over height
    // (capped 720) with no low-start ramp swap to rebuffer again.
    startAt: at,
    startCap: Math.min(S.qualityHeight || 720, 720),
    startPreferHeight: Math.min(S.qualityHeight || 720, 720),
    onSponsorSegments: (segments) => {
      S.sponsorSegments = segments;
      // Segments fetched by toggling On live: show their category
      // chips without making the user reopen the panel.
      if (panel === "settings") paintSettings();
    },
    audioTracks: S.audioTracks || [],
    selectedAudioTrackId: S.selectedAudioTrackId || null,
    storyboard: S.storyboard || null,
    chapters: S.chapters || [],
    heatmap: S.heatmap || null,
    maxHeight: S.qualityHeight || 1080,
    sponsorSegments: S.sponsorSegments || [],
    sponsorBlock: S.sponsorBlock !== false,
    sponsorSegmentEnabled: (seg) => segmentEnabled(seg, S.sbMuted || []),
    onSponsorSkip: (seg) => toast(`Skipped ${seg.category} segment`),
    onStatus: (text) => { if (text) setLoading(true, text); },
    onExpired: () => reloadCurrent(),
    onError: (e) => {
      setLoading(false);
      $("pip-error-text").textContent = "Playback error: " + (e?.message || e);
      $("pip-error").hidden = false;
    },
  });
  preservePitch(video); engine.setSpeed(normalizeSpeed(S.speed || 1));
  // No post-metadata seek: attachPlayer already started at `at`
  // (startAt above). Seeking again here discarded the first buffer.
  if (resumePlay === false || S.playing === false) video.pause();
  applyCaptions();
  paintPlay();
  paintTime();
  report();
}

async function freshSession(id) {
  const fresh = await window.youtube.watch(id, S.qualityHeight || 1080, S.sponsorBlock !== false);
  return {
    ...S,
    videoId: id,
    title: fresh.details?.title || S.title,
    channelName: fresh.details?.channelName || S.channelName,
    thumb: (fresh.details?.thumbnails || []).slice(-1)[0]?.url || S.thumb,
    streams: fresh.streams || [],
    audioTracks: fresh.audioTracks || [],
    selectedAudioTrackId: null,
    storyboard: fresh.storyboard || fresh.storyboardSpec || null,
    chapters: fresh.chapters || [],
    heatmap: fresh.heatmap || fresh.mostReplayed || null,
    subtitles: fresh.subtitles || [],
    sponsorSegments: fresh.sponsorSegments || [],
  };
}
async function reloadCurrent() {
  if (!S) return;
  const at = video.currentTime || 0;
  const wasPlaying = !video.paused;
  try {
    await loadSession(await freshSession(S.videoId), { startAt: at, resumePlay: wasPlaying });
  } catch {
    setLoading(false);
    $("pip-error-text").textContent = "Stream expired and could not be reloaded.";
    $("pip-error").hidden = false;
  }
}
async function goTo(id) {
  dismissCountdown();
  closePanel();
  setLoading(true, "Loading video…");
  try {
    await loadSession({ ...(await freshSession(id)), time: 0, playing: true }, { startAt: 0, resumePlay: true });
  } catch (e) {
    setLoading(false);
    toast("Could not load that video: " + (e?.message || e), 4200);
  }
}
function stepQueue(dir) {
  const next = queueStep(S?.queue, S?.videoId, dir);
  if (!next) { toast(dir > 0 ? "No next video" : "No previous video", 1800); return; }
  goTo(next.id);
}
function checkPlaybackEnd(waiting) {
  if (!S || countdown || endedHandled) return false;
  let bufferedEnd = 0;
  try {
    for (let i = 0; i < (video.buffered?.length || 0); i++) {
      if (video.currentTime >= video.buffered.start(i) - 0.25) bufferedEnd = Math.max(bufferedEnd, video.buffered.end(i));
    }
  } catch { /* ignore */ }
  if (!playbackEnded({
    currentTime: video.currentTime, duration: video.duration, paused: video.paused,
    seeking: video.seeking, hasPlayed, bufferedEnd, waiting,
  })) return false;
  setLoading(false);
  try { video.pause(); } catch { /* ignore */ }
  onEnded();
  return true;
}
function onEnded() {
  if (endedHandled) return;
  endedHandled = true;
  setLoading(false);
  report();
  const next = queueStep(S?.queue, S?.videoId, 1);
  if (!next || S.autoplayNext === false) return;
  $("pip-countdown-title").textContent = next.title || "Next video";
  $("pip-countdown").hidden = false;
  const st = { next, endsAt: Date.now() + 5000, timer: null };
  countdown = st;
  const paint = () => {
    const left = Math.max(0, Math.ceil((st.endsAt - Date.now()) / 1000));
    $("pip-countdown-count").textContent = `Next video in ${left}`;
    if (left <= 0) { dismissCountdown(); stepQueue(1); }
  };
  paint();
  st.timer = setInterval(paint, 200);
}
function dismissCountdown() {
  if (countdown) clearInterval(countdown.timer);
  countdown = null;
  $("pip-countdown").hidden = true;
}
function returnToMain(focus) {
  if (returned || !S) return;
  returned = true;
  const payload = statePayload();
  if (engine) { engine.stop(); engine = null; }
  window.desktop?.pipReturn?.(payload, !!focus).catch(() => {});
}

const PANEL_HEIGHTS = { upnext: 248 };
// Settings is Option A (AniFam sheet): a floating sheet over the
// video, sized from the PiP window in pip.css, so it never grows
// the window. Only Up next uses the strip under the video.
function closePanel() {
  if (!panel) return;
  const was = panel;
  panel = null;
  openDropdown = null;
  $("pip-panel").hidden = true;
  $("pip-settings-sheet").hidden = true;
  wakeChrome();
  if (was === "upnext") window.desktop?.pipPanel?.(false).catch(() => {});
}
function openPanel(kind) {
  if (panel === kind) { closePanel(); return; }
  const was = panel;
  panel = kind;
  openDropdown = null;
  wakeChrome();
  if (kind === "settings") {
    $("pip-panel").hidden = true;
    if (was === "upnext") window.desktop?.pipPanel?.(false).catch(() => {});
    $("pip-settings-sheet").hidden = false;
    paintSettings();
  } else {
    $("pip-settings-sheet").hidden = true;
    $("pip-panel").hidden = false;
    window.desktop?.pipPanel?.(true, PANEL_HEIGHTS[kind] || 248).catch(() => {});
    paintUpNext();
  }
}
function paintUpNext() {
  $("pip-panel-title").textContent = "Up next";
  const at = (S.queue || []).findIndex((v) => v.id === S.videoId);
  const rows = (S.queue || []).slice(at + 1, at + 21);
  $("pip-panel-body").innerHTML = rows.length
    ? rows.map((v, i) =>
        `<button type="button" class="pip-ep" data-id="${escapeHtml(v.id)}">` +
        `<span class="pip-ep-no">${i + 1}</span>` +
        `<span class="pip-ep-body"><span class="pip-ep-title">${escapeHtml(v.title || v.id)}</span>` +
        (v.channelName ? `<span class="pip-ep-meta">${escapeHtml(v.channelName)}</span>` : "") +
        `</span></button>`).join("")
    : `<div class="pip-panel-empty">No more videos after this one.</div>`;
  $("pip-panel-body").querySelectorAll(".pip-ep").forEach((btn) => {
    btn.addEventListener("click", () => goTo(btn.dataset.id));
  });
}
function persistSpeed(rate) {
  try {
    const key = "youtube.player.prefs";
    const prefs = JSON.parse(localStorage.getItem(key) || "{}") || {};
    localStorage.setItem(key, JSON.stringify({ ...prefs, speed: rate }));
  } catch { /* private mode */ }
}
function setPipSpeed(rate) {
  const speed = normalizeSpeed(rate, video.playbackRate || 1);
  preservePitch(video);
  engine?.setSpeed(speed);
  video.playbackRate = speed;
  if (S) S.speed = speed;
  persistSpeed(speed);
  report();
  paintSettings();
}
let openDropdown = null;
function paintSettings() {
  // PiP settings is Speed + Quality only (Shihab, 2026-12-27), both
  // as dropdown boxes showing exactly 3 options, the rest scroll.
  // Native <select> cannot cap its popup, so these are custom boxes
  // like the main player. Custom speed 0.1-8x lives INSIDE the
  // Speed box as a sticky footer, not as a row outside it.
  $("pip-settings-title").textContent = "Playback settings";
  const qOpts = qualityOptions(S.streams || []);
  const speed = normalizeSpeed(video.playbackRate || S?.speed || 1);
  const speedOpts = [...SPEEDS, ...(SPEEDS.includes(speed) ? [] : [speed])];
  const qualityValue = engine?.autoQuality === false ? String(engine?.height || 0) : "0";
  const qualityLabel = qualityValue === "0"
    ? (engine?.height ? `Auto \u00b7 ${engine.height}p` : "Auto")
    : (qOpts.find((o) => String(o.value) === qualityValue)?.label || qualityValue + "p");
  const dropdown = (key, label, current, options, footer = "") => {
    const open = openDropdown === key;
    return `<div class="pip-dropdown" data-dropdown="${key}">` +
      `<button type="button" class="pip-set-select pip-dropdown-btn${open ? " on" : ""}" ` +
      `aria-haspopup="listbox" aria-expanded="${open}" aria-label="${label}">` +
      `<span>${escapeHtml(current)}</span><span class="pip-dropdown-chev">${icon("chevronDown", 14)}</span></button>` +
      `<div class="pip-dropdown-menu${key === "quality" ? " up" : ""}${footer ? " has-footer" : ""}" role="listbox"${open ? "" : " hidden"}>` +
      options.map((o) =>
        `<button type="button" class="pip-dropdown-row${o.active ? " on" : ""}" role="option" ` +
        `aria-selected="${!!o.active}" data-value="${escapeHtml(o.value)}">` +
        `<span>${escapeHtml(o.label)}</span>` +
        (o.active ? `<span class="pip-dropdown-check">${icon("check", 14)}</span>` : "") +
        `</button>`).join("") + footer + `</div></div>`;
  };
  const customFooter =
    `<div class="pip-custom-speed"><span>Custom</span>` +
    `<input id="pip-speed-custom" type="number" min="0.1" max="8" step="0.05" value="${speed}" aria-label="Custom speed, 0.1 to 8" title="Custom speed (0.1-8). Type 1 for 1x, 2 for 2x, max 8."><span>x</span>` +
    `<button id="pip-speed-apply" type="button">Apply</button></div>`;
  $("pip-settings-body").innerHTML =
    `<div class="pip-set-section"><div class="pip-set-head">` +
    `<span class="pip-set-label">Speed</span></div>` +
    `<div class="pip-set-controls">` +
    dropdown("speed", "Speed", formatSpeed(speed),
      speedOpts.map((sp) => ({ value: sp, label: formatSpeed(sp), active: sp === speed })), customFooter) +
    `</div></div>` +
    (qOpts.length
      ? `<div class="pip-set-section"><div class="pip-set-head">` +
        `<span class="pip-set-label">Quality</span></div>` +
        `<div class="pip-set-controls">` +
        dropdown("quality", "Quality", qualityLabel, [
          { value: "0", label: "Auto", active: qualityValue === "0" },
          ...qOpts.map((o) => ({ value: o.value, label: o.label, active: String(o.value) === qualityValue })),
        ]) +
        `</div></div>`
      : "");
  const body = $("pip-settings-body");
  body.querySelectorAll(".pip-dropdown").forEach((dd) => {
    const key = dd.dataset.dropdown;
    // stopPropagation is load-bearing: paintSettings() replaces the
    // sheet body, so by the time the click bubbles to the document
    // handler the target is detached and closest("#pip-settings-
    // sheet") misses — the handler read that as an outside click
    // and closed the whole sheet, so the box never opened on the
    // user's PC (2026-12-27, reproduced with real mouse clicks).
    dd.querySelector(".pip-dropdown-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      openDropdown = openDropdown === key ? null : key;
      paintSettings();
    });
    dd.querySelectorAll(".pip-dropdown-row").forEach((row) => {
      row.addEventListener("click", async (e) => {
        e.stopPropagation();
        openDropdown = null;
        if (key === "speed") setPipSpeed(row.dataset.value);
        else { await engine?.setQuality(Number(row.dataset.value)); paintSettings(); }
      });
    });
    // Only 3 options show; scroll so the current pick is one of them.
    // The sticky Custom footer covers the bottom of the Speed box,
    // so the visible row area is that much shorter than the box.
    const menu = dd.querySelector(".pip-dropdown-menu:not([hidden])");
    const active = menu?.querySelector(".pip-dropdown-row.on");
    const footerH = menu?.querySelector(".pip-custom-speed")?.offsetHeight || 0;
    const visibleH = menu ? menu.clientHeight - footerH : 0;
    if (menu && active && active.offsetTop + active.offsetHeight > visibleH) {
      menu.scrollTop = active.offsetTop - 4;
    }
  });
  const custom = body.querySelector("#pip-speed-custom");
  const applyCustom = () => { openDropdown = null; setPipSpeed(custom?.value); };
  body.querySelector("#pip-speed-apply")?.addEventListener("click", (e) => {
    e.stopPropagation();
    applyCustom();
  });
  custom?.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); applyCustom(); }
  });
  custom?.addEventListener("click", (e) => e.stopPropagation());
}

function wire() {
  $("pip-cast")?.remove();
  $("pip-prev").innerHTML = icon("prev", 18);
  $("pip-next").innerHTML = icon("next", 18);
  $("pip-play").innerHTML = icon("play", 18);
  $("pip-mute").innerHTML = icon("volume", 18);
  $("pip-settings").innerHTML = icon("gear", 18);
  $("pip-upnext").innerHTML = UPNEXT_SVG;
  $("pip-expand").innerHTML = icon("fullscreen", 18);
  $("pip-close").innerHTML = icon("close", 16);
  $("pip-panel-close").innerHTML = icon("close", 14);
  $("pip-settings-close").innerHTML = icon("close", 14);
  paintCc();
  paintCueStyle();
  // Hover tooltips: name + shortcut key box when one exists
  // (PiP has no Space/K by design, so play shows name only).
  const TIPS = {
    "pip-prev": ["Previous video", "P"], "pip-next": ["Next video", "N"],
    "pip-play": ["Play/Pause"], "pip-mute": ["Mute", "M"],
    "pip-settings": ["Player settings"], "pip-upnext": ["Up next"],
    "pip-expand": ["Back to YouTube", "F"], "pip-close": ["Close PiP"],
  };
  for (const [id, [name, key]] of Object.entries(TIPS)) setTip($(id), name, key);
  wireTooltips($("pip-stage"), $("pip-stage"));

  $("pip-play").onclick = () => (video.paused ? video.play().catch(() => {}) : video.pause());
  $("pip-prev").onclick = () => stepQueue(-1);
  $("pip-next").onclick = () => stepQueue(1);
  $("pip-expand").onclick = () => returnToMain(true);
  $("pip-close").onclick = () => returnToMain(false);
  $("pip-upnext").onclick = () => openPanel("upnext");
  $("pip-settings").onclick = () => openPanel("settings");
  $("pip-panel-close").onclick = () => closePanel();
  $("pip-settings-close").onclick = () => closePanel();
  $("pip-retry").onclick = () => reloadCurrent();
  $("pip-error-return").onclick = () => returnToMain(true);
  $("pip-countdown-cancel").onclick = () => dismissCountdown();
  $("pip-countdown-now").onclick = () => { dismissCountdown(); stepQueue(1); };
  $("pip-mute").onclick = () => {
    video.muted = !video.muted;
    $("pip-mute").innerHTML = icon(video.muted ? "volumeOff" : "volume", 18);
    $("pip-vol").value = Math.round((video.muted ? 0 : video.volume) * 100);
  };
  $("pip-vol").addEventListener("input", (e) => {
    video.volume = e.target.value / 100;
    video.muted = video.volume === 0;
    $("pip-mute").innerHTML = icon(video.muted ? "volumeOff" : "volume", 18);
  });
  $("pip-seek").addEventListener("input", (e) => {
    const d = video.duration || 0;
    if (d > 0) engine?.seekTo((e.target.value / 1000) * d);
  });
  video.addEventListener("play", () => { paintPlay(); wakeChrome(); report(); });
  video.addEventListener("pause", () => { paintPlay(); wakeChrome(); report(); });
  video.addEventListener("timeupdate", () => { paintTime(); renderCues(); checkPlaybackEnd(false); });
  video.addEventListener("waiting", () => checkPlaybackEnd(true));
  video.addEventListener("seeked", () => {
    if ((video.currentTime || 0) < (video.duration || Infinity) - 2) endedHandled = false;
  });
  video.addEventListener("loadedmetadata", paintTime);
  video.addEventListener("canplay", () => setLoading(false));
  video.addEventListener("playing", () => { hasPlayed = true; setLoading(false); });
  video.addEventListener("ended", onEnded);
  // Picture click = clean-view switch (watch rule), never pause.
  // A drag (window move / resize grab) must not count as a click, and
  // clicks on chrome never reach the video element, so buttons and
  // the seekbar keep their own actions with no game-style conflict.
  let clickTimer = null;
  let downAt = null;
  video.addEventListener("pointerdown", (e) => { downAt = [e.clientX, e.clientY]; });
  video.addEventListener("click", (e) => {
    if (e.button !== 0) return;
    if (downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => {
      // A picture click while settings is open only closes the
      // sheet (document handler); it must not also hide chrome.
      if (panel === "settings") return;
      const action = pictureClickAction({ chromeHidden: chromeHidden(), ended: video.ended });
      if (action === "replay") {
        dismissCountdown();
        endedHandled = false;
        engine?.seekTo(0);
        video.play().catch(() => {});
        wakeChrome();
      } else if (action === "show-chrome") wakeChrome();
      else hideChrome();
    }, CLICK_MS);
  });
  video.addEventListener("dblclick", () => { clearTimeout(clickTimer); returnToMain(true); });
  // Mouse move / hover brings chrome back; hovering the bars holds it.
  const stage = $("pip-stage");
  stage.addEventListener("mousemove", () => wakeChrome(), { passive: true });
  stage.addEventListener("mouseleave", () => { overChrome = false; wakeChrome(); }, { passive: true });
  for (const bar of [$("pip-top"), $("pip-bottom")]) {
    bar.addEventListener("mouseenter", () => { overChrome = true; wakeChrome(); }, { passive: true });
    bar.addEventListener("mouseleave", () => { overChrome = false; wakeChrome(); }, { passive: true });
  }
  wakeChrome();
  // Click outside the sheet closes it; inside, outside an open
  // Speed/Quality box closes just the box.
  document.addEventListener("click", (e) => {
    // A click that already re-rendered the sheet leaves a detached
    // target; that is an inside click handled above, never an
    // outside click (see the dropdown stopPropagation note).
    if (!e.target.isConnected) return;
    if (panel === "settings" && !e.target.closest?.("#pip-settings-sheet, #pip-settings")) {
      closePanel();
    } else if (openDropdown && !e.target.closest?.(".pip-dropdown")) {
      openDropdown = null;
      paintSettings();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t && ((t.tagName === "INPUT" && t.type !== "range") || t.tagName === "TEXTAREA")) return;
    switch (e.code) {
      // No Space/K pause-resume in PiP (Shihab, 2026-12-27): pause
      // and resume are the mouse play button only, so game keys
      // never fight the PiP window. The watch player keeps Space/K.
      // Space is swallowed so a focused button cannot be keyboard-
      // activated either; text inputs returned above, so typing a
      // custom speed still works.
      case "Space": e.preventDefault(); break;
      case "ArrowRight": case "KeyL": engine?.seekTo((video.currentTime || 0) + 10); break;
      case "ArrowLeft": case "KeyJ": engine?.seekTo(Math.max(0, (video.currentTime || 0) - 10)); break;
      case "KeyM": $("pip-mute").click(); break;
      case "KeyN": stepQueue(1); break;
      case "KeyP": stepQueue(-1); break;
      case "KeyI": case "Escape":
        e.preventDefault();
        if (openDropdown) { openDropdown = null; paintSettings(); }
        else if (panel) closePanel();
        else if (countdown) dismissCountdown();
        else returnToMain(true);
        break;
    }
  });
  window.desktop?.onPipHandoff?.((payload) => { if (payload?.kind === "youtube") loadSession(payload); });
  window.desktop?.onPipReturnRequest?.(() => returnToMain(true));
  setInterval(report, 2000);
}

wire();
(async () => {
  const handoff = await window.desktop?.pipGetHandoff?.().catch(() => null);
  if (handoff?.kind === "youtube") await loadSession(handoff);
  else setLoading(true, "Waiting for video…");
})();
