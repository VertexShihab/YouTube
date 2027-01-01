// AniFam player chrome rebound to the YouTube engine (rounds 4-6).
//
// The DOM is AniFam's #player-root from index.html and the geometry is
// AniFam's styles.css / styles-r22-player.css / styles-watch.css values
// (top cluster, bottom bar, seekbar, settings sheet, mini card, next
// card, loading stage). Only the binding is YouTube's: attachPlayer()
// from yt-player.js (dash_pair / progressive / HLS, direct-first +
// proxy fallback, expiry re-resolve, SponsorBlock, quality switch
// keeping position/state) drives the same <video id="video">.
//
// One session lives here, not on the watch page, so navigating away
// can drop it into the 360x202 mini card and expanding restores the
// watch page without restarting the stream. PiP hands the same
// session state to pip.html through the Rust pip_* commands.

import { icon } from "./icons.js";
import { escapeHtml, formatDuration, state, setSponsorBlock, isIncognito, onIncognitoChange, youtubeQueue, bestThumbnail } from "./yt-state.js";
import { attachPlayer, qualityOptions } from "./yt-player.js";
import { mediaController } from "./yt-media.js";
import { layerCount } from "./yt-shell.js";
import { SPEEDS, normalizeSpeed, formatSpeed, nextSpeed, preservePitch } from "./yt-speed.js";
import { setTip, wireTooltips } from "./yt-tooltip.js";
import { getRvx, setRvx, RVX_EVENT } from "./rvx-prefs.js";
import { isAndroid } from "./yt-platform.js";
import { logError } from "./diagnostics.js";
export { SPEEDS, normalizeSpeed, formatSpeed, nextSpeed };

/* ------------------------------ pure helpers ------------------------------ */

export const IDLE_MS = 1800;
/* AniFam picture-click delay (player.js): a single click waits this
   long so a double-click can mean fullscreen instead. */
export const CLICK_MS = 200;

/* AniFam picture-click rule, with Shihab's 2026-12-26 tightening:
   a left click on the video NEVER pauses or resumes — pause/resume
   is Space (and K, AniFam's other key) plus the play button only.
   The click is the clean-view switch: chrome shown -> hide every
   control, chrome hidden -> bring it back. AniFam's own code resumes
   a paused frame on click; that branch is deliberately not ported.
   Mini keeps AniFam's mini rule: click is play/pause there, the card
   has no chrome to hide. */
export function pictureClickAction({ mini = false, chromeHidden = false, ended = false } = {}) {
  if (mini) return "toggle-play";
  // Ended is the one exception to AniFam's click rule: there is no
  // chrome worth toggling over a finished video, the click means
  // "play it again" (YouTube's replay click).
  if (ended) return "replay";
  return chromeHidden ? "show-chrome" : "hide-chrome";
}
/** What Space/K means while the auto-next countdown is up. Space is
 *  pause/resume everywhere else in this player, so at the end it
 *  replays the finished video; only Enter accepts the next one.
 *  (Before: Space advanced to the next video — replaying with the
 *  keyboard was impossible whenever autoplay had a next.) */
/* Hidden-chrome tap rule (2027-01-02): a button works only while it
   is visible. When chrome is hidden (idle fade or click-hide), a tap
   landing where a hidden control sits must not fire that control —
   it only brings the chrome back. The next tap on a non-button area
   hides again (pictureClickAction), a tap on a now-visible button
   works. CSS pointer-events already routes the tap to the video;
   this is the JS belt to that brace for any control that re-enables
   its own hit-testing. Visible exceptions stay tappable: the back
   chip and skip pill during windowed idle (they never fade there),
   and the lock / replay / countdown surfaces, which are shown on
   purpose over hidden chrome. */
export function hiddenChromeTapBlocked({
  idle = false, chromeHidden = false, fullscreen = false,
  mini = false, menuOpen = false, control = false,
  back = false, skip = false, alwaysVisible = false,
} = {}) {
  if (!control || mini || menuOpen || alwaysVisible) return false;
  if (!idle && !chromeHidden) return false;
  if ((back || skip) && idle && !chromeHidden && !fullscreen) return false;
  return true;
}
/* Skip silence (NewPipe): while the analyser hears near-silence for
   a sustained stretch during playback, playback rate boosts so the
   gap passes quickly; sound returning restores the user's speed.
   Pure state step so the thresholds are testable: feed RMS samples
   with timestamps, get {boosting, silentSince, boostSince}. */
export const SILENCE_RMS = 0.012; // ~-38 dBFS: room tone / gaps
export const SOUND_RMS = 0.03; // clearly speech/music again
export const SILENCE_HOLD_MS = 900; // silence must last this long
export const SILENCE_BOOST_MAX_MS = 12000; // never boost forever
export function silenceStep(state, rms, now, playing) {
  const s = { boosting: false, silentSince: 0, boostSince: 0, ...(state || {}) };
  if (!playing) return { boosting: false, silentSince: 0, boostSince: 0 };
  if (s.boosting) {
    if (rms > SOUND_RMS || now - s.boostSince > SILENCE_BOOST_MAX_MS) {
      return { boosting: false, silentSince: 0, boostSince: 0 };
    }
    return s;
  }
  if (rms < SILENCE_RMS) {
    if (!s.silentSince) return { ...s, silentSince: now };
    if (now - s.silentSince >= SILENCE_HOLD_MS) {
      return { boosting: true, silentSince: 0, boostSince: now };
    }
    return s;
  }
  return { ...s, silentSince: 0 };
}
/** Pitch factor for a semitone offset (NewPipe pitch control). */
export function pitchFactor(semitones) {
  const n = Math.max(-6, Math.min(6, Math.round(Number(semitones) || 0)));
  return Math.pow(2, n / 12);
}
/** Fast-seek overlay accumulation (NewPipe): repeated double-taps
   in one direction inside the window add up (+10, +20, +30…);
   a direction change or a pause starts over. Pure. */
export function fastSeekAccumulate(prev, delta, now) {
  const dir = delta < 0 ? -1 : 1;
  if (prev && prev.dir === dir && now - prev.at < 900) {
    return { dir, total: prev.total + Math.abs(delta), at: now };
  }
  return { dir, total: Math.abs(delta), at: now };
}
export function countdownKeyAction(code) {
  if (code === "Enter") return "advance";
  if (code === "Space" || code === "KeyK") return "replay";
  return null;
}
/**
 * The element sometimes never fires `ended` at the tail: MSE
 * duration (approxDurationMs) runs a fraction past the last
 * buffered frame, or the final segment's tail is missing, so the
 * playhead parks in `waiting` (loading) a hair from the end and
 * only a +10 seek to the duration shakes `ended` loose — the
 * auto-next popup then never comes (Shihab). This is the honest
 * end: within 0.3s of the duration while playing, or stalled at
 * the buffered edge with under a second of timeline left.
 */
export function playbackEnded({ currentTime = 0, duration = 0, paused = false,
  seeking = false, scrubbing = false, hasPlayed = false,
  bufferedEnd = 0, waiting = false } = {}) {
  const d = Number(duration) || 0;
  const t = Number(currentTime) || 0;
  if (!hasPlayed || paused || seeking || scrubbing || !(d > 0) || !Number.isFinite(d)) return false;
  const remaining = d - t;
  if (remaining <= 0.3) return true;
  const edge = Number(bufferedEnd) || 0;
  return !!waiting && edge > 0 && t >= edge - 0.15 && remaining <= 1 && d - edge <= 1;
}
export const ASPECTS = [
  ["fit", "Fit Screen", null],
  ["stretch", "Stretch", null],
  ["crop", "Crop", null],
  ["16:9", "16:9", 16 / 9],
  ["4:3", "4:3", 4 / 3],
  ["21:9", "21:9", 21 / 9],
];

export function nextAspect(key, dir = 1) {
  const at = ASPECTS.findIndex((a) => a[0] === key);
  const i = at < 0 ? 0 : (at + dir + ASPECTS.length) % ASPECTS.length;
  return ASPECTS[i][0];
}

export function aspectLabel(key) {
  const a = ASPECTS.find((x) => x[0] === key) || ASPECTS[0];
  return a[1];
}


/** Distinct SponsorBlock categories present, in first-seen order. */
export function sponsorCategories(segments) {
  const out = [];
  for (const seg of segments || []) {
    if (seg && seg.category && !out.includes(seg.category)) out.push(seg.category);
  }
  return out;
}

/** Every SponsorBlock category the Skip box can toggle, in display
 *  order. Mirrors the fetch list in youtube-core sponsorblock.rs. */
export const SKIP_CATEGORIES = [
  ["sponsor", "Sponsor"],
  ["selfpromo", "Self-promotion"],
  ["interaction", "Interaction"],
  ["intro", "Intro"],
  ["outro", "Outro"],
  ["preview", "Preview"],
  ["music_offtopic", "Music off-topic"],
  ["filler", "Filler"],
];

/** A segment is skipped when SponsorBlock is on and its category is not muted. */
export function segmentEnabled(seg, mutedCategories) {
  if (!seg) return false;
  return !(mutedCategories || []).includes(seg.category);
}

/**
 * Next/previous in a queue of {id,...}. Returns the neighbour or null.
 * The queue is the playlist when one is playing, else [current, ...related]
 * for next and the session history for previous (watch page builds it).
 */
export function queueStep(queue, currentId, dir = 1) {
  const list = Array.isArray(queue) ? queue : [];
  const at = list.findIndex((v) => v && v.id === currentId);
  if (at < 0) return dir > 0 ? list.find((v) => v && v.id !== currentId) || null : null;
  return list[at + dir] || null;
}

const TIMING = /^(\s*(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}\s+-->\s*(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})(.*)$/;
/**
 * Normalises every cue to centred dialogue above the control bar.
 * YouTube VTT carries position/align:start/size/region settings
 * that pin cues bottom-left at the file's own width; keeping them
 * (the old liftCues only touched setting-free cues) left huge
 * left-aligned text over the seekbar. All placement settings are
 * stripped and replaced with one centred placement, and payloads
 * longer than two lines fold into the second line so a cue never
 * grows past two lines.
 *
 * YouTube VTT also embeds a STYLE block (::cue(c.colorE5E5E5),
 * ::cue(c.bgcolor080808), …) and wraps payloads in
 * <c.color…bgcolor…> spans. Those embedded rules beat the page's
 * plain #video::cue for colour and backdrop — measured in the
 * harness: Colour=Yellow still rendered white and Backdrop=Off
 * still rendered the 0.75-alpha box, i.e. the Subtitle style
 * controls looked dead. The STYLE block and the <c…> class tags
 * are stripped here so the player's own cueStyleCss governs;
 * <b>/<i>/<u> emphasis is kept (cueStyleCss recolours it).
 */
export function liftCues(vtt, line = 84) {
  const at = Math.max(8, Math.min(92, Number(line) || 84));
  // ",end" anchors the cue box's BOTTOM at the line: top-anchored,
  // a two-line cue at 84% runs down over the seekbar (measured in
  // the harness screenshot); bottom-anchored it sits above it.
  const placement = ` line:${at}%,end position:50% align:center size:84%`;
  const out = [];
  let payload = null; // payload lines of the cue being read
  const flush = () => {
    if (!payload) return;
    const lines = payload.filter((l) => l.trim() !== "");
    if (lines.length > 2) {
      out.push(lines[0], lines.slice(1).join(" ").replace(/\s+/g, " ").trim());
    } else {
      out.push(...payload);
    }
    payload = null;
  };
  let inStyle = false; // inside a VTT STYLE block (dropped, see above)
  for (const raw of String(vtt || "").split("\n")) {
    if (inStyle) {
      if (raw.trim() === "") { inStyle = false; out.push(raw); }
      continue;
    }
    if (!payload && /^STYLE\s*$/.test(raw.trim())) { inStyle = true; continue; }
    const m = TIMING.exec(raw);
    if (m) {
      flush();
      const kept = (m[2] || "").trim().split(/\s+/).filter(Boolean)
        .filter((set) => !/^(?:align|position|size|line|region|vertical)\s*:/i.test(set));
      out.push(m[1].trimEnd() + (kept.length ? ` ${kept.join(" ")}` : "") + placement);
      payload = [];
    } else if (payload && raw.trim() !== "") {
      // Drop YouTube's <c.color…bgcolor…> class spans (their STYLE
      // rules are gone above; the tags alone would still match
      // ::cue(c) defaults in some engines). Text/emphasis stays.
      payload.push(raw.replace(/<\/?c(?:\.[^>\s]+)?\s*>/gi, ""));
    } else {
      flush();
      out.push(raw);
    }
  }
  flush();
  return out.join("\n");
}

/** Subtitle sizes as % of PLAYER height (not viewport: in the
 *  watch page the player is far shorter than the window, so vh
 *  sizing doubled the text). M = 3.6% of player height. */
export const SUB_SIZES = [["s", "S", 3], ["m", "M", 3.6], ["l", "L", 4.4], ["xl", "XL", 5.4]];

/** Cue font size in px for a player `playerHeight` px tall, clamped
 *  so mini/small players stay readable and fullscreen XL bounded. */
export function cueFontPx(sizeKey, playerHeight) {
  const pct = (SUB_SIZES.find((s) => s[0] === sizeKey) || SUB_SIZES[1])[2];
  const h = Number(playerHeight) || 0;
  if (!(h > 0)) return 0;
  return Math.round(Math.max(12, Math.min(64, (h * pct) / 100)) * 10) / 10;
}
export const SUB_COLORS = [
  ["white", "White", "#ffffff"], ["yellow", "Yellow", "#ffe14d"],
  ["cyan", "Cyan", "#7ee8ff"], ["green", "Green", "#a6f28f"],
];
export const SUB_EDGES = [
  ["off", "None", "none"],
  ["shadow", "Shadow", "0 0.1em 0.24em rgba(0, 0, 0, 0.92)"],
  ["outline", "Outline", "-0.055em -0.055em 0 #000, 0.055em -0.055em 0 #000, -0.055em 0.055em 0 #000, 0.055em 0.055em 0 #000, 0 0 0.09em rgba(0, 0, 0, 0.8)"],
];
export const SUB_BGS = [["off", "Off", "transparent"], ["soft", "Box", "rgba(0, 0, 0, 0.55)"], ["solid", "Solid", "#000"]];

/** Plain cue lines for the DOM cue overlay: tags/timestamps stripped,
 *  entities decoded, blank spacer cues (ASR emits them) dropped, and
 *  the result folded to at most two lines. Only the LAST active cue
 *  shows: ASR rolling cues overlap by ~10ms and stacking both
 *  doubled the line; the newest cue is the current one. */
export function cueLines(texts) {
  const list = (texts || []).map((t) => String(t || "")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"').replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&"))
    .map((t) => t.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean))
    .filter((lines) => lines.length);
  if (!list.length) return [];
  const lines = list[list.length - 1];
  return lines.length > 2
    ? [lines[0], lines.slice(1).join(" ")]
    : lines;
}

export function cueStyleCss(style, playerHeight = 0) {
  const st = style || {};
  const pct = (SUB_SIZES.find((s) => s[0] === st.size) || SUB_SIZES[1])[2];
  const px = cueFontPx(st.size, playerHeight);
  // Measured player height wins; before the first measure, cqh
  // (the shell is a size container) keeps the same proportion.
  const size = px > 0 ? `${px}px` : `clamp(12px,${pct}cqh,64px)`;
  const color = (SUB_COLORS.find((s) => s[0] === st.color) || SUB_COLORS[0])[2];
  const edge = (SUB_EDGES.find((s) => s[0] === st.edge) || SUB_EDGES[1])[2];
  const bg = (SUB_BGS.find((s) => s[0] === st.bg) || SUB_BGS[1])[2];
  // Only ::cue-allowed properties (WebVTT cue cascade): the old
  // padding/border-radius are not allowed on ::cue and Chromium
  // silently drops them; background-color, not the shorthand, so
  // the backdrop value is unambiguous. The ::cue(b/i/u/c) rules
  // carry the same colour/backdrop/edge: styles.css recolours
  // <b> gold and <i> blue, and a surviving inner span would
  // otherwise ignore the Colour/Backdrop/Outline picks.
  const paint = `color:${color};background-color:${bg};text-shadow:${edge};`;
  return `#video::cue{font-size:${size};${paint}` +
    `font-family:var(--app-font,"DM Sans"),"Segoe UI","Nirmala UI","Noto Sans Bengali","Hind Siliguri","Noto Sans Devanagari",system-ui,sans-serif;` +
    `font-weight:600;line-height:1.35;}` +
    // Inner spans: colour/edge follow the pick, backdrop stays
    // transparent — the root cue already paints the box, and a
    // second translucent layer showed as a darker patch (harness).
    `#video::cue(b),#video::cue(i),#video::cue(u),#video::cue(c){color:${color};background-color:transparent;text-shadow:${edge};}` +
    `#player-root.mini #video::cue{font-size:12px;}`;
}

/* ------------------------------ glyphs (AniFam player.js) ------------------------------ */

/* Player glyphs are the RVX (YouTube Android) vectors from icons.js:
   aspect ratio (RVX video-scale fit), mini player, picture-in-picture,
   cinema (play in a screen), Up next (queue lines) and captions.
   CC and cinema keep their on/off signature: off = the white RVX glyph,
   on = the same glyph reversed out on a white badge — the same read as
   the old filled-white states, without any hand-drawn path. */
const rvxOn = (name, s) =>
  `<span class="rvx-on" style="display:inline-flex;align-items:center;justify-content:center;background:#fff;color:#111;border-radius:4px;line-height:0">${icon(name, s)}</span>`;
const ASPECT_SVG = (s) => icon("aspect", s);
const MINI_SVG = (s) => icon("mini", s);
const PIP_SVG = (s) => icon("pip", s);
const CINEMA_SVG = (s, on) => (on ? rvxOn("cinema", s) : icon("cinema", s));
const UPNEXT_SVG = (s) => icon("upnext", s);
const CC_SVG = (on) => (on ? rvxOn("subtitles", 20) : icon("subtitles", 20));

/* ------------------------------ prefs ------------------------------ */

const PREFS_KEY = "youtube.player.prefs";
function prefs() {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { return {}; }
}
function savePrefs(patch) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs(), ...patch })); } catch { /* ignore */ }
}

/** Playback diagnostics (the truth line under Quality: decoded
 *  size, codec, bitrate, dropped frames) is opt-in: hidden unless
 *  Settings > Playback turned it on. Default off. */
export function playbackDiagnosticsEnabled(source) {
  return source?.playbackDiagnostics === true;
}

/* ------------------------------ singleton ------------------------------ */

let P = null; // built DOM refs + session, lazily on first use

/* ------------------------- single audio source -------------------------
   Watch/mini/PiP (this module) and the Shorts player are separate
   <video>/<audio> elements, so nothing stopped both sounding at
   once: leaving watch for Shorts dropped the session into the mini
   card still playing under the Short. One owner at a time: whoever
   starts sounding claims audio, the other side pauses. Hover
   previews are always muted and never claim. */
export const AUDIO_OWNER_EVENT = "yt:audio-owner";
export function claimAudio(owner) {
  try {
    window.dispatchEvent(new CustomEvent(AUDIO_OWNER_EVENT, { detail: { owner } }));
  } catch { /* node test harness */ }
}
/** Pauses the watch/mini session (video + separate audio element,
 *  PiP window included) without closing it: the mini card stays,
 *  position and queue intact, for a later manual resume — which
 *  claims audio back and pauses Shorts. Returns true if it had
 *  been playing. No-op before the player was ever built. */
export function pauseSessionAudio() {
  if (!P?.session) return false;
  const wasPlaying = !P.video.paused || P.pipOut;
  if (P.pipOut) {
    // PiP owns playback in its own window; closing it normally
    // resumes here, so flag the return as suspended (wirePipEvents).
    P._pipSuspended = true;
    P._pipReturnTo = null;
    P._pipReturnRequested = false;
    P._autoPipFrom = null;
    P.pipOut = false;
    P.root.classList.remove("pip-out");
    window.desktop?.pipClose?.().catch(() => {});
  }
  P.video.pause();
  P.engine?.audioEl?.pause?.();
  return wasPlaying;
}

function el(tag, attrs = {}, ...children) {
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
}
const $ = (id) => document.getElementById(id);

function build() {
  if (P) return P;
  const root = $("player-root");
  const video = $("video");
  const shell = root.querySelector(".player-shell");
  const p = {
    root, video, shell,
    session: null, engine: null, mini: false, pipOut: false,
    menuOpen: false, openSelect: null, keysOpen: false, subStyleOpen: false, skipOpen: false,
    menuView: "main", locked: false, sleepTimer: null, sleepDeadline: 0, sleepAtEnd: false,
    aspect: ASPECTS.some((a) => a[0] === prefs().aspect) ? prefs().aspect : "fit",
    // Cinema is a desktop windowed layout; the APK (Android) has no
    // cinema mode at all, even if an old preference was saved.
    cinema: !isAndroid() && prefs().cinema === true,
    speed: normalizeSpeed(prefs().speed),
    seekPreview: prefs().seekPreview !== false,
    autoPip: prefs().autoPip !== false,
    playbackDiagnostics: playbackDiagnosticsEnabled(prefs()),
    mutedCats: Array.isArray(prefs().sbMuted) ? prefs().sbMuted : [],
    subStyle: { size: "m", color: "white", edge: "shadow", bg: "soft", ...(prefs().subStyle || {}) },
    subPos: Number.isFinite(prefs().subPos) ? prefs().subPos : 84,
    captionsOn: prefs().captionsOn === true,
    captionIndex: -1, captionLang: prefs().captionLang || "",
    countdown: null, scrubbing: false, hasPlayed: false,
    rvx: getRvx(), _heldSpeed: false, _holdSpeedPrev: null, _suppressClick: false, _swipeAt: 0,
    _forcedEnded: false, _endedHandled: false,
    _idle: null, _lastWake: 0, _overChrome: false, _toastTimer: null,
    _spinnerTimer: null,
    _previewVideo: null, _previewAt: 0,
  };
  P = p;

  // Cast is left out: the Rust cast sender takes one media URL, and a
  // dash_pair stream's audio is a separate file it cannot carry, so a
  // cast button would play silent video on most titles.
  $("p-cast")?.remove();
  $("p-party")?.remove();

  $("p-win-min").innerHTML = icon("winMin", 12);
  $("p-win-max").innerHTML = icon("winMax", 11);
  $("p-win-close").innerHTML = icon("close", 12);
  $("p-win-min").onclick = () => window.desktop?.windowMinimize?.();
  $("p-win-max").onclick = async () => {
    const max = await window.desktop?.windowMaximize?.().catch(() => undefined);
    if (typeof max === "boolean") root.classList.toggle("win-max", max);
  };
  $("p-win-close").onclick = () => window.desktop?.windowClose?.();
  $("p-back").innerHTML = icon(isAndroid() ? "chevronDown" : "chevronLeft", 18);
  $("p-play").innerHTML = icon("play", 17);
  $("p-back10").innerHTML = icon("rewind10", 22);
  $("p-fwd10").innerHTML = icon("forward10", 22);
  $("p-prev").innerHTML = icon("prev", 18);
  $("p-prev").title = "Previous video (P)";
  $("p-next").innerHTML = icon("next", 18);
  $("p-next").title = "Next video (N)";
  $("p-mute").innerHTML = icon("volume", 18);
  $("p-dl").innerHTML = icon("download", 18);
  $("p-dl").title = "Download this video";
  $("p-settings").innerHTML = icon("gear", 18);
  $("p-subs").innerHTML = CC_SVG(false);
  $("p-full").innerHTML = icon("fullscreen", 18);

  // Desktop aspect button (icon + cycle + toast). On Android it
  // only shows in fullscreen, left of the exit-fullscreen button,
  // cycling Fit / Stretch / Crop.
  p.aspectBtn = el("button", { id: "p-aspect", class: "pbtn", type: "button", title: "Aspect ratio (A)", "aria-label": "Aspect ratio", html: ASPECT_SVG(18),
    onclick: () => cycleAspect(1, isAndroid() ? ["fit", "stretch", "crop"] : null) });
  p.miniBtn = el("button", { id: "p-mini", class: "pbtn", type: "button", title: "Mini player", "aria-label": "Mini player", html: MINI_SVG(18), onclick: () => enterMini() });
  p.pipBtn = el("button", { id: "p-pip", class: "pbtn", type: "button", title: "Picture-in-picture — always on top (I)", "aria-label": "Picture in picture", html: PIP_SVG(18), onclick: () => togglePip() });
  // Intent prewarm: pointer/focus reaching the PiP button warms the
  // hidden PiP window so the click reuses it; no hover, no second
  // renderer held in RAM for the whole session.
  const pipIntent = () => {
    if (p._pipPrewarmed) return;
    p._pipPrewarmed = true;
    window.desktop?.pipPrewarm?.().catch(() => {});
  };
  p.pipBtn.addEventListener("pointerenter", pipIntent);
  p.pipBtn.addEventListener("focus", pipIntent);
  // Cinema (YouTube theatre): wide player, Up next below it. Icon
  // only, same round button as the rest of the bar; the tooltip
  // names the view it switches to (Cinema / Default view, T).
  p.cinemaBtn = el("button", { id: "p-cinema", class: "pbtn", type: "button", "aria-label": "Cinema mode", "aria-pressed": "false", html: CINEMA_SVG(18, false), onclick: () => toggleCinema() });
  $("p-full").before(p.cinemaBtn, p.miniBtn, p.pipBtn);
  // The APK has no cinema mode: drop the button from the DOM on Android
  // (the phone layout is always the single-column watch page).
  if (isAndroid()) p.cinemaBtn.remove();
  paintCinema();

  // Top cluster: aspect + CC + settings at the right end of row 2
  // (AniFam order minus Cast, see above). Aspect sits up here with
  // the other occasional controls; download stays in the bottom bar.
  p.incognitoPill = el("span", { id: "p-incognito", class: "p-incognito-pill", hidden: !isIncognito(), title: "Incognito is on: history and resume positions are not recorded" }, "Incognito");
  onIncognitoChange((on) => { p.incognitoPill.hidden = !on; });
  p.topActions = el("div", { id: "p-top-actions", class: "player-top-actions" });
  if (isAndroid()) {
    // Fullscreen only (CSS), immediately left of exit fullscreen.
    $("p-full").before(p.aspectBtn);
    p.topActions.append(p.incognitoPill, $("p-subs"), $("p-settings"));
  } else {
    p.topActions.append(p.incognitoPill, p.aspectBtn, $("p-subs"), $("p-settings"));
  }
  root.querySelector(".player-sub").append(p.topActions);
  // Fullscreen stays clean: nothing below the seekbar (no action
  // row, no "More videos"); the seekbar sits a little above the
  // bottom edge and exit fullscreen stays just above it at the
  // right, on the time row (styles-android.css).
  // Loading stage + next card + mini bar/up-next.
  p.spinner = $("p-spinner");
  p._spinnerHome = p.spinner.nextElementSibling;
  p.loadPoster = el("div", { class: "p-load-poster", "aria-hidden": "true" });
  p.loadArtInitial = el("span", { class: "p-load-art-initial" }, "Y");
  p.loadArtImg = el("img", { class: "p-load-art-img", alt: "", "aria-hidden": "true", decoding: "async", draggable: "false" });
  p.loadArt = el("div", { class: "p-load-art", "aria-hidden": "true" },
    el("div", { class: "p-load-art-fallback" }, p.loadArtInitial, el("i", {})), p.loadArtImg);
  p.loadArtImg.addEventListener("load", () => p.loadArt.classList.add("has-art"));
  p.loadArtImg.addEventListener("error", () => p.loadArt.classList.remove("has-art"));
  p.loadStage = el("div", { class: "p-load-stage", role: "status" }, "Loading video…");
  p.loadStatus = el("div", { class: "p-load-status" }, p.loadStage);
  p.loadBackBtn = el("button", { id: "p-load-back", class: "p-back p-load-back", type: "button", title: "Back (Esc)", "aria-label": "Back", html: icon(isAndroid() ? "chevronDown" : "chevronLeft", 18) });
  p.loadEl = el("div", { class: "p-loading", hidden: true }, p.loadPoster, p.loadBackBtn,
    el("div", { class: "p-load-card" }, p.loadArt, p.loadStatus));
  video.after(p.loadEl);
  // Vertex Settings: in-player dim overlay (brightness) sits between the
  // video and the loading/chrome layers.
  p.dim = el("div", { class: "p-dim", "aria-hidden": "true" });
  p.loadEl.after(p.dim);
  // Ambient mode (Android popup, default off): blurred poster glow
  // in the letterbox area. Layer exists only as an empty div until
  // switched on, so off costs nothing (lag rule).
  p.ambientEl = el("div", { class: "p-ambient-glow", "aria-hidden": "true", hidden: true });
  shell.prepend(p.ambientEl);
  // Lock screen: full-shell touch lock with one unlock button.
  p.lockBtn = el("button", { class: "p-lock-btn", type: "button", "aria-label": "Unlock screen",
    html: icon("lock", 26), onclick: () => setScreenLock(false) });
  p.lockEl = el("div", { class: "p-lock-overlay", hidden: true },
    p.lockBtn, el("span", { class: "p-lock-label" }, "Screen locked — tap to unlock"));
  shell.append(p.lockEl);

  p.nextTitleEl = el("div", { class: "p-next-title" });
  p.nextCountEl = el("div", { class: "p-next-count", "aria-live": "polite" });
  p.nextBarEl = el("i", {});
  p.nextCard = el("div", { id: "p-next-card", class: "p-next-card", role: "alertdialog", "aria-label": "Up next", hidden: true },
    el("div", { class: "p-next-kicker" }, "Up next"), p.nextTitleEl, p.nextCountEl,
    el("div", { class: "p-next-bar", "aria-hidden": "true" }, p.nextBarEl),
    el("div", { class: "p-next-btns" },
      el("button", { class: "p-next-btn", type: "button", onclick: () => cancelAutoNext() }, "Cancel"),
      el("button", { class: "p-next-btn primary", type: "button", onclick: () => advanceAutoNext() }, "Play now")));
  shell.append(p.nextCard);
  // Ended overlay: one clean Replay button over the finished frame.
  // Shows whenever the video has ended (countdown or not); any play
  // or seek away hides it again (paintPlay).
  p.replayBtn = el("button", { id: "p-replay", class: "p-replay", type: "button",
    title: "Replay (Space)", "aria-label": "Replay video", hidden: true,
    onclick: () => replay() },
    el("span", { class: "p-replay-icon", html: icon("rewind10", 30) }),
    el("span", { class: "p-replay-label" }, "Replay"));
  shell.append(p.replayBtn);

  p.miniPlayBtn = el("button", { id: "p-mini-play", class: "pbtn", type: "button", title: "Play/Pause (Space)", "aria-label": "Play or pause", html: icon("play", 17), onclick: () => togglePlay() });
  p.miniTitleEl = el("span", { id: "p-mini-title", class: "p-mini-title" });
  p.miniBar = el("div", { id: "p-mini-bar", class: "p-mini-bar", title: "Drag to move", hidden: true },
    p.miniPlayBtn, p.miniTitleEl,
    el("button", { id: "p-mini-upnext", class: "pbtn", type: "button", title: "Up next", "aria-label": "Up next", html: UPNEXT_SVG(17), onclick: () => toggleMiniUpNext() }),
    el("button", { id: "p-mini-pip", class: "pbtn", type: "button", title: "Picture-in-picture — always on top (I)", "aria-label": "Picture in picture", html: PIP_SVG(17), onclick: () => togglePip() }),
    el("button", { id: "p-mini-restore", class: "pbtn", type: "button", title: "Back to player", "aria-label": "Back to full player", html: icon("fullscreen", 18), onclick: () => exitMini() }),
    el("button", { id: "p-mini-close", class: "pbtn", type: "button", title: "Close player (Esc)", "aria-label": "Close player", html: icon("close", 16), onclick: () => closeSession() }));
  shell.append(p.miniBar);
  p.miniUpNextEl = el("div", { id: "p-mini-upnext-list", class: "p-mini-upnext", hidden: true });
  shell.append(p.miniUpNextEl);
  p.hud = el("div", { class: "p-gesture-hud", "aria-hidden": "true", hidden: true });
  shell.append(p.hud);
  wireMiniDrag();
  wireMiniSwipe();

  // Hover tooltips on every player button: name + shortcut key
  // box when the button has one, name only when it does not.
  const TIPS = {
    "p-back": ["Back", "Esc"], "p-load-back": ["Back", "Esc"],
    "p-play": ["Play/Pause", "Space"],
    "p-back10": ["Back 10 seconds", "←"], "p-fwd10": ["Forward 10 seconds", "→"],
    "p-mute": ["Mute", "M"], "p-prev": ["Previous video", "P"],
    "p-next": ["Next video", "N"], "p-subs": ["Subtitles", "C"],
    "p-dl": ["Download"], "p-settings": ["Playback settings"],
    "p-full": ["Fullscreen", "F"], "p-aspect": ["Aspect ratio", "A"],
    "p-mini": ["Mini player"], "p-pip": ["Picture-in-picture", "I"],
    "p-mini-play": ["Play/Pause", "Space"], "p-mini-upnext": ["Up next"],
    "p-mini-pip": ["Picture-in-picture", "I"],
    "p-mini-restore": ["Back to player", "F"],
    "p-mini-close": ["Close player", "Esc"], "p-replay": ["Replay", "Space"],
  };
  for (const [id, [name, key]] of Object.entries(TIPS)) setTip($(id), name, key);
  paintCinema();
  wireTooltips(root, shell);

  p.skipBtn = $("p-skip");
  p.skipLabel = el("span", {}, "Skip segment");
  p.skipBtn.replaceChildren(el("span", { html: icon("next", 16) }), p.skipLabel);
  p.skipBtn.onclick = () => {
    const to = Number(p.skipBtn.dataset.to);
    if (Number.isFinite(to)) seekTo(to + 0.01);
    p.skipBtn.hidden = true;
  };

  p.cueStyle = document.createElement("style");
  document.head.append(p.cueStyle);
  // DOM cue overlay: native ::cue paint did not follow the Subtitle
  // style picks on Shihab's PC (S + green still rendered huge white
  // default cues in WebView2, v1.3.10 screenshot) while the same CSS
  // worked in desktop Chromium. The track now runs mode="hidden"
  // for timing only and this overlay paints every control itself —
  // size/colour/outline/backdrop/position cannot be overridden by
  // the VTT's embedded STYLE or the engine's cue defaults.
  p.cueOverlay = el("div", { class: "p-cue-overlay", "aria-hidden": "true", hidden: true },
    el("span", { class: "p-cue-text" }));
  p.cueText = p.cueOverlay.firstChild;
  shell.append(p.cueOverlay);
  paintCueStyle();
  // Cue size follows the PLAYER (shell) height: re-measure on every
  // player resize (watch <-> fullscreen <-> mini), never the
  // viewport and never the root (fixed inset:0 before slotting, so
  // its height was the whole window — S rendered at window scale).
  if (typeof ResizeObserver !== "undefined" && !p._cueResizeObs) {
    p._cueResizeObs = new ResizeObserver(() => paintCueStyle());
    p._cueResizeObs.observe(shell);
  }
  paintAspect();

  // Volume / mute persisted (AniFam prefs shape, YouTube key).
  const saved = prefs();
  if (typeof saved.volume === "number") {
    video.volume = Math.max(0, Math.min(1, saved.volume));
    $("p-vol").value = Math.round(video.volume * 100);
  }
  video.muted = !!saved.muted;
  paintMute();
  preservePitch(video); video.playbackRate = p.speed;

  wireChrome();
  wirePipEvents();
  wireAndroidBackground();
  wireWindowMinimize();
  applyRvxPlayer();
  window.addEventListener(RVX_EVENT, () => {
    applyRvxPlayer();
    if (p.menuOpen && p.session) paintMenu();
  });
  window.addEventListener("yt:player-prefs", () => {
    const pr = prefs();
    p.seekPreview = pr.seekPreview !== false;
    p.autoPip = pr.autoPip !== false;
    p.playbackDiagnostics = playbackDiagnosticsEnabled(pr);
    if (Array.isArray(pr.sbMuted)) p.mutedCats = pr.sbMuted.filter((c) => typeof c === "string");
    if (!p.seekPreview) stopPreview();
    // Settings -> Player (features 3 + 10): default speed / aspect /
    // subtitle style apply to the video on screen at once, not only
    // to the next one. Values were validated by yt-player-prefs.js;
    // re-check here so a hand-edited store cannot break the player.
    if (normalizeSpeed(pr.speed) !== p.speed) {
      p.speed = normalizeSpeed(pr.speed);
      p.engine?.setSpeed?.(p.speed);
      preservePitch(p.video); preservePitch(p.video); p.video.playbackRate = p.speed;
    }
    if (ASPECTS.some((a) => a[0] === pr.aspect) && pr.aspect !== p.aspect) {
      p.aspect = pr.aspect;
      paintAspect();
    }
    if (pr.subStyle && typeof pr.subStyle === "object") {
      p.subStyle = { size: "m", color: "white", edge: "shadow", bg: "soft", ...pr.subStyle };
      paintCueStyle();
    }
    if (Number.isFinite(pr.subPos) && pr.subPos !== p.subPos) {
      p.subPos = Math.max(8, Math.min(92, Math.round(pr.subPos)));
      paintCueStyle();
    }
    if (p.menuOpen && p.session) paintMenu();
  });
  wireGamepad();
  return p;
}

/* ------------------------------ wiring ------------------------------ */

function wireChrome() {
  const p = P, v = p.video, root = p.root;
  const back = () => sessionBack();
  $("p-back").addEventListener("pointerdown", (e) => { e.stopPropagation(); back(); });
  $("p-back").onclick = back;
  p.loadBackBtn.addEventListener("pointerdown", (e) => { e.stopPropagation(); back(); });
  p.loadBackBtn.onclick = back;
  $("p-play").onclick = () => togglePlay();
  $("p-back10").onclick = () => nudge(-10);
  $("p-fwd10").onclick = () => nudge(10);
  $("p-prev").onclick = () => stepQueue(-1);
  $("p-next").onclick = () => stepQueue(1);
  $("p-dl").onclick = () => p.session?.onDownload?.();
  $("p-full").onclick = () => toggleFullscreen();
  $("p-settings").onclick = () => (p.menuOpen ? closeMenu() : openMenu());
  $("p-subs").onclick = () => toggleCaptions();
  $("p-mute").onclick = () => {
    v.muted = !v.muted;
    paintMute();
    savePrefs({ muted: v.muted });
  };
  $("p-vol").addEventListener("input", (e) => {
    v.volume = e.target.value / 100;
    v.muted = v.volume === 0;
    paintMute();
    savePrefs({ volume: v.volume, muted: v.muted });
  });

  v.addEventListener("play", () => { claimAudio("watch"); if (p.countdown) dismissCountdown(); if ((v.currentTime || 0) < (v.duration || Infinity) - 2) { p._forcedEnded = false; p._endedHandled = false; } paintPlay(); wake(); });
  window.addEventListener(AUDIO_OWNER_EVENT, (e) => {
    if (e.detail?.owner && e.detail.owner !== "watch") pauseSessionAudio();
  });
  v.addEventListener("pause", () => { paintPlay(); wake(true); });
  v.addEventListener("waiting", () => { if (!checkPlaybackEnd(true)) spinnerArm(); });
  v.addEventListener("playing", () => { p.hasPlayed = true; p.playbackFailed = false; spinnerHide(); shellSwitching(false); });
  v.addEventListener("canplay", () => { p.hasPlayed = true; spinnerHide(); shellSwitching(false); clearSwitchPoster(); });
  v.addEventListener("loadedmetadata", () => { $("p-dur").textContent = formatDuration(v.duration); paintMarks(); paintTime(); });
  v.addEventListener("timeupdate", () => { paintTime(); updateSkipPill(); renderCues(); checkPlaybackEnd(false); });
  v.addEventListener("progress", () => paintBuffer());
  v.addEventListener("seeked", () => { if ((v.currentTime || 0) < (v.duration || Infinity) - 2) { p._forcedEnded = false; p._endedHandled = false; } paintTime(); paintPlay(); renderCues(); });
  v.addEventListener("ratechange", () => { p.speed = v.playbackRate; });
  v.addEventListener("ended", () => onEnded());
  v.addEventListener("volumechange", () => paintMute());

  // AniFam picture click: one click drops every control, the next
  // brings them back; it never pauses (Space / play button only).
  // Double-click still means fullscreen, so a single click waits
  // CLICK_MS to find out. Mini: click is play/pause, double-click
  // restores — AniFam's mini scope, unchanged.
  let clickTimer = null;
  v.addEventListener("click", () => {
    if (p._suppressClick) { p._suppressClick = false; return; }
    if (p.mini) { togglePlay(); return; }
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => {
      const action = pictureClickAction({
        mini: p.mini,
        ended: v.ended || p._forcedEnded,
        chromeHidden: root.classList.contains("idle") || root.classList.contains("chrome-hidden"),
      });
      if (action === "replay") replay();
      else if (action === "show-chrome") wake(true);
      else if (action === "hide-chrome") hideChrome();
    }, CLICK_MS);
  });
  v.addEventListener("dblclick", () => {
    clearTimeout(clickTimer);
    if (p.mini) { if (getRvx().miniDoubleTapExpand) exitMini(); }
    else toggleFullscreen();
  });
  v.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (p.mini) return;
    if (p.menuOpen) closeMenu();
    const clean = root.classList.toggle("clean");
    if (!clean) wake(true);
  });

  // Seekbar: the invisible range input is the scrub surface (AniFam).
  const track = $("p-track"), seek = $("p-seek"), tip = $("p-tip");
  track.addEventListener("mousemove", (e) => { if (!p.scrubbing) paintTip(e.clientX); }, { passive: true });
  track.addEventListener("mouseleave", () => { tip.classList.remove("on"); stopPreview(); }, { passive: true });
  seek.addEventListener("pointerdown", () => { p.scrubbing = true; track.classList.add("drag"); }, { passive: true });
  seek.addEventListener("input", () => {
    const t = (seek.value / 1000) * (v.duration || 0);
    paintSeek(t);
    paintTipAt(t);
  });
  const endScrub = () => {
    if (!p.scrubbing) return;
    p.scrubbing = false;
    track.classList.remove("drag");
    // Scrubbing after the end means "stay here": the auto-next
    // countdown must not fire over the position just chosen.
    if (p.countdown) cancelAutoNext();
    seekTo((seek.value / 1000) * (v.duration || 0));
    paintPlay();
  };
  seek.addEventListener("change", endScrub);
  seek.addEventListener("pointerup", endScrub);
  seek.addEventListener("pointercancel", endScrub);

  // Menu dismissal: first click outside only closes the sheet.
  root.addEventListener("click", (e) => {
    if (!p.menuOpen) return;
    if ($("p-menu").contains(e.target)) return;
    if (e.target.closest?.("#p-settings, #p-subs, #p-aspect, #p-cinema")) return;
    e.stopPropagation();
    e.preventDefault();
    closeMenu();
  }, true);
  document.addEventListener("pointerdown", (e) => {
    if (!p.menuOpen || root.hidden || p.mini) return;
    if (root.contains(e.target)) return;
    closeMenu();
  }, true);

  // Hidden-chrome tap guard (see hiddenChromeTapBlocked): capture
  // phase, so it runs before any button's own pointerdown/click.
  // A blocked tap only wakes the chrome; it never fires the control.
  const guardHiddenTap = (e) => {
    const t = e.target;
    const blocked = hiddenChromeTapBlocked({
      idle: root.classList.contains("idle"),
      chromeHidden: root.classList.contains("chrome-hidden"),
      fullscreen: !!document.fullscreenElement,
      mini: p.mini,
      menuOpen: p.menuOpen,
      control: !!t.closest?.("button, input, select, textarea, a, [role='button'], .seek-track, .player-top, .player-sub, .player-bottom"),
      back: !!t.closest?.(".p-back"),
      skip: !!t.closest?.("#p-skip"),
      alwaysVisible: !!t.closest?.(".p-lock-overlay, .p-replay, .p-next-card, .p-loading"),
    });
    if (!blocked) return;
    e.preventDefault();
    e.stopPropagation();
    wake(true);
  };
  root.addEventListener("pointerdown", guardHiddenTap, true);
  root.addEventListener("click", guardHiddenTap, true);

  // A touch tap synthesizes compat mouse events; that mousemove
  // must not wake chrome before the click decides show vs hide,
  // or a tap on hidden chrome would wake then immediately re-hide.
  let lastTouchAt = 0;
  root.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "touch" || e.pointerType === "pen") lastTouchAt = Date.now();
  }, true);
  let lastMoveTarget = null;
  root.addEventListener("mousemove", (e) => {
    if (Date.now() - lastTouchAt < 700) return;
    if (e.target !== lastMoveTarget) {
      lastMoveTarget = e.target;
      p._overChrome = !!e.target.closest?.(".player-top, .player-sub, .player-bottom, #p-menu, #p-skip, .p-next-card");
    }
    wake();
  }, { passive: true });
  root.addEventListener("click", (e) => { if (e.target !== v) wake(); });

  document.addEventListener("keydown", onKey, true);
  document.addEventListener("fullscreenchange", () => {
    syncOrientation(!!document.fullscreenElement);
    paintFullscreen();
    if (!document.fullscreenElement && !root.hidden && p._wasFullscreen && !p._leavingFullscreen) {
      toast("Press Esc again to go back");
    }
    if (!document.fullscreenElement) { p._wasFullscreen = false; p._leavingFullscreen = false; }
  });
  wireRvxGestures(p);
}

function onKey(e) {
  const p = P;
  if (!p || p.root.hidden || !p.session) return;
  if (p.pipOut) {
    if (!e.ctrlKey && !e.metaKey && !e.altKey && !isField(e.target)) {
      // I returns PiP to the mini card; F is fullscreen/expand, so
      // it returns to the watch page (same as PiP's expand button).
      if (e.code === "KeyI") { e.preventDefault(); requestPipReturn("mini"); }
      else if (e.code === "KeyF") { e.preventDefault(); requestPipReturn("watch"); }
    }
    return;
  }
  if (!document.getElementById("modal-root").hidden) return;
  // A shell layer (settings sheet, anchored menu, save picker) sits
  // over the player: Esc closes that layer (yt-app), and player
  // keys must not act behind it. The player menu is not a layer.
  if (layerCount() > 0) return;
  if (e.defaultPrevented) return;
  if (e.code === "Escape" && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const t = e.target;
    if (t && (t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable ||
      (t.tagName === "INPUT" && t.type !== "range"))) return;
    if (p.menuOpen) { closeMenu(); e.preventDefault(); }
    else if (p.countdown) { cancelAutoNext(); e.preventDefault(); }
    else if (p.mini) { exitMini(); e.preventDefault(); }
    else if (document.fullscreenElement) return; // browser exits fullscreen first
    else { sessionBack(); e.preventDefault(); }
    return;
  }
  if (p.countdown && countdownKeyAction(e.code) &&
      !e.ctrlKey && !e.metaKey && !e.altKey && !p.nextCard.contains(e.target) && !isField(e.target)) {
    e.preventDefault();
    if (countdownKeyAction(e.code) === "advance") advanceAutoNext();
    else replay();
    return;
  }
  if (isField(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
  switch (e.code) {
    case "Space": case "KeyK": e.preventDefault(); togglePlay(); break;
    case "ArrowRight": case "KeyL": e.preventDefault(); nudge(10); break;
    case "ArrowLeft": case "KeyJ": e.preventDefault(); nudge(-10); break;
    case "ArrowUp": e.preventDefault(); volumeBy(0.05); break;
    case "ArrowDown": e.preventDefault(); volumeBy(-0.05); break;
    case "KeyM": p.video.muted = !p.video.muted; paintMute(); savePrefs({ muted: p.video.muted }); break;
    case "KeyC": toggleCaptions(); break;
    case "KeyA": cycleAspect(e.shiftKey ? -1 : 1); break;
    case "Equal": case "NumpadAdd": e.preventDefault(); setSpeed(nextSpeed(p.speed, 1), true); break;
    case "Minus": case "NumpadSubtract": e.preventDefault(); setSpeed(nextSpeed(p.speed, -1), true); break;
    case "KeyN": stepQueue(1); break;
    case "KeyP": stepQueue(-1); break;
    case "KeyF": if (p.mini) exitMini(); else toggleFullscreen(); break;
    case "KeyT": toggleCinema(); break;
    case "KeyI": togglePip(); break;
  }
}
function isField(t) {
  // Range inputs (seekbar #p-seek, volume #p-vol) keep focus after
  // a click; they are player controls, not text fields — treating
  // them as fields killed Space/arrows/J/L until clicking away.
  if (t && t.tagName === "INPUT" && t.type === "range") return false;
  return t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable);
}

/* ------------------------------ transport ------------------------------ */

function togglePlay() {
  const v = P.video;
  if (v.ended || P._forcedEnded) { replay(); return; }
  if (v.paused) v.play().catch(() => {});
  else v.pause();
}
/** Replay the finished video from 0, cleanly: the auto-next
 *  countdown is cancelled first (queue current restored), the
 *  engine seeks video AND separate audio together (a bare
 *  video.play() after ended leaves the audio element at the end
 *  fighting the sync loop), chrome wakes, no second stream. */
function replay() {
  const p = P;
  if (!p?.video) return;
  if (p.countdown) cancelAutoNext();
  p._forcedEnded = false;
  p._endedHandled = false;
  seekTo(0);
  paintPlay();
  wake(true);
  p.video.play().catch(() => {});
}
function seekTo(t) {
  if (!Number.isFinite(t)) return;
  if (P.engine) P.engine.seekTo(t);
  else { try { P.video.currentTime = t; } catch { /* ignore */ } }
  paintSeek(t);
}
function nudge(delta) {
  const v = P.video;
  if (P.countdown) cancelAutoNext(); // seeking = staying on this video
  const target = Math.max(0, Math.min(v.duration || Infinity, (v.currentTime || 0) + delta));
  seekTo(target);
  paintPlay();
  // Fast-seek overlay (NewPipe): repeated double-taps accumulate —
  // +10s, +20s, +30s — with the landing time under the total.
  P._seekAcc = fastSeekAccumulate(P._seekAcc, delta, Date.now());
  const flash = delta < 0 ? $("p-flash-l") : $("p-flash-r");
  const other = delta < 0 ? $("p-flash-r") : $("p-flash-l");
  other.classList.remove("go");
  flash.innerHTML = "";
  const big = document.createElement("span");
  big.className = "p-flash-total";
  big.textContent = `${delta < 0 ? "−" : "+"}${P._seekAcc.total}s`;
  const small = document.createElement("span");
  small.className = "p-flash-target";
  small.textContent = formatDuration(target);
  flash.append(big, small);
  flash.classList.remove("go");
  void flash.offsetWidth;
  flash.classList.add("go");
}
function volumeBy(delta) {
  const v = P.video;
  v.volume = Math.max(0, Math.min(1, v.volume + delta));
  v.muted = v.volume === 0;
  $("p-vol").value = Math.round(v.volume * 100);
  paintMute();
  savePrefs({ volume: v.volume, muted: v.muted });
  toast(`Volume ${Math.round(v.volume * 100)}%`, 1200);
}
function setSpeed(rate, announce) {
  P.speed = normalizeSpeed(rate);
  P._silenceBoost = 0; // user's speed wins over a silence boost
  P._silenceState = { boosting: false, silentSince: 0, boostSince: 0 };
  if (P.engine) P.engine.setSpeed(P.speed);
  preservePitch(P.video); P.video.playbackRate = P.speed;
  savePrefs({ speed: P.speed });
  if (announce) toast(`Speed ${formatSpeed(P.speed)}`, 1200);
  if (P.menuOpen) paintMenu();
}
function toggleFullscreen() {
  const p = P;
  if (document.fullscreenElement) {
    p._leavingFullscreen = true;
    document.exitFullscreen().catch(() => {});
  } else {
    p._wasFullscreen = true;
    p.root.requestFullscreen?.().catch(() => {});
  }
}
function paintFullscreen() {
  P.root.classList.toggle("is-fullscreen", !!document.fullscreenElement);
  $("p-full").innerHTML = icon(document.fullscreenElement ? "exitFullscreen" : "fullscreen", 18);
  setTip($("p-full"), document.fullscreenElement ? "Exit fullscreen" : "Fullscreen", "F");
}
/* Android fullscreen turns the phone sideways (sensor landscape) like the
   YouTube app, and leaving fullscreen puts it back to portrait. The
   native OrientationPlugin (OrientationPlugin.kt, written by
   scripts/android-postinit.cjs) sets the Activity's requestedOrientation;
   screen.orientation.lock is the WebView fallback. Desktop is a no-op. */
function syncOrientation(fullscreen) {
  if (!isAndroid()) return;
  const want = fullscreen ? "landscape" : "portrait";
  try {
    const p = window.desktop?.setOrientation?.(want);
    if (p && p.catch) p.catch(() => {});
  } catch { /* ignore */ }
  try {
    if (fullscreen) {
      const p = screen.orientation?.lock?.("landscape");
      if (p && p.catch) p.catch(() => {});
    } else {
      screen.orientation?.unlock?.();
    }
  } catch { /* ignore */ }
}
/* Cinema mode (YouTube theatre): the watch page goes wide — player
   across the full page width, Up next below it. The layout itself
   is CSS (body.cinema .wp in styles-watch.css); this only flips
   the class, the button label, and the saved preference. */
function paintCinema() {
  const p = P;
  document.body.classList.toggle("cinema", !!p.cinema && !isAndroid());
  if (p.cinemaBtn) {
    setTip(p.cinemaBtn, p.cinema ? "Default view" : "Cinema mode", "T");
    p.cinemaBtn.setAttribute("aria-label", p.cinema ? "Default view" : "Cinema mode");
    p.cinemaBtn.setAttribute("aria-pressed", String(!!p.cinema));
    p.cinemaBtn.classList.toggle("on", !!p.cinema);
    p.cinemaBtn.innerHTML = CINEMA_SVG(18, !!p.cinema);
  }
}
function toggleCinema() {
  // Fullscreen hides the button; T must not flip the saved
  // windowed layout behind it either.
  if (document.fullscreenElement) return;
  // The APK (Android) has no cinema mode.
  if (isAndroid()) return;
  P.cinema = !P.cinema;
  savePrefs({ cinema: P.cinema });
  paintCinema();
  wake(true);
  toast(P.cinema ? "Cinema mode" : "Default view", 1200);
}
function paintPlay() {
  const ended = P.video.ended || P._forcedEnded;
  const paused = P.video.paused || ended;
  $("p-play").innerHTML = icon(paused ? "play" : "pause", 17);
  P.miniPlayBtn.innerHTML = icon(paused ? "play" : "pause", 17);
  P.root.classList.toggle("playing", !paused);
  // Ended overlay follows the element, not a flag: play, replay and
  // seek-away all clear `ended`, so the button can never stick.
  P.root.classList.toggle("ended", !!ended);
  if (P.replayBtn) P.replayBtn.hidden = !ended || P.mini;
}
function paintMute() {
  const v = P.video;
  $("p-mute").innerHTML = icon(v.muted || v.volume === 0 ? "volumeOff" : "volume", 18);
  if (document.activeElement !== $("p-vol")) $("p-vol").value = Math.round((v.muted ? 0 : v.volume) * 100);
}
function toast(msg, ms = 3200) {
  const t = $("p-toast");
  if (!String(msg).startsWith("Aspect ")) t.classList.remove("aspect");
  t.textContent = msg;
  t.classList.add("on");
  clearTimeout(P._toastTimer);
  P._toastTimer = setTimeout(() => t.classList.remove("on"), ms);
}
function wake(hold) {
  const p = P;
  p.root.classList.remove("idle", "chrome-hidden");
  p._lastWake = performance.now();
  if (p.mini || hold || p._overChrome || p.video.paused) {
    clearTimeout(p._idle);
    p._idle = null;
    return;
  }
  if (p._idle) return;
  const tick = () => {
    const remain = IDLE_MS - (performance.now() - p._lastWake);
    if (remain > 0) { p._idle = setTimeout(tick, remain); return; }
    p._idle = null;
    if (!p.video.paused && !p.menuOpen && !p._overChrome && !p.mini) p.root.classList.add("idle");
  };
  p._idle = setTimeout(tick, IDLE_MS);
}
/* AniFam _hideChrome: clear the idle timer and drop the chrome now.
   chrome-hidden rides along so a click-hide takes ALL chrome (top
   row, back chip, seekbar, buttons) — the idle timer alone keeps
   the back chip as the way out. Any wake (mouse move, click, pause)
   removes both classes. */
function hideChrome() {
  const p = P;
  clearTimeout(p._idle);
  p._idle = null;
  p.root.classList.add("idle", "chrome-hidden");
}
function shellSwitching(on) { P.shell.classList.toggle("switching", !!on); }
/** Poster behind a switching video: the old frame is hidden by
 *  .switching (styles.css) so it cannot flash as the new video,
 *  but a bare black shell read as a flicker on every mini switch.
 *  The new video's (small) poster paints under it until canplay. */
function switchPoster(session) {
  const thumb = bestThumbnail(session?.details?.thumbnails, 480) || session?.thumb || "";
  if (!thumb) return;
  P.shell.style.backgroundImage = `url("${String(thumb).replace(/"/g, "%22")}")`;
  P.shell.style.backgroundSize = "cover";
  P.shell.style.backgroundPosition = "center";
}
function clearSwitchPoster() {
  if (!P?.shell) return;
  P.shell.style.backgroundImage = "";
  P.shell.style.backgroundSize = "";
  P.shell.style.backgroundPosition = "";
}

/* ------------------------------ seekbar paint ------------------------------ */

function paintSeek(t) {
  const v = P.video, d = v.duration || 0;
  const frac = d > 0 ? Math.max(0, Math.min(1, t / d)) : 0;
  $("p-fill").style.width = `${frac * 100}%`;
  $("p-thumb").style.left = `${frac * 100}%`;
  if (!P.scrubbing) $("p-seek").value = Math.round(frac * 1000);
  $("p-cur").textContent = formatDuration(t);
}
function paintTime() {
  if (!P.scrubbing) paintSeek(P.video.currentTime || 0);
  paintBuffer();
}
function paintBuffer() {
  const v = P.video, d = v.duration || 0;
  let end = 0;
  try {
    for (let i = 0; i < v.buffered.length; i++) {
      if (v.buffered.start(i) <= (v.currentTime || 0) + 0.5) end = Math.max(end, v.buffered.end(i));
    }
  } catch { /* ignore */ }
  $("p-buffer").style.width = d > 0 ? `${Math.min(100, (end / d) * 100)}%` : "0%";
}
function paintMarks() {
  const d = P.video.duration;
  const segs = P.session?.sponsorSegments || [];
  $("p-marks").replaceChildren(...(Number.isFinite(d) && d > 0
    ? segs.map((seg) => el("span", {
        class: "p-mark",
        title: seg.category,
        style: `left:${Math.max(0, Math.min(1, seg.start / d)) * 100}%;width:${Math.max(0.4, (Math.min(1, seg.end / d) - Math.max(0, seg.start / d)) * 100)}%`,
      }))
    : []));
}
function paintTip(clientX) {
  const track = $("p-track"), rect = track.getBoundingClientRect();
  const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  paintTipAt(frac * (P.video.duration || 0), frac);
}
function paintTipAt(t, frac) {
  const tip = $("p-tip"), track = $("p-track");
  const d = P.video.duration || 0;
  const f = frac != null ? frac : d > 0 ? t / d : 0;
  tip.querySelector(".seek-tip-time").textContent = formatDuration(t);
  const w = track.clientWidth || 1;
  tip.style.left = `${Math.max(40, Math.min(w - 40, f * w))}px`;
  tip.classList.add("on");
  // Seekbar preview thumbnail (NewPipe): the storyboard sprite is
  // painted by the engine (yt-player paintTipExtras) from the
  // session storyboard — a small image, no stream cost. The
  // clone-frame fallback (second muted element on the same stream)
  // only runs on desktop without a storyboard: on Android it
  // competed with playback for bandwidth and fed the buffering.
  if (P.seekPreview && !P.mini && P.session && !P.session.storyboard && !isAndroid()) {
    previewFrame(t);
  }
}
function previewFrame(t) {
  const now = performance.now();
  if (now - P._previewAt < 160) return;
  P._previewAt = now;
  const frame = $("p-tip").querySelector(".seek-tip-frame");
  const src = P.video.currentSrc || P.video.src;
  if (!src || src.startsWith("blob:")) { frame.hidden = true; return; } // HLS blob: time only
  if (!P._previewVideo) {
    P._previewVideo = $("p-tip").querySelector(".seek-tip-video");
    P._previewVideo.addEventListener("error", () => { frame.hidden = true; });
    P._previewVideo.addEventListener("seeked", () => { frame.hidden = false; });
  }
  const pv = P._previewVideo;
  if (pv.getAttribute("src") !== src) { pv.src = src; pv.load(); }
  try { pv.currentTime = t; } catch { frame.hidden = true; }
}
function stopPreview() {
  const frame = $("p-tip")?.querySelector(".seek-tip-frame");
  if (frame) frame.hidden = true;
}

/* ------------------------------ aspect ------------------------------ */

function paintAspect() {
  const a = ASPECTS.find((x) => x[0] === P.aspect) || ASPECTS[0];
  P.root.dataset.aspect = a[0];
  if (a[2]) P.root.style.setProperty("--ar", String(a[2]));
  else P.root.style.removeProperty("--ar");
  if (P.aspectBtn) {
    setTip(P.aspectBtn, `Aspect ratio: ${a[1]}`, "A");
    P.aspectBtn.setAttribute("aria-label", `Aspect ratio ${a[1]}`);
  }
}
function cycleAspect(dir, keys = null) {
  if (keys?.length) {
    const at = keys.indexOf(P.aspect);
    P.aspect = at < 0 ? keys[0] : keys[(at + dir + keys.length) % keys.length];
  } else {
    P.aspect = nextAspect(P.aspect, dir);
  }
  savePrefs({ aspect: P.aspect });
  paintAspect();
  $("p-toast").classList.add("aspect");
  toast(`Aspect ${aspectLabel(P.aspect)}`, 1400);
}

/* ------------------------------ loading stage / spinner ------------------------------ */

function spinnerArm() {
  if (P.spinner.classList.contains("on") || P._spinnerTimer) return;
  P._spinnerTimer = setTimeout(() => {
    P._spinnerTimer = null;
    P.spinner.classList.add("on");
    if (!P.hasPlayed) loadStageShow("Buffering…");
  }, 400);
}
function spinnerShow() {
  clearTimeout(P._spinnerTimer);
  P._spinnerTimer = null;
  P.spinner.classList.add("on");
}
function spinnerHide() {
  clearTimeout(P._spinnerTimer);
  P._spinnerTimer = null;
  P.spinner.classList.remove("on");
  loadStageHide();
}
function loadStageShow(stage) {
  // AniFam loading card on every open/buffer: blurred poster
  // backdrop + sharp thumbnail card + spinner only, no caption
  // text below it (Shihab). Shown synchronously before attachPlayer is awaited
  // and hidden on canplay/playing, so it adds no playback delay.
  if (!stage) stage = "Loading video…";
  playbackErrorHide();
  const s = P.session;
  if (stage) P.loadStage.textContent = stage;
  const thumb = s?.thumb || "";
  P.loadPoster.style.backgroundImage = thumb ? `url("${thumb.replace(/"/g, "%22")}")` : "";
  const initial = (s?.details?.title || "").trim().match(/[\p{L}\p{N}]/u)?.[0];
  P.loadArtInitial.textContent = initial ? initial.toUpperCase() : "Y";
  if (thumb && P.loadArtImg.getAttribute("src") !== thumb) {
    P.loadArt.classList.remove("has-art");
    P.loadArtImg.src = thumb;
    if (P.loadArtImg.complete && P.loadArtImg.naturalWidth) P.loadArt.classList.add("has-art");
  }
  if (P.spinner.parentElement !== P.loadStatus) P.loadStatus.prepend(P.spinner);
  P.loadEl.hidden = false;
  P.root.classList.add("loading-stage");
}
/** Playback failed for good (auto re-resolve exhausted): keep the
 *  loading stage up with the reason and a Retry that re-resolves
 *  fresh streams, instead of a black player and a toast. */
function playbackErrorShow(message, retry) {
  loadStageShow(message || "Playback failed");
  P.loadEl.classList.add("load-error");
  P.spinner.classList.remove("on");
  let btn = P.loadStatus.querySelector(".p-load-retry");
  if (!btn) {
    btn = el("button", { class: "btn primary p-load-retry", type: "button" }, "Retry");
    P.loadStatus.append(btn);
  }
  btn.hidden = false;
  btn.onclick = () => { btn.hidden = true; retry?.(); };
}
function playbackErrorHide() {
  P.loadEl?.classList.remove("load-error");
  const btn = P.loadStatus?.querySelector(".p-load-retry");
  if (btn) btn.hidden = true;
}
function loadStageHide() {
  P.loadEl.hidden = true;
  P.root.classList.remove("loading-stage");
  if (P.spinner.parentElement === P.loadStatus) {
    if (P._spinnerHome) P._spinnerHome.before(P.spinner);
    else P.shell.append(P.spinner);
  }
}

/* ------------------------------ SponsorBlock pill ------------------------------ */

function updateSkipPill() {
  const segs = P.session?.sponsorSegments || [];
  const t = P.video.currentTime || 0;
  // Overlapping segments: offer the furthest manual end, and never
  // hide behind an enabled segment the engine is about to skip.
  const covering = segs.filter((s) => t >= s.start && t < s.end);
  const seg = covering
    .filter((s) => !state.sponsorBlock || !segmentEnabled(s, P.mutedCats))
    .reduce((a, s) => (!a || s.end > a.end ? s : a), null);
  // Auto-skip is the engine's job; the pill is the manual way through
  // a segment whose category is muted or SponsorBlock is off.
  const manual = seg;
  if (!manual) { P.skipBtn.hidden = true; return; }
  P.skipLabel.textContent = `Skip ${seg.category}`;
  P.skipBtn.dataset.to = String(seg.end);
  P.skipBtn.hidden = false;
}

/* ------------------------------ captions ------------------------------ */

function paintCueStyle() {
  if (!P?.cueStyle) return;
  const h = P.shell?.clientHeight || P.video?.clientHeight || 0;
  P.cueStyle.textContent = cueStyleCss(P.subStyle, h);
  const ov = P.cueOverlay;
  if (!ov) return;
  const st = P.subStyle || {};
  ov.dataset.color = SUB_COLORS.some((c) => c[0] === st.color) ? st.color : "white";
  ov.dataset.edge = SUB_EDGES.some((c) => c[0] === st.edge) ? st.edge : "shadow";
  ov.dataset.bg = SUB_BGS.some((c) => c[0] === st.bg) ? st.bg : "soft";
  const px = P.mini ? 12 : cueFontPx(st.size, h);
  if (px > 0) ov.style.setProperty("--cue-px", `${px}px`);
  ov.style.setProperty("--cue-top", `${Math.max(8, Math.min(92, P.subPos || 84))}%`);
}
/** Paints the active cue into the DOM overlay (hidden track). */
function renderCues() {
  const ov = P?.cueOverlay;
  if (!ov) return;
  const track = P.captionTrack?.track;
  const on = P.captionsOn && P.captionIndex >= 0 && track && track.mode !== "disabled";
  const lines = on ? cueLines([...(track.activeCues || [])].map((c) => c.text)) : [];
  const text = lines.join("\n");
  if (P._cueText === text) return;
  P._cueText = text;
  P.cueText.textContent = text;
  ov.hidden = !text;
}
/** One cue's placement, mirroring liftCues' baked-in settings:
 *  bottom anchored at `pos`% of player height, centred, 84% wide.
 *  Applied to live cues so Position moves the on-screen cue at
 *  once — and still works when the VTT fetch failed and the track
 *  loaded direct from YouTube with its own bottom-left placement
 *  (liftCues never ran on that path). */
export function placeCue(cue, pos) {
  if (!cue) return false;
  try {
    cue.snapToLines = false;
    cue.line = Math.max(8, Math.min(92, Math.round(Number(pos) || 84)));
    cue.lineAlign = "end";
    cue.position = 50;
    cue.positionAlign = "center";
    cue.align = "center";
    cue.size = 84;
    return true;
  } catch { return false; /* read-only cue in some engines */ }
}
function applySubPosToCues() {
  let placed = 0;
  for (const track of P.video?.textTracks || []) {
    if (track.mode === "disabled" || !track.cues) continue;
    for (const cue of track.cues) if (placeCue(cue, P.subPos)) placed++;
  }
  return placed;
}
function paintCc() {
  const has = !!P.session?.subtitles?.length;
  const on = has && P.captionsOn && P.captionIndex >= 0;
  $("p-subs").innerHTML = CC_SVG(on);
  $("p-subs").classList.toggle("on", on);
  $("p-subs").classList.toggle("unavailable", !has);
  $("p-subs").setAttribute("aria-pressed", String(on));
  $("p-subs").setAttribute("aria-disabled", String(!has));
  setTip($("p-subs"), has ? "Subtitles" : "No subtitles for this video", has ? "C" : "");
}
async function applyCaptions() {
  paintCueStyle(); // size re-measured against the live player height
  paintCc(); // CC button syncs with the toggle at once, not after fetch
  const subs = P.session?.subtitles || [];
  const gen = (P._captionGen = (P._captionGen || 0) + 1);
  if (!P.captionsOn || P.captionIndex < 0 || !subs[P.captionIndex]) {
    if (P.captionTrack?.track) P.captionTrack.track.mode = "disabled";
    P._captionKey = null;
    P._cueText = null;
    renderCues();
    paintCc();
    return;
  }
  const sub = subs[P.captionIndex];
  // Re-applying the same track must be a no-op: Chromium appends
  // cues when a <track> src changes, and removing the element does
  // not remove its TextTrack — either route duplicates cues on
  // screen (seen in the live-use harness). Only a real change
  // (video / language / position) builds a fresh element, with the
  // old track disabled first.
  const key = `${P.session.videoId}|${P.captionIndex}`;
  if (P._captionKey === key && P.captionTrack) {
    if (P.captionTrack.track) P.captionTrack.track.mode = "hidden";
    renderCues();
    paintCc();
    return;
  }
  let src = sub.url;
  try {
    const resp = await fetch(sub.url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const text = await resp.text();
    if (!/WEBVTT/.test(text.slice(0, 200))) throw new Error("not WebVTT");
    src = URL.createObjectURL(new Blob([liftCues(text, P.subPos)], { type: "text/vtt" }));
  } catch {
    // Direct track load as the fallback; if the caption host sends no
    // CORS headers the track simply never loads and we say so.
    src = sub.url;
  }
  if (gen !== P._captionGen) return; // superseded while fetching
  if (P.captionTrack?.track) P.captionTrack.track.mode = "disabled";
  P.captionTrack?.remove();
  const track = document.createElement("track");
  track.kind = "subtitles";
  track.label = sub.name || sub.languageCode || "Subtitles";
  track.srclang = sub.languageCode || "en";
  track.dataset.ytCc = "1";
  track.addEventListener("error", () => {
    toast("Subtitles could not be loaded for this video", 3600);
    if (P.captionTrack === track) {
      P.captionsOn = false;
      P._captionKey = null;
      savePrefs({ captionsOn: false });
      paintCc();
      if (P.menuOpen) paintMenu();
    }
  });
  // Direct-load fallback cues arrive with YouTube placement;
  // place them (and blob cues, belt-and-braces) once parsed.
  track.addEventListener("load", () => { if (P.captionTrack === track) renderCues(); });
  track.src = src;
  P.video.append(track);
  P.captionTrack = track;
  P._captionKey = key;
  P._cueText = null;
  if (track.track) {
    // Hidden: timing/activeCues only, the DOM overlay paints.
    track.track.mode = "hidden";
    track.track.addEventListener("cuechange", () => {
      if (P.captionTrack === track) renderCues();
    });
  }
  renderCues();
  paintCc();
}
function pickCaptionIndex(subs) {
  if (!subs?.length) return -1;
  // Remembered language, but never an auto-translated variant of it
  // when the original track exists.
  const byLang = subs.findIndex(
    (s) => s.languageCode === P.captionLang && s.kind !== "asr-translated");
  if (byLang >= 0) return byLang;
  const def = subs.findIndex((s) => s.isDefault);
  if (def >= 0) return def;
  // Manual first, then auto-generated (ASR-only is the common
  // case), translations only when nothing else exists.
  const manual = subs.findIndex((s) => !s.isAutoGenerated && s.kind !== "asr");
  if (manual >= 0) return manual;
  const asr = subs.findIndex((s) => s.kind === "asr");
  return asr >= 0 ? asr : 0;
}
function toggleCaptions() {
  const subs = P.session?.subtitles || [];
  if (!subs.length) { toast("No subtitles for this video", 2400); return; }
  P.captionsOn = !P.captionsOn;
  if (P.captionsOn && P.captionIndex < 0) P.captionIndex = pickCaptionIndex(subs);
  savePrefs({ captionsOn: P.captionsOn });
  applyCaptions();
  toast(P.captionsOn ? `Subtitles on (${subs[P.captionIndex]?.name || subs[P.captionIndex]?.languageCode || ""})` : "Subtitles off", 1800);
  if (P.menuOpen) paintMenu();
}
function selectCaption(index) {
  const subs = P.session?.subtitles || [];
  if (index >= 0 && !subs[index]) {
    // No such track (e.g. this video has no subtitles): say so,
    // never flip into a fake "on" state.
    toast("No subtitles for this video", 2400);
    paintCc();
    return;
  }
  P.captionIndex = index;
  P.captionsOn = index >= 0;
  if (index >= 0) P.captionLang = P.session.subtitles[index]?.languageCode || "";
  savePrefs({ captionsOn: P.captionsOn, captionLang: P.captionLang });
  applyCaptions();
}

/* ------------------------------ settings sheet ------------------------------ */

function openMenu() {
  P.menuOpen = true;
  P.menuView = "main";
  $("p-menu").hidden = false;
  P.root.classList.remove("idle", "chrome-hidden");
  paintCueStyle();
  paintMenu();
}
function closeMenu() {
  P.menuOpen = false;
  P.openSelect = null;
  P.menuView = "main";
  const menu = $("p-menu");
  menu.hidden = true;
  menu.replaceChildren();
  wake();
}
function group(key, label, ...body) {
  return el("div", { class: "pm-group", "data-group": key },
    label ? el("div", { class: "pm-label" }, label) : null, ...body);
}
function chip(label, active, onclick, disabled) {
  return el("button", { class: "pm-chip" + (active ? " on" : ""), type: "button", disabled: !!disabled, onclick }, label);
}
function field(label, chips) {
  return el("div", { class: "pm-field" },
    el("span", { class: "pm-field-label" }, label),
    el("div", { class: "pm-chips" }, chips));
}
function selectField(label, key, options, currentLabel = null, footer = null) {
  const open = P.openSelect === key;
  const current = options.find((o) => o.active) || options[0];
  const menu = el("div", { class: "pm-list pm-lang-menu pm-select-menu" + (footer ? " has-footer" : ""), role: "listbox", hidden: !open },
    options.map((o) => el("button", {
      class: "pm-row" + (o.active ? " on" : ""), type: "button", role: "option",
      "aria-selected": String(!!o.active),
      onclick: () => { P.openSelect = null; o.onclick(); if (P.menuOpen) paintMenu(); },
    }, el("span", { class: "pm-row-name" }, o.label),
       el("span", { class: "pm-row-check", html: icon("check", 14) }))), footer);
  return el("div", { class: "pm-field pm-select-field" },
    el("span", { class: "pm-field-label" }, label),
    el("div", { class: "pm-select" },
      el("button", {
        class: "pm-lang-btn" + (open ? " on" : ""), type: "button",
        "aria-haspopup": "listbox", "aria-expanded": String(open), title: label,
        onclick: () => { P.openSelect = open ? null : key; paintMenu(); },
      }, el("span", { class: "pm-lang-name" }, currentLabel ?? current?.label ?? ""),
         el("span", { class: "pm-lang-chev", html: icon("chevronDown", 14) })),
      menu));
}
function placeOpenSelect() {
  if (!P.openSelect) return;
  requestAnimationFrame(() => {
    const menu = $("p-menu").querySelector(".pm-select-menu:not([hidden]), .pm-lang-menu:not([hidden])");
    if (!menu || !P.menuOpen) return;
    // Only 3 options show; scroll so the current pick is one of them.
    const active = menu.querySelector(".pm-row.on");
    // Sticky Custom-speed footer covers the list bottom: the
    // visible rows area is clientHeight minus the footer, else a
    // 4th-row pick (1.25x) reopens hidden under it.
    const footer = menu.querySelector(".pm-custom-speed");
    const visibleH = menu.clientHeight - (footer ? footer.offsetHeight : 0);
    if (active && active.offsetTop + active.offsetHeight > visibleH) {
      menu.scrollTop = active.offsetTop - 4;
    }
    const sheet = $("p-menu").getBoundingClientRect();
    const box = menu.parentElement.getBoundingClientRect();
    const list = menu.getBoundingClientRect();
    if (list.height > sheet.bottom - box.bottom && box.top - sheet.top > sheet.bottom - box.bottom) {
      menu.classList.add("pm-select-up");
    }
  });
}
/* ---------------- Android player settings sheet (RVX) ----------------
   Shihab's RVX screenshots: Quality / Playback speed / Captions /
   Lock screen / On-the-go / More, and under More: Loop video,
   Ambient mode, Stable volume, Sleep timer, Picture-in-picture.
   Every row does the real thing; nothing here is a dead toggle.
   Desktop keeps its own sheet above (paintMenu). */

const SLEEP_OPTIONS = [0, 5, 10, 15, 30, 45, 60, -1]; // -1 = end of video

function pmRow(iconName, label, opts = {}) {
  const kids = [
    el("span", { class: "pm-rvx-ico", html: icon(iconName, 24) }),
    el("span", { class: "pm-rvx-text" },
      el("span", { class: "pm-rvx-label" }, label),
      opts.sub ? el("span", { class: "pm-rvx-sub" }, opts.sub) : null),
  ];
  if (opts.value != null) kids.push(el("span", { class: "pm-rvx-value" }, opts.value));
  if (opts.chevron) kids.push(el("span", { class: "pm-rvx-chev", html: icon("chevronRight", 20) }));
  if (opts.toggle != null) {
    kids.push(el("span", { class: "pm-switch" + (opts.toggle ? " on" : ""), "aria-hidden": "true" },
      el("i", {})));
  }
  return el("button", {
    class: "pm-rvx-row" + (opts.disabled ? " disabled" : ""),
    type: "button", disabled: !!opts.disabled,
    "aria-pressed": opts.toggle != null ? String(!!opts.toggle) : null,
    onclick: opts.onclick || null,
  }, kids);
}
function pmHead(title, backView) {
  return el("div", { class: "pm-rvx-head" },
    backView
      ? el("button", { class: "pm-rvx-back", type: "button", "aria-label": "Back",
          html: icon("chevronLeft", 22),
          onclick: () => { P.menuView = backView; paintMenu(); } })
      : el("span", { class: "pm-rvx-grab", "aria-hidden": "true" }),
    el("span", { class: "pm-rvx-title" }, title || ""),
    el("button", { class: "pm-close", type: "button", "aria-label": "Close settings",
      html: icon("close", 16), onclick: () => closeMenu() }));
}
function pmPick(label, active, onclick, sub) {
  return el("button", { class: "pm-rvx-row pm-rvx-pick" + (active ? " on" : ""), type: "button", onclick },
    el("span", { class: "pm-rvx-text" },
      el("span", { class: "pm-rvx-label" }, label),
      sub ? el("span", { class: "pm-rvx-sub" }, sub) : null),
    active ? el("span", { class: "pm-rvx-chev", html: icon("check", 20) }) : null);
}

function paintMenuAndroid(s) {
  const rvx = P.rvx = getRvx();
  const view = P.menuView || "main";
  const qOpts = qualityOptions(s.streams);
  const currentHeight = P.engine?.height || 0;
  const autoQuality = P.engine?.autoQuality !== false;
  const qualityValue = autoQuality
    ? (currentHeight ? `${currentHeight}p` : "Auto")
    : `${currentHeight || P.engine?.qualityPref || ""}p`;
  const subs = s.subtitles || [];
  const subsOn = P.captionsOn && P.captionIndex >= 0;
  let body = [];

  if (view === "quality") {
    body = [pmHead("Quality", "main"),
      pmPick(currentHeight ? `Auto · ${currentHeight}p` : "Auto", autoQuality, async () => {
        await P.engine?.setQuality(0); P.menuView = "main"; paintMenu();
      }),
      ...qOpts.map((o) => pmPick(o.label, !autoQuality && o.value === currentHeight, async () => {
        await P.engine?.setQuality(o.value); P.menuView = "main"; paintMenu();
      }))];
  } else if (view === "speed") {
    const custom = el("input", {
      class: "pm-custom-speed-input", type: "number", min: "0.1", max: "8", step: "0.05",
      value: String(P.speed), "aria-label": "Custom speed, 0.1 to 8",
    });
    custom.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") { e.preventDefault(); setSpeed(normalizeSpeed(custom.value, P.speed), true); }
    });
    custom.addEventListener("click", (e) => e.stopPropagation());
    body = [pmHead("Playback speed", "main"),
      ...SPEEDS.map((sp) => pmPick(formatSpeed(sp), P.speed === sp, () => setSpeed(sp))),
      el("div", { class: "pm-custom-speed pm-rvx-custom" },
        el("span", { class: "pm-custom-speed-label" }, "Custom"), custom,
        el("span", { class: "pm-custom-speed-x" }, "x"),
        el("button", { class: "pm-custom-speed-apply", type: "button",
          onclick: () => setSpeed(normalizeSpeed(custom.value, P.speed), true) }, "Apply"))];
  } else if (view === "captions") {
    body = [pmHead("Captions", "main")];
    if (!subs.length) {
      body.push(el("div", { class: "pm-empty pm-rvx-empty" }, "No subtitles for this video"));
    } else {
      body.push(pmPick("Off", !subsOn, () => { selectCaption(-1); paintMenu(); }));
      subs.forEach((t, i) => body.push(pmPick(
        t.name || t.languageCode || `Track ${i + 1}`,
        subsOn && P.captionIndex === i,
        () => { selectCaption(i); paintMenu(); })));
      if (subsOn) body.push(subStyleGroup());
    }
  } else if (view === "pitch") {
    body = [pmHead("Pitch", "more"),
      ...[-6, -4, -2, -1, 0, 1, 2, 4, 6].map((n) => pmPick(
        n === 0 ? "Normal" : `${n > 0 ? "+" : ""}${n} semitones`,
        (rvx.pitchSemitones || 0) === n,
        () => {
          setRvx({ pitchSemitones: n });
          if (n !== 0 && !applyAudioFeatures()) {
            setRvx({ pitchSemitones: 0 });
            toast("Pitch needs the proxy stream for this video", 3400);
          }
          P.menuView = "more"; paintMenu();
        }))];
  } else if (view === "sleep") {
    body = [pmHead("Sleep timer", "more"),
      ...SLEEP_OPTIONS.map((m) => pmPick(
        m === 0 ? "Off" : m === -1 ? "End of video" : `${m} minutes`,
        sleepActiveMinutes() === m,
        () => { setSleepTimer(m); P.menuView = "more"; paintMenu(); }))];
  } else if (view === "more") {
    body = [pmHead("More", "main"),
      pmRow("loopVideo", "Loop video", { toggle: !!rvx.loopVideo, onclick: () => {
        setRvx({ loopVideo: !rvx.loopVideo }); paintMenu();
      } }),
      pmRow("ambient", "Ambient mode", { toggle: !!rvx.ambientMode, onclick: () => {
        setRvx({ ambientMode: !rvx.ambientMode }); paintMenu();
      } }),
      pmRow("stableVolume", "Stable volume", { toggle: !!rvx.stableVolume, onclick: () => {
        const want = !rvx.stableVolume;
        setRvx({ stableVolume: want });
        if (want && !applyAudioFeatures()) {
          // Direct stream: a WebAudio graph would silence it
          // (no CORS), so say so instead of faking the toggle.
          setRvx({ stableVolume: false });
          toast("Stable volume needs the proxy stream for this video", 3400);
        }
        paintMenu();
      } }),
      pmRow("skipSilence", "Skip silence", { toggle: !!rvx.skipSilence, onclick: () => {
        const want = !rvx.skipSilence;
        setRvx({ skipSilence: want });
        if (want && !applyAudioFeatures()) {
          setRvx({ skipSilence: false });
          toast("Skip silence needs the proxy stream for this video", 3400);
        }
        paintMenu();
      } }),
      pmRow("audioOnly", "Audio only", {
        sub: "Saves data", toggle: !!rvx.audioOnly,
        onclick: () => { setRvx({ audioOnly: !rvx.audioOnly }); paintMenu(); },
      }),
      pmRow("pitch", "Pitch", {
        value: (rvx.pitchSemitones || 0) === 0 ? "Normal" : `${rvx.pitchSemitones > 0 ? "+" : ""}${rvx.pitchSemitones}`,
        chevron: true,
        onclick: () => { P.menuView = "pitch"; paintMenu(); },
      }),
      pmRow("moon", "Sleep timer", {
        value: sleepLabel(), chevron: true,
        onclick: () => { P.menuView = "sleep"; paintMenu(); },
      }),
      pmRow("pip", "Picture-in-picture", {
        sub: P.autoPip ? "On" : "Off", toggle: !!P.autoPip,
        onclick: () => {
          P.autoPip = !P.autoPip;
          savePrefs({ autoPip: P.autoPip });
          toast(P.autoPip ? "Picture-in-picture on" : "Picture-in-picture off", 1800);
          paintMenu();
        },
      })];
  } else {
    body = [pmHead("", null),
      pmRow("sliders", "Quality", {
        value: rvx.audioOnly ? "Audio only" : qualityValue,
        chevron: true, disabled: !qOpts.length || !!rvx.audioOnly,
        onclick: () => { P.menuView = "quality"; paintMenu(); },
      }),
      pmRow("speedGauge", "Playback speed", {
        value: Number(P.speed).toFixed(2).replace(/0$/, ""), chevron: true,
        onclick: () => { P.menuView = "speed"; paintMenu(); },
      }),
      pmRow("subtitles", "Captions", {
        value: subsOn ? (subs[P.captionIndex]?.name || subs[P.captionIndex]?.languageCode || "On") : null,
        chevron: true,
        onclick: () => { P.menuView = "captions"; paintMenu(); },
      }),
      pmRow("lock", "Lock screen", { onclick: () => setScreenLock(true) }),
      pmRow("headphones", "On-the-go", {
        sub: "Premium", toggle: !!rvx.onTheGo,
        onclick: () => {
          const want = !rvx.onTheGo;
          setRvx({ onTheGo: want });
          syncOnTheGo(want);
          toast(want ? "On-the-go on — audio keeps playing in the background"
                     : "On-the-go off", 2600);
          paintMenu();
        },
      }),
      pmRow("gear", "More", {
        chevron: true,
        onclick: () => { P.menuView = "more"; paintMenu(); },
      })];
  }
  $("p-menu").replaceChildren(...body.filter(Boolean));
}

/* Lock screen: touch lock over the whole player; only the unlock
   button answers. Playback keeps running underneath. */
function setScreenLock(on) {
  const p = P; if (!p) return;
  p.locked = !!on;
  if (p.lockEl) p.lockEl.hidden = !p.locked;
  p.root.classList.toggle("screen-locked", p.locked);
  if (p.locked) {
    closeMenu();
    p.root.classList.add("idle", "chrome-hidden");
    clearTimeout(p._idle);
  } else {
    wake(true);
  }
}

/* Sleep timer: pause after N minutes, or at the end of the video. */
function sleepActiveMinutes() {
  if (P.sleepAtEnd) return -1;
  if (!P.sleepDeadline) return 0;
  return Math.max(1, Math.round((P.sleepDeadline - Date.now()) / 60000));
}
function sleepLabel() {
  if (P.sleepAtEnd) return "End of video";
  if (!P.sleepDeadline) return "Off";
  const left = Math.max(1, Math.ceil((P.sleepDeadline - Date.now()) / 60000));
  return `${left} min left`;
}
function setSleepTimer(minutes) {
  const p = P; if (!p) return;
  clearTimeout(p.sleepTimer);
  p.sleepTimer = null;
  p.sleepDeadline = 0;
  p.sleepAtEnd = minutes === -1;
  if (minutes > 0) {
    p.sleepDeadline = Date.now() + minutes * 60000;
    p.sleepTimer = setTimeout(() => {
      p.sleepDeadline = 0;
      p.sleepTimer = null;
      p.video.pause();
      p.engine?.audioEl?.pause?.();
      toast("Sleep timer — playback paused", 3400);
      if (p.menuOpen) paintMenu();
    }, minutes * 60000);
    toast(`Sleep timer: ${minutes} minutes`, 2200);
  } else if (minutes === -1) {
    toast("Sleep timer: end of video", 2200);
  }
}
/** End-of-video sleep: called from the ended path; true = handled
 *  (pause here, no auto-next). */
function sleepAtEndHit() {
  if (!P?.sleepAtEnd) return false;
  P.sleepAtEnd = false;
  P.video.pause();
  toast("Sleep timer — playback paused", 3400);
  return true;
}

/* Ambient mode: blurred poster glow in the letterbox. Default off;
   the layer is empty and hidden until switched on. */
function paintAmbient() {
  const p = P; if (!p?.ambientEl) return;
  const on = isAndroid() && !!p.rvx?.ambientMode && !!p.session && !p.mini;
  p.root.classList.toggle("ambient-on", on);
  p.ambientEl.hidden = !on;
  if (!on) { p.ambientEl.style.backgroundImage = ""; return; }
  const thumb = bestThumbnail(p.session.details?.thumbnails, 480) || p.session.thumb || "";
  p.ambientEl.style.backgroundImage = thumb ? `url("${String(thumb).replace(/"/g, "%22")}")` : "";
}

/* Unified WebAudio graph for the NewPipe audio features: stable
   volume (DynamicsCompressor), skip silence (AnalyserNode) and
   pitch control (WSOLA worklet). One graph, because
   createMediaElementSource may run only once per element.
   Chain: element(s) -> bus -> analyser -> [pitch] -> dry/comp ->
   destination. Only for blob (MSE) / loopback-proxy sources —
   those carry CORS; a direct googlevideo source through WebAudio
   would go silent, so features refuse there instead of faking. */
function stableSafeSrc(el) {
  const src = el?.currentSrc || el?.src || "";
  return src.startsWith("blob:") || /^https?:\/\/127\.0\.0\.1[:/]/.test(src);
}
function soundingEls(p) {
  return [p.video, p.engine?.audioEl].filter((e) => e && (e.currentSrc || e.src));
}
function audioGraphEligible(p) {
  const els = soundingEls(p);
  // A muted element may be wired safely even on a direct source
  // (it contributes silence); the sounding one must be CORS-safe.
  return els.length > 0 && els.every((e) => stableSafeSrc(e) || e.muted);
}
function ensureAudioGraph(p) {
  if (!audioGraphEligible(p)) return null;
  try {
    if (!p._agraph) {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const bus = ctx.createGain();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      const out = ctx.createGain();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -24;
      comp.knee.value = 18;
      comp.ratio.value = 6;
      comp.attack.value = 0.01;
      comp.release.value = 0.24;
      const wet = ctx.createGain();
      const dry = ctx.createGain();
      wet.gain.value = 0;
      bus.connect(analyser);
      analyser.connect(out);
      out.connect(dry); dry.connect(ctx.destination);
      out.connect(comp); comp.connect(wet); wet.connect(ctx.destination);
      p._agraph = { ctx, bus, analyser, out, comp, wet, dry, wired: new WeakSet(), pitchNode: null, pitchLoading: null };
      // Back-compat handle for the stable-volume gains.
      p._stable = p._agraph;
    }
    const g = p._agraph;
    for (const e of soundingEls(p)) {
      if (!g.wired.has(e)) {
        const src = g.ctx.createMediaElementSource(e);
        src.connect(g.bus);
        g.wired.add(e);
      }
    }
    g.ctx.resume?.().catch?.(() => {});
    return g;
  } catch {
    return null;
  }
}
async function ensurePitchNode(p) {
  const g = ensureAudioGraph(p);
  if (!g) return null;
  if (g.pitchNode) return g.pitchNode;
  if (!g.ctx.audioWorklet) return null;
  if (!g.pitchLoading) {
    g.pitchLoading = g.ctx.audioWorklet.addModule("yt-pitch-worklet.js")
      .then(() => {
        const node = new AudioWorkletNode(g.ctx, "yt-pitch", {
          numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
        });
        // Insert between analyser and out.
        try { g.analyser.disconnect(g.out); } catch { /* not connected */ }
        g.analyser.connect(node);
        node.connect(g.out);
        g.pitchNode = node;
        return node;
      })
      .catch(() => { g.pitchLoading = null; return null; });
  }
  return g.pitchLoading;
}
/** Applies stable volume + skip silence + pitch from prefs.
   Returns false when a wanted feature cannot run on this stream
   (direct source / no worklet) so the popup can say so. */
function applyAudioFeatures() {
  const p = P; if (!p) return true;
  const rvx = p.rvx || getRvx();
  const wantStable = isAndroid() && !!rvx.stableVolume;
  const wantSilence = isAndroid() && !!rvx.skipSilence;
  const wantPitch = isAndroid() && (rvx.pitchSemitones || 0) !== 0;
  if (!wantStable && !wantSilence && !wantPitch) {
    if (p._agraph) { p._agraph.wet.gain.value = 0; p._agraph.dry.gain.value = 1; }
    stopSilenceWatch();
    if (p._agraph?.pitchNode) p._agraph.pitchNode.parameters.get("pitch").value = 1;
    return true;
  }
  const g = ensureAudioGraph(p);
  if (!g) return false;
  g.wet.gain.value = wantStable ? 1.15 : 0;
  g.dry.gain.value = wantStable ? 0 : 1;
  if (wantSilence) startSilenceWatch(g);
  else stopSilenceWatch();
  if (wantPitch) {
    ensurePitchNode(p).then((node) => {
      if (!node) {
        toast("Pitch control is not available on this device", 3400);
        setRvx({ pitchSemitones: 0 });
        if (p.menuOpen) paintMenu();
        return;
      }
      node.parameters.get("pitch").value = pitchFactor(getRvx().pitchSemitones);
    });
  } else if (g.pitchNode) {
    g.pitchNode.parameters.get("pitch").value = 1;
  }
  return true;
}
function applyStableVolume() {
  return applyAudioFeatures();
}

/* Skip silence watch: sample the analyser RMS while playing; the
   pure silenceStep decides boost/restore. Boost is a temporary
   rate multiplier over the user's speed, never a seek (a seek
   would rebuffer — the exact loading this round is fixing). */
function startSilenceWatch(g) {
  const p = P; if (!p || p._silenceTimer) return;
  const buf = new Float32Array(g.analyser.fftSize);
  p._silenceState = { boosting: false, silentSince: 0, boostSince: 0 };
  p._silenceTimer = setInterval(() => {
    const rvx = p.rvx || getRvx();
    if (!rvx.skipSilence || !p.session) { stopSilenceWatch(); return; }
    g.analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    const playing = !p.video.paused && !p.video.ended && !p.video.seeking;
    const prev = p._silenceState;
    const next = silenceStep(prev, rms, Date.now(), playing);
    p._silenceState = next;
    if (next.boosting && !prev.boosting) {
      p._silenceBoost = Math.min(4, Math.max(2, p.speed * 3));
      preservePitch(p.video);
      p.video.playbackRate = p._silenceBoost;
      p.engine?.setSpeed?.(p._silenceBoost);
    } else if (!next.boosting && prev.boosting) {
      p._silenceBoost = 0;
      preservePitch(p.video);
      p.video.playbackRate = p.speed;
      p.engine?.setSpeed?.(p.speed);
    }
  }, 200);
}
function stopSilenceWatch() {
  const p = P; if (!p) return;
  if (p._silenceTimer) { clearInterval(p._silenceTimer); p._silenceTimer = null; }
  if (p._silenceBoost) {
    p._silenceBoost = 0;
    preservePitch(p.video);
    p.video.playbackRate = p.speed;
    p.engine?.setSpeed?.(p.speed);
  }
  p._silenceState = { boosting: false, silentSince: 0, boostSince: 0 };
}

/* On-the-go (background audio) + auto PiP on minimize (Android).
   Native half: PlaybackPlugin.kt (foreground service + PiP). */
function syncOnTheGo(on) {
  if (!isAndroid()) return;
  try {
    const r = window.desktop?.setOnTheGo?.(!!on, P?.session?.details?.title || "YouTube");
    if (r?.catch) r.catch(() => {});
  } catch { /* ignore */ }
}
function wireAndroidBackground() {
  if (!isAndroid()) return;
  document.addEventListener("visibilitychange", () => {
    const p = P;
    if (!p?.session) return;
    if (document.hidden) {
      const playing = !p.video.paused && !p.video.ended;
      if (!playing) return;
      if (p.rvx?.onTheGo) {
        syncOnTheGo(true);
        // WebView may pause media on hide; ask it back. The native
        // foreground service is what keeps the process alive.
        setTimeout(() => { if (document.hidden && p.rvx?.onTheGo) p.video.play().catch(() => {}); }, 350);
      } else if (p.autoPip) {
        try {
          const r = window.desktop?.enterPip?.();
          if (r?.catch) r.catch(() => {});
        } catch { /* ignore */ }
      }
    } else if (p.rvx?.onTheGo) {
      syncOnTheGo(true);
    }
  });
}

function paintMenu() {
  const s = P.session;
  if (!s) return;
  if (isAndroid()) { paintMenuAndroid(s); return; }
  const customSpeedInput = el("input", {
    class: "pm-custom-speed-input", type: "number", min: "0.1", max: "8", step: "0.05",
    value: String(P.speed), "aria-label": "Custom speed, 0.1 to 8",
    title: "Custom speed (0.1-8). Type 1 for 1x, 2 for 2x, max 8.",
  });
  const applyCustomSpeed = () => {
    const rate = normalizeSpeed(customSpeedInput.value, P.speed);
    P.openSelect = null;
    setSpeed(rate, true);
  };
  customSpeedInput.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); applyCustomSpeed(); }
  });
  customSpeedInput.addEventListener("click", (e) => e.stopPropagation());
  const customSpeedRow = el("div", { class: "pm-custom-speed" },
    el("span", { class: "pm-custom-speed-label" }, "Custom"),
    customSpeedInput,
    el("span", { class: "pm-custom-speed-x" }, "x"),
    el("button", { class: "pm-custom-speed-apply", type: "button", onclick: applyCustomSpeed }, "Apply"));
  const speedField = selectField("Speed", "speed",
    SPEEDS.map((sp) => ({ label: formatSpeed(sp), active: P.speed === sp, onclick: () => setSpeed(sp) })),
    formatSpeed(P.speed), customSpeedRow);
  // Aspect ratio lives in Vertex Settings > Video, not this popup.
  const qOpts = qualityOptions(s.streams);
  // The label follows the stream actually playing (engine height),
  // never the cap pick: Auto starts under the cap and may downshift,
  // and showing the cap there was the "720p" that looked like 480p.
  // No engine height yet (attaching / HLS ABR) reads "Auto".
  const currentHeight = P.engine?.height || 0;
  // Auto owns quality until an exact pick; its row stays active
  // while adaptation moves the height, labelled with the height
  // actually playing. Picking Auto after an exact pick hands
  // control back to the network-adaptive engine.
  const autoQuality = P.engine?.autoQuality !== false;
  const autoLabel = currentHeight ? `Auto · ${currentHeight}p` : "Auto";
  const truthLine = P.playbackDiagnostics && P.engine?.truthLine ? P.engine.truthLine() : "";
  const qualityField = qOpts.length
    ? selectField("Quality", "quality", [
        {
          label: autoLabel,
          active: autoQuality,
          onclick: async () => {
            // No quality toast: the row label is the feedback.
            await P.engine?.setQuality(0);
            paintMenu();
          },
        },
        ...qOpts.map((o) => ({
          label: o.label,
          active: !autoQuality && o.value === currentHeight,
          onclick: async () => {
            await P.engine?.setQuality(o.value);
            paintMenu();
          },
        })),
      ], autoQuality ? autoLabel : null)
    : null;
  const qualityNote = truthLine
    ? el("div", { class: "pm-empty pm-quality-note" }, truthLine)
    : null;

  const subs = s.subtitles || [];
  const subsOn = P.captionsOn && P.captionIndex >= 0;
  let langSelect = null;
  if (subsOn && subs.length) {
    const menu = el("div", { class: "pm-list pm-lang-menu", role: "listbox", hidden: P.openSelect !== "lang" },
      subs.map((t, i) => el("button", {
        class: "pm-row" + (P.captionIndex === i ? " on" : ""), type: "button", role: "option",
        "aria-selected": String(P.captionIndex === i),
        onclick: () => { P.openSelect = null; selectCaption(i); paintMenu(); },
      }, el("span", { class: "pm-row-name" }, t.name || t.languageCode || `Track ${i + 1}`),
         el("span", { class: "pm-row-check", html: icon("check", 14) }))));
    langSelect = el("div", { class: "pm-lang pm-select" },
      el("button", {
        class: "pm-lang-btn" + (P.openSelect === "lang" ? " on" : ""), type: "button",
        "aria-haspopup": "listbox", "aria-expanded": String(P.openSelect === "lang"), title: "Subtitle language",
        onclick: () => { P.openSelect = P.openSelect === "lang" ? null : "lang"; paintMenu(); },
      }, el("span", { class: "pm-lang-name" }, subs[P.captionIndex]?.name || subs[P.captionIndex]?.languageCode || ""),
         el("span", { class: "pm-lang-chev", html: icon("chevronDown", 14) })),
      menu);
  }
  const subsRow = el("div", {
      class: "pm-field pm-subs-row" + (subs.length ? "" : " pm-subs-unavailable"),
      "data-group": "subs",
      title: subs.length ? null : "No subtitles for this video",
      "aria-disabled": subs.length ? null : "true",
    },
    el("span", { class: "pm-field-label" }, "Subtitles"),
    el("div", { class: "pm-chips pm-subs-toggle" },
      chip("Off", !subsOn, () => { selectCaption(-1); paintMenu(); }, !subs.length),
      chip("On", subsOn, () => { selectCaption(pickCaptionIndex(subs)); paintMenu(); }, !subs.length)));
  const subsNote = !subs.length ? el("div", { class: "pm-empty pm-subs-note" }, "No subtitles for this video") : null;

  // SponsorBlock master lives in Vertex Settings > SponsorBlock
  // (on by default); only the per-category Skip box stays here.
  // Skip box: collapsed like Keyboard shortcuts, expands to one
  // Off/On row per category. The old single chip row overflowed
  // the sheet (music_offtopic cut off at the edge).
  const skipOnCount = SKIP_CATEGORIES.filter(([c]) => !P.mutedCats.includes(c)).length;
  const sbCats = state.sponsorBlock
    ? el("div", { class: "pm-skip" },
        el("button", {
          class: "pm-more" + (P.skipOpen ? " on" : ""), type: "button",
          "aria-expanded": String(P.skipOpen),
          onclick: () => { P.skipOpen = !P.skipOpen; paintMenu(); },
        }, el("span", {}, "Skip"),
           el("span", { class: "pm-skip-count" }, `${skipOnCount} of ${SKIP_CATEGORIES.length} on`),
           el("span", { class: "pm-more-ico", html: icon("chevronDown", 16) })),
        P.skipOpen
          ? el("div", { class: "pm-skip-body" },
              SKIP_CATEGORIES.map(([c, label]) => {
                const on = !P.mutedCats.includes(c);
                const set = (want) => {
                  P.mutedCats = want
                    ? P.mutedCats.filter((x) => x !== c)
                    : [...new Set([...P.mutedCats, c])];
                  savePrefs({ sbMuted: P.mutedCats });
                  // Live: enabling a category while already inside
                  // one of its segments skips now, not next segment.
                  if (want && state.sponsorBlock) {
                    P.engine?.setSponsorBlock(true, P.session?.sponsorSegments);
                  }
                  paintMenu();
                };
                return el("div", { class: "pm-field pm-skip-row", "data-skip-cat": c },
                  el("span", { class: "pm-field-label" }, label),
                  el("div", { class: "pm-chips pm-subs-toggle" },
                    chip("Off", !on, () => set(false)),
                    chip("On", on, () => set(true))));
              }))
          : null)
    : null;
  // Thumbnail preview lives in Vertex Settings > Video (on by
  // default), not this popup.
  // Order (Shihab): Speed, Quality, Subtitles, Subtitle style,
  // then the Skip box, then Keyboard shortcuts.
  const groups = [
    group("play", null, speedField, qualityField, qualityNote, subsRow, langSelect, subsNote),
    subsOn && subs.length ? subStyleGroup() : null,
    sbCats ? group("skip", null, sbCats) : null,
    // A phone has no keyboard: the shortcut guide is desktop-only.
    isAndroid() ? null : group("keys", null, keysToggle(), P.keysOpen ? keysGuide() : null),
  ].filter(Boolean);

  $("p-menu").replaceChildren(
    el("div", { class: "pm-head" },
      el("span", {}, "Playback settings"),
      el("button", { class: "pm-close", type: "button", title: "Close (Esc)", "aria-label": "Close settings", html: icon("close", 16), onclick: () => closeMenu() })),
    ...groups);
  placeOpenSelect();
}
function subStyleGroup() {
  const styleField = (label, options, key) => {
    const chips = options.map(([value, text, extra]) => {
      const on = P.subStyle[key] === value;
      if (key === "color") {
        return el("button", {
          class: "pm-chip pm-swatch" + (on ? " on" : ""), type: "button", title: text, "aria-label": text,
          onclick: () => styleSub({ [key]: value }),
        }, el("span", { class: `pm-dot pm-dot-${value}` }));
      }
      return chip(text, on, () => styleSub({ [key]: value }));
    });
    const row = field(label, chips);
    if (key === "color") row.lastChild.classList.add("pm-chips-swatch");
    return row;
  };
  const posRow = field("Position", [
    chip("↑", false, () => setSubPos(P.subPos - 4)),
    el("span", { class: "pm-chip pm-pos-value", "aria-live": "polite" }, `${P.subPos}%`),
    chip("↓", false, () => setSubPos(P.subPos + 4)),
    chip("Reset", P.subPos === 84, () => setSubPos(84)),
  ]);
  const toggle = el("button", {
    class: "pm-more" + (P.subStyleOpen ? " on" : ""), type: "button", "aria-expanded": String(P.subStyleOpen),
    onclick: () => { P.subStyleOpen = !P.subStyleOpen; paintMenu(); },
  }, el("span", {}, "Subtitle style"),
     el("span", { class: "pm-more-ico", html: icon("chevronDown", 16) }));
  return group("substyle", null, toggle,
    P.subStyleOpen
      ? el("div", { class: "pm-substyle-body" },
          styleField("Size", SUB_SIZES, "size"),
          styleField("Colour", SUB_COLORS, "color"),
          styleField("Outline", SUB_EDGES, "edge"),
          styleField("Backdrop", SUB_BGS, "bg"),
          posRow)
      : null);
}
function styleSub(patch) {
  P.subStyle = { ...P.subStyle, ...patch };
  savePrefs({ subStyle: P.subStyle });
  paintCueStyle();
  paintMenu();
}
function setSubPos(pos) {
  P.subPos = Math.max(8, Math.min(92, Math.round(pos)));
  savePrefs({ subPos: P.subPos });
  paintCueStyle(); // overlay top moves now, no refetch
  paintMenu();
}
function keysToggle() {
  return el("button", {
    class: "pm-more" + (P.keysOpen ? " on" : ""), type: "button", "aria-expanded": String(P.keysOpen),
    onclick: () => { P.keysOpen = !P.keysOpen; paintMenu(); },
  }, el("span", {}, "Keyboard shortcuts"),
     el("span", { class: "pm-more-ico", html: icon("chevronDown", 16) }));
}
function keysGuide() {
  const rows = [
    ["Space / K", "Play · pause"], ["← → / J L", "Back · forward 10s"],
    ["↑ ↓", "Volume"], ["M", "Mute"], ["A / Shift+A", "Aspect ratio"],
    ["+ −", "Speed up · down"], ["C", "Subtitles"], ["G / H", "Subtitle delay earlier · later"],
    ["N / P", "Next · previous video"],
    ["F", "Fullscreen"], ["F11", "Window fullscreen"], ["T", "Cinema · Default view"],
    ["I", "Picture-in-picture"],
    ["Esc", "Close menu · back"],
  ];
  return el("div", { class: "pm-keys" },
    rows.flatMap(([k, t]) => [el("kbd", {}, k), el("span", {}, t)]));
}

/* ------------------------------ queue / auto-next ------------------------------ */

function stepQueue(dir) {
  const s = P.session;
  if (!s) return;
  // Canonical queue (yt-state) wins when it holds the current
  // video: repeat/shuffle live there. Otherwise the session queue
  // (playlist / related) steps as before.
  const q = youtubeQueue.getState();
  if (q.items.some((i) => i.id === s.videoId)) {
    youtubeQueue.setCurrent(s.videoId);
    const queued = dir > 0 ? youtubeQueue.next() : youtubeQueue.previous();
    if (queued && queued.id !== s.videoId) {
      dismissCountdown();
      navigateInSurface(queued.id);
      return;
    }
    if (queued && queued.id === s.videoId && dir > 0) {
      replay(); // repeat one
      return;
    }
  }
  const next = queueStep(s.queue, s.videoId, dir);
  if (!next) { toast(dir > 0 ? "No next video" : "No previous video", 1800); return; }
  dismissCountdown();
  navigateInSurface(next.id);
}
/** Tail watchdog: fires the ended path at once when the element
 *  parks in loading a hair from the end instead of firing
 *  `ended` (see playbackEnded). The countdown shows immediately;
 *  a late native `ended` is swallowed by the handled flag. */
function checkPlaybackEnd(waiting) {
  const p = P;
  if (!p?.session || p.countdown || p._endedHandled) return false;
  const v = p.video;
  let bufferedEnd = 0;
  try {
    for (let i = 0; i < (v.buffered?.length || 0); i++) {
      if (v.currentTime >= v.buffered.start(i) - 0.25) bufferedEnd = Math.max(bufferedEnd, v.buffered.end(i));
    }
  } catch { /* buffered unreadable mid-teardown */ }
  if (!playbackEnded({
    currentTime: v.currentTime, duration: v.duration, paused: v.paused,
    seeking: v.seeking, scrubbing: p.scrubbing, hasPlayed: p.hasPlayed,
    bufferedEnd, waiting,
  })) return false;
  p._forcedEnded = true;
  spinnerHide();
  try { v.pause(); } catch { /* ignore */ }
  onEnded();
  return true;
}
function onEnded() {
  const s = P.session;
  if (!s || P._endedHandled) return;
  P._endedHandled = true;
  spinnerHide();
  s.onEnded?.();
  paintPlay();
  if (sleepAtEndHit()) return;
  wake(true);
  const skipCountdown = getRvx().skipAutoplayCountdown;
  const q = youtubeQueue.getState();
  if (q.items.some((i) => i.id === s.videoId)) {
    youtubeQueue.setCurrent(s.videoId);
    // Repeat-one / shuffle have no honest peek: consult next()
    // itself (it advances current; cancelling the countdown
    // restores the session video as current, see cancelAutoNext).
    const queued =
      q.repeat === "one" || q.shuffle
        ? youtubeQueue.next()
        : youtubeQueue.peekNext();
    if (queued) {
      if (queued.id === s.videoId) {
        replay(); // repeat one
      } else if (s.autoplayNext !== false) {
        if (skipCountdown) navigateInSurface(queued.id);
        else showAutoNext(queued);
      }
      return;
    }
  }
  const next = queueStep(s.queue, s.videoId, 1);
  if (next && s.autoplayNext !== false) {
    if (skipCountdown) navigateInSurface(next.id);
    else showAutoNext(next);
  }
}
function showAutoNext(next) {
  dismissCountdown();
  closeMenu();
  P.nextTitleEl.textContent = next.title || "Next video";
  const st = { next, endsAt: Date.now() + 5000, left: 5, timer: null };
  P.countdown = st;
  P.nextCard.hidden = false;
  P.root.classList.add("countdown");
  P.nextCountEl.textContent = "Next video in 5";
  P.nextBarEl.classList.remove("run");
  void P.nextBarEl.offsetWidth;
  P.nextBarEl.classList.add("run");
  wake(true);
  st.timer = setInterval(() => {
    if (P.countdown !== st) return;
    const left = Math.ceil((st.endsAt - Date.now()) / 1000);
    if (left <= 0) { advanceAutoNext(); return; }
    if (left !== st.left) {
      st.left = left;
      P.nextCountEl.textContent = `Next video in ${left}`;
    }
  }, 200);
}
function cancelAutoNext() {
  if (!P.countdown) return;
  dismissCountdown();
  // Ended consulted youtubeQueue.next() (repeat/shuffle), which
  // already advanced current: put it back on the playing video.
  const s = P.session;
  if (s && youtubeQueue.getState().items.some((i) => i.id === s.videoId)) {
    youtubeQueue.setCurrent(s.videoId);
  }
  wake(true);
}
function advanceAutoNext() {
  const st = P.countdown;
  if (!st) return;
  dismissCountdown();
  if (youtubeQueue.getState().items.some((i) => i.id === st.next.id)) {
    youtubeQueue.setCurrent(st.next.id);
  }
  navigateInSurface(st.next.id);
}
function dismissCountdown() {
  if (!P?.countdown) return;
  clearInterval(P.countdown.timer);
  P.countdown = null;
  P.nextCard.hidden = true;
  P.nextBarEl.classList.remove("run");
  P.root.classList.remove("countdown");
}

/* ------------------------------ Vertex Settings (rvx) ------------------------------ */

/** Apply the RVX player prefs to the live player (loop, dim). */
function applyRvxPlayer() {
  const p = P; if (!p) return;
  p.rvx = getRvx();
  try { p.video.loop = !!p.rvx.loopVideo; } catch { /* ignore */ }
  paintDim();
  paintAmbient();
  applyAudioFeatures();
  applyAudioOnly();
  // Disk playback cache toggle lives in Rust (proxy spans); the
  // bridge call is fail-soft outside Tauri.
  try {
    const r = window.youtube?.setPlaybackCache?.(p.rvx.playbackCache !== false);
    if (r?.catch) r.catch(() => {});
  } catch { /* ignore */ }
}

/* Audio-only (NewPipe): engine swaps the element to the audio
   stream; the shell poster becomes the picture. Refusal (no
   separate audio stream: progressive/HLS) is said out loud and
   the pref turns back off instead of pretending. */
async function applyAudioOnly() {
  const p = P; if (!p?.engine || !p.session) return;
  const want = isAndroid() && !!getRvx().audioOnly;
  const thumb = bestThumbnail(p.session.details?.thumbnails, 720) || p.session.thumb || "";
  if (want && !p.engine.audioOnly) {
    const ok = await p.engine.setAudioOnly(true).catch(() => false);
    if (p.session && ok) {
      p.root.classList.add("audio-only");
      if (thumb) p.shell.style.backgroundImage = `url("${String(thumb).replace(/"/g, "%22")}")`;
      toast("Audio only — video download off", 2200);
    } else if (p.session) {
      setRvx({ audioOnly: false });
      toast("Audio only is not available for this video", 3200);
      if (p.menuOpen) paintMenu();
    }
  } else if (!want && p.engine.audioOnly) {
    await p.engine.setAudioOnly(false).catch(() => {});
    p.root.classList.remove("audio-only");
    clearSwitchPoster();
  } else if (want && p.engine.audioOnly) {
    p.root.classList.add("audio-only");
    if (thumb) p.shell.style.backgroundImage = `url("${String(thumb).replace(/"/g, "%22")}")`;
  }
  applyAudioFeatures();
}

/** In-player brightness dim (Vertex Settings > Player > Video brightness). */
function paintDim() {
  const p = P; if (!p || !p.dim) return;
  const r = p.rvx || getRvx();
  const dim = Math.max(0, Math.min(0.9, ((100 - (Number(r.brightness) || 100)) / 100) * 0.9));
  p.dim.style.opacity = p.mini ? "0" : String(dim);
}

function showHud(text) {
  const p = P; if (!p || !p.hud) return;
  p.hud.textContent = text;
  p.hud.hidden = false;
  clearTimeout(p._hudTimer);
  p._hudTimer = setTimeout(() => { if (P?.hud) P.hud.hidden = true; }, 750);
}

/** Change the playback rate without persisting it (hold-to-2x, swipe). */
function setSpeedSilent(rate) {
  const p = P; if (!p) return;
  p.speed = normalizeSpeed(rate);
  p.engine?.setSpeed?.(p.speed);
  preservePitch(p.video);
  p.video.playbackRate = p.speed;
}

/** Hold-to-speed + touch swipe gestures + double-tap seek (Vertex Settings).
 *  Swipe zones follow RVX: left half up/down = brightness, right half
 *  up/down = volume, top half left/right = seek, bottom half left/right
 *  = speed. Double-tap left/right seeks 10s, centre toggles play. */
function wireRvxGestures(p) {
  const v = p.video;
  let gesture = null;
  let holdTimer = 0;
  let lastTap = { t: 0, x: 0 };
  const isTouch = (e) => e.pointerType === "touch" || e.pointerType === "pen";

  const cancelHold = () => { clearTimeout(holdTimer); holdTimer = 0; };
  const releaseHold = () => {
    cancelHold();
    if (!p._heldSpeed) return;
    p._heldSpeed = false;
    const prev = p._holdSpeedPrev;
    p._holdSpeedPrev = null;
    if (prev) setSpeedSilent(prev);
    setTimeout(() => { p._suppressClick = false; }, 80);
  };

  v.addEventListener("pointerdown", (e) => {
    if (p.mini) return;
    const r = (p.rvx = getRvx());
    if (r.speedOverlay && e.button === 0 &&
        !e.target.closest?.(".player-bottom, .player-top, .player-sub, .p-next-card, #p-menu, #p-replay")) {
      cancelHold();
      holdTimer = setTimeout(() => {
        holdTimer = 0;
        if (p.mini || v.paused) return;
        p._holdSpeedPrev = p.speed;
        p._heldSpeed = true;
        p._suppressClick = true;
        gesture = null; // a long press is not a swipe
        const rate = normalizeSpeed(r.speedOverlayValue, 2);
        setSpeedSilent(rate);
        showHud(`${formatSpeed(rate)} speed`);
      }, 380);
    }
    if (!isTouch(e)) return;
    if (!r.swipeControls && !r.doubleTapSeek) return;
    gesture = {
      id: e.pointerId, x0: e.clientX, y0: e.clientY, rect: v.getBoundingClientRect(),
      mode: null, moved: false, r, startTime: v.currentTime || 0, startVol: v.volume,
      startSpeed: p.speed, startBright: r.brightness, target: null,
    };
  });

  v.addEventListener("pointermove", (e) => {
    if (!gesture || e.pointerId !== gesture.id) return;
    const dx = e.clientX - gesture.x0;
    const dy = e.clientY - gesture.y0;
    if (!gesture.mode) {
      if (Math.hypot(dx, dy) < 14) return;
      if (!gesture.r.swipeControls) { gesture = null; return; }
      cancelHold();
      const w = gesture.rect.width || 1, h = gesture.rect.height || 1;
      const horizontal = Math.abs(dx) > Math.abs(dy);
      const leftHalf = gesture.x0 - gesture.rect.left < w / 2;
      const topHalf = gesture.y0 - gesture.rect.top < h / 2;
      gesture.mode = horizontal ? (topHalf ? "seek" : "speed") : (leftHalf ? "bright" : "volume");
      if ((gesture.mode === "bright" && gesture.r.swipeBrightness === false) ||
          (gesture.mode === "volume" && gesture.r.swipeVolume === false)) { gesture = null; return; }
      gesture.moved = true;
      p._suppressClick = true;
      try { v.setPointerCapture?.(e.pointerId); } catch { /* synthetic */ }
    }
    const w = gesture.rect.width || 1, h = gesture.rect.height || 1;
    if (gesture.mode === "volume") {
      const next = Math.max(0, Math.min(1, gesture.startVol - dy / (h * 0.7)));
      v.volume = next;
      v.muted = next === 0;
      paintMute();
      showHud(`Volume ${Math.round(next * 100)}%`);
    } else if (gesture.mode === "bright") {
      const next = Math.round(Math.max(20, Math.min(100, gesture.startBright - (dy / (h * 0.7)) * 80)));
      p.rvx = { ...(p.rvx || getRvx()), brightness: next };
      paintDim();
      showHud(`Brightness ${next}%`);
    } else if (gesture.mode === "seek") {
      const dur = v.duration || 0;
      if (!(dur > 0)) return;
      const span = Math.min(dur, 120);
      const target = Math.max(0, Math.min(dur - 0.25, gesture.startTime + (dx / (w * 0.85)) * span));
      gesture.target = target;
      showHud(`${formatDuration(target)} / ${formatDuration(dur)}`);
    } else if (gesture.mode === "speed") {
      const next = normalizeSpeed(Math.max(0.25, Math.min(4, gesture.startSpeed + (dx / (w * 0.75)) * 1.5)));
      gesture.target = next;
      setSpeedSilent(next);
      showHud(`${formatSpeed(next)} speed`);
    }
  });

  const finish = (e) => {
    releaseHold();
    if (!gesture || (e && e.pointerId !== gesture.id)) return;
    const g = gesture;
    gesture = null;
    if (g.mode === "seek" && g.target != null) seekTo(g.target);
    else if (g.mode === "speed" && g.target != null) setSpeed(g.target, false);
    else if (g.mode === "volume") savePrefs({ volume: v.volume, muted: v.muted });
    else if (g.mode === "bright") setRvx({ brightness: (p.rvx || getRvx()).brightness });
    if (g.moved) {
      p._swipeAt = Date.now();
      setTimeout(() => { p._suppressClick = false; }, 80);
    }
  };
  v.addEventListener("pointerup", finish);
  v.addEventListener("pointercancel", finish);
  v.addEventListener("pointerleave", (e) => {
    if (gesture && e.pointerId === gesture.id && !gesture.moved) gesture = null;
    releaseHold();
  });

  // Double-tap on touch: left / right 10 seconds, centre play-pause.
  v.addEventListener("pointerup", (e) => {
    if (p.mini || !isTouch(e)) return;
    if (Date.now() - (p._swipeAt || 0) < 350) return;
    const r = (p.rvx = getRvx());
    if (!r.doubleTapSeek) return;
    const now = Date.now();
    const rect = v.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (now - lastTap.t < 320 && Math.abs(e.clientX - lastTap.x) < 70) {
      lastTap = { t: 0, x: 0 };
      p._suppressClick = true;
      setTimeout(() => { p._suppressClick = false; }, 80);
      if (x < rect.width * 0.38) nudge(-10);
      else if (x > rect.width * 0.62) nudge(10);
      else togglePlay();
    } else {
      lastTap = { t: now, x: e.clientX };
    }
  });
}

/** Swipe down on the mini card closes the player (touch). */
function wireMiniSwipe() {
  const p = P;
  let start = null;
  p.shell.addEventListener("pointerdown", (e) => {
    if (!p.mini || (e.pointerType !== "touch" && e.pointerType !== "pen")) return;
    if (e.target.closest?.("button, .p-mini-bar")) return;
    start = { id: e.pointerId, x: e.clientX, y: e.clientY };
  });
  const end = (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    start = null;
    if (!getRvx().miniSwipeDismiss) return;
    if (dy > 70 && Math.abs(dy) > Math.abs(dx) * 1.4) {
      p._suppressClick = true;
      setTimeout(() => { p._suppressClick = false; }, 80);
      closeSession();
    }
  };
  p.shell.addEventListener("pointerup", end);
  p.shell.addEventListener("pointercancel", () => { start = null; });
}

/* ------------------------------ surface ------------------------------ */
// One playback surface at a time: watch XOR mini XOR PiP.
// Internal switches (next/prev/auto-next/up-next pick) stay on the
// active surface; opening a watch page closes mini/PiP.
export function surfaceTransition(current, action) {
  const cur = ["watch","mini","pip"].includes(current) ? current : "watch";
  switch (action) {
    case "enter-mini": return cur === "pip" ? "mini" : "mini";
    case "open-pip": return "pip";
    case "pip-close": return "mini";
    case "pip-expand": return "watch";
    case "open-watch": return "watch";
    case "switch-video": return cur;
    case "close": return null;
    default: return cur;
  }
}
export function playbackSurface() {
  if (!P?.session) return null;
  return P.pipOut ? "pip" : P.mini ? "mini" : "watch";
}
/** Parse an in-app watch href ("#/watch/<id>?t=90&list=PL…").
 *  Pure; null for anything else (channel/playlist/shorts links
 *  keep their own navigation). */
export function parseWatchHref(href) {
  const m = String(href || "").match(/^#\/watch\/([^/?#]+)(?:\?([^#]*))?$/);
  if (!m) return null;
  let id = m[1];
  try { id = decodeURIComponent(id); } catch { /* keep raw id */ }
  if (!id) return null;
  const params = new URLSearchParams(m[2] || "");
  const t = Number(params.get("t")) || 0;
  return { id, startAt: t > 0 ? t : 0, listId: params.get("list") || "" };
}
/** Where playing another video goes from each surface. Mini/PiP
 *  are floating surfaces: the new video switches into them and
 *  the page under them does not move. Only an explicit expand /
 *  fullscreen (or a plain watch surface) opens the watch page. */
export function playAnotherAction(surface) {
  if (surface === "mini") return "switch-mini";
  if (surface === "pip") return "switch-pip";
  return "open-watch";
}
/** Feature 12 — auto-PiP on minimize: minimising the main window
 *  while a video is playing pops it into the always-on-top PiP
 *  window (the in-app mini card would be minimised with the app,
 *  so PiP is the only surface that stays visible). Paused/ended
 *  videos and an already-floating PiP are left alone; the pref
 *  (Settings > Playback, on by default) turns the whole thing off.
 *  Returns the surface to move to, or null for "do nothing". */
export function minimizeAutoPip({ enabled = true, surface = null, playing = false, ended = false } = {}) {
  if (!enabled || !playing || ended) return null;
  return surface === "watch" || surface === "mini" ? "pip" : null;
}
/** Restoring the main window hands an auto-opened PiP back to the
 *  surface it came from (watch or mini). A PiP the user opened by
 *  hand (autoFrom null) or already closed/expanded stays put. */
export function restoreAutoPip({ autoFrom = null, surface = null } = {}) {
  return (autoFrom === "watch" || autoFrom === "mini") && surface === "pip" ? autoFrom : null;
}
function syncSurface() {
  const p = P; if (!p) return;
  // Invariant: mini and PiP never coexist.
  if (p.pipOut && p.mini) hideMiniChrome();
  p.surface = playbackSurface();
  if (p.root?.dataset) {
    p.root.dataset.surface = p.surface || "none";
    p.root.dataset.videoId = p.session?.videoId || "";
  }
}
function hideMiniChrome() {
  const p = P;
  p.mini = false; paintCueStyle();
  p.miniUpNextEl.hidden = true;
  p.root.classList.remove("mini");
  p.miniBar.hidden = true;
  syncSurface();
}
function navigateInSurface(id, opts = {}) {
  const s = P.session;
  s?.onNavigate?.(id, s, { ...opts, surface: playbackSurface() || "watch" });
}

/* ------------------------------ mini ------------------------------ */

export function enterMini() {
  const p = build();
  if (!p.session || p.mini) return;
  if (p.pipOut) {
    // PiP is the floating surface; navigating the main window
    // (watch -> home/search) must not pull it back into mini.
    // Park the player root on body so the page repaint cannot
    // detach it (chrome's id lookups then died), keep the watch
    // placeholder state, and leave PiP playing. Explicit returns
    // still work: I / togglePip ask for mini, expand asks watch.
    document.body.append(p.root);
    p.root.classList.remove("watch-page");
    p.root.hidden = false;
    syncSurface();
    p.session.onMiniChange?.(true);
    return;
  }
  if (document.fullscreenElement) {
    p._leavingFullscreen = true;
    document.exitFullscreen().catch(() => {});
  }
  closeMenu();
  stopPreview();
  p.mini = true; paintCueStyle();
  if (p.session) p.session.startAt = p.video.currentTime || p.session.startAt || 0;
  p.root.classList.remove("idle", "chrome-hidden", "clean", "watch-page");
  p.root.classList.add("mini");
  document.body.append(p.root);
  p.root.hidden = false;
  p.miniBar.hidden = false;
  p.miniTitleEl.textContent = p.session.details?.title || "";
  applyMiniPos();
  paintPlay();
  syncSurface();
  p.session.onMiniChange?.(true);
}
export function exitMini() {
  const p = build();
  if (p.pipOut) {
    requestPipReturn("watch");
    return;
  }
  if (!p.mini) return;
  // Expanding restores the watch page at the mini position. The
  // position rides along explicitly: re-slotting alone lost it
  // whenever the engine had to re-attach (expired stream, paused
  // mini) and the fresh session started at 0:00 (v1.3.1 video).
  const startAt = p.video.currentTime || p.session?.startAt || 0;
  if (p.session) p.session.startAt = startAt;
  p.session?.onExpand?.(p.session.videoId, {
    startAt,
    resumePlay: !p.video.paused,
  });
}
function leaveMiniToSlot(slot) {
  const p = P;
  p.mini = false; paintCueStyle();
  p.miniUpNextEl.hidden = true;
  p.root.classList.remove("mini");
  p.miniBar.hidden = true;
  clearMiniPos();
  slot.append(p.root);
  p.root.classList.add("watch-page");
  p.root.hidden = false;
  syncSurface();
  wake();
}
/** Move the live player into a watch slot right now (mini expand /
 *  back): the page paints with the video already in place instead
 *  of an empty slot flashing for a frame before openSession runs.
 *  No-op for PiP (its placeholder owns the slot). */
export function attachPlayerRoot(slot) {
  const p = P;
  if (!p?.session || !slot || p.pipOut) return false;
  if (p.mini) leaveMiniToSlot(slot);
  else {
    slot.append(p.root);
    p.root.classList.add("watch-page");
    p.root.hidden = false;
    syncSurface();
  }
  shellSwitching(false);
  clearSwitchPoster();
  return true;
}
function wireMiniDrag() {
  const p = P;
  let drag = null;
  p.miniBar.addEventListener("pointerdown", (e) => {
    if (!p.mini || e.button !== 0 || e.target.closest("button")) return;
    if (!getRvx().miniDrag) return;
    const rect = p.shell.getBoundingClientRect();
    drag = { dx: e.clientX - rect.left, dy: e.clientY - rect.top, moved: false };
    try { p.miniBar.setPointerCapture?.(e.pointerId); } catch { /* synthetic */ }
    e.preventDefault();
  });
  p.miniBar.addEventListener("pointermove", (e) => {
    if (!drag) return;
    drag.moved = true;
    placeMini(e.clientX - drag.dx, e.clientY - drag.dy);
  });
  const end = () => {
    if (drag?.moved) {
      const rect = p.shell.getBoundingClientRect();
      savePrefs({ miniPos: { x: Math.round(rect.left), y: Math.round(rect.top) } });
    }
    drag = null;
  };
  p.miniBar.addEventListener("pointerup", end);
  p.miniBar.addEventListener("pointercancel", end);
  window.addEventListener("resize", () => { if (p.mini) applyMiniPos(); }, { passive: true });
}
function placeMini(x, y) {
  const w = P.shell.offsetWidth || 360, h = P.shell.offsetHeight || 202;
  const cx = Math.max(8, Math.min(window.innerWidth - w - 8, x));
  const cy = Math.max(8, Math.min(window.innerHeight - h - 8, y));
  P.shell.style.left = `${cx}px`;
  P.shell.style.top = `${cy}px`;
  P.shell.style.right = "auto";
  P.shell.style.bottom = "auto";
}
function applyMiniPos() {
  const pos = prefs().miniPos;
  if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) placeMini(pos.x, pos.y);
}
function clearMiniPos() {
  P.shell.style.left = "";
  P.shell.style.top = "";
  P.shell.style.right = "";
  P.shell.style.bottom = "";
}
function toggleMiniUpNext() {
  const host = P.miniUpNextEl;
  host.hidden = !host.hidden;
  if (host.hidden) return;
  const s = P.session;
  const at = (s.queue || []).findIndex((v) => v.id === s.videoId);
  const rows = (s.queue || []).slice(at + 1, at + 13);
  host.replaceChildren(
    el("div", { class: "p-mini-upnext-head" }, "Up next"),
    ...(rows.length
      ? rows.map((v, i) => el("button", {
          class: "p-mini-upnext-row", type: "button", title: v.title || "",
          onclick: () => { host.hidden = true; navigateInSurface(v.id); },
        }, el("span", { class: "p-mini-upnext-no" }, String(i + 1)),
           el("span", { class: "p-mini-upnext-title" }, v.title || v.id)))
      : [el("div", { class: "p-mini-upnext-empty" }, "No more videos after this one.")]));
}

/* ------------------------------ PiP ------------------------------ */

/** PiP handoff must stay under the Rust relay cap. VP9+AV1+H.264
 *  ladders, auto-translate subtitle variants and a long queue can
 *  push the JSON past it, and pip_open then rejects with the mini
 *  toast hidden — the click looked dead on PC (v1.3.6). Trim the
 *  optional bulk (queue tail, storyboard, heatmap, chapters)
 *  before giving up; streams/subtitles are never trimmed. Pure. */
export function slimPipPayload(payload, capBytes = 240 * 1024) {
  const size = (v) => { try { return JSON.stringify(v)?.length || 0; } catch { return Infinity; } };
  const out = { ...payload };
  if (Array.isArray(out.queue) && out.queue.length > 40) out.queue = out.queue.slice(0, 40);
  if (size(out) <= capBytes) return out;
  out.storyboard = null;
  if (size(out) <= capBytes) return out;
  out.heatmap = null;
  if (size(out) <= capBytes) return out;
  out.chapters = [];
  while (Array.isArray(out.queue) && out.queue.length > 1 && size(out) > capBytes) {
    out.queue = out.queue.slice(0, Math.max(1, Math.floor(out.queue.length / 2)));
  }
  return out;
}
/** Reject if `promise` has not settled in `ms`. A hung pip_open
 *  (WebView2 window creation deadlock) must not wedge
 *  _pipOpening forever — every later PiP click was a no-op. Pure. */
export function withTimeout(promise, ms, label = "operation") {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
/** PiP poster: the small thumb, not the 1280px watch poster. The
 *  PiP window is 480px wide and the poster is blurred behind the
 *  loading stage; decoding maxres there was part of the white/
 *  blank flash before the first frame. Pure. */
export function pickPipThumb(session) {
  return bestThumbnail(session?.details?.thumbnails, 480) || session?.thumb || "";
}
/** Decode the PiP poster before the window is shown, bounded so a
 *  slow thumb never delays PiP itself. Both windows share the
 *  WebView2 cache, so the PiP poster then paints in its first
 *  frame instead of flashing blank/white while it fetches. The
 *  decode keeps running past the cap and still warms the cache.
 *  Resolves true when decoded within the cap. */
export function preloadPoster(url, { createImage, timeoutMs = 250 } = {}) {
  if (!url) return Promise.resolve(false);
  const make = createImage || (() => new Image());
  let img;
  try { img = make(); } catch { return Promise.resolve(false); }
  img.src = url;
  const decoded = typeof img.decode === "function"
    ? img.decode()
    : new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; });
  return Promise.race([
    Promise.resolve(decoded).then(() => true).catch(() => false),
    new Promise((resolve) => setTimeout(() => resolve(false), timeoutMs)),
  ]);
}
function pipPayload(session = null, opts = {}) {
  const p = P, s = session || p.session;
  const same = s === p.session;
  return {
    kind: "youtube",
    videoId: s.videoId,
    title: s.details?.title || "",
    channelName: s.details?.channelName || "",
    thumb: pickPipThumb(s),
    streams: s.streams,
    audioTracks: (same && p.engine?.audioTracks) || s.audioTracks || [],
    selectedAudioTrackId: (same && p.engine?.audioTrack?.id) || s.selectedAudioTrackId || null,
    storyboard: s.storyboard || null,
    chapters: s.chapters || [],
    heatmap: s.heatmap || null,
    subtitles: s.subtitles,
    sponsorSegments: s.sponsorSegments,
    queue: s.queue,
    time: opts.startAt != null ? opts.startAt : same ? p.video.currentTime || 0 : s.startAt || 0,
    playing: opts.resumePlay != null ? !!opts.resumePlay
      : same ? !p.video.paused && !p.video.ended : s.resumePlay !== false,
    speed: p.speed,
    volume: p.video.volume,
    muted: p.video.muted,
    qualityHeight: (same && p.engine?.height) || state.maxHeight,
    aspect: p.aspect,
    captionsOn: p.captionsOn,
    subStyle: p.subStyle,
    subPos: p.subPos,
    captionIndex: p.captionIndex,
    sponsorBlock: state.sponsorBlock,
    sbMuted: p.mutedCats,
    autoplayNext: s.autoplayNext !== false,
  };
}
/** Ask PiP to hand playback back to a named surface. The request
 *  flag is what lets resume() tell "main asked for mini" apart
 *  from the user pressing expand in PiP (focus=true, always watch)
 *  even though PiP answers both with focus=true. */
function requestPipReturn(to) {
  const p = P;
  p._pipReturnTo = to;
  p._pipReturnRequested = true;
  window.desktop?.pipRequestReturn?.().catch(() => {});
}
async function togglePip() {
  const p = build();
  if (!p.session || p._pipOpening) return;
  if (p.pipOut) {
    // pipOut can go stale if the PiP window died without a return
    // event; then asking it to return does nothing and PiP can
    // never reopen. Verify the window exists first.
    let alive = true;
    try { alive = await withTimeout(window.desktop.pipIsOpen(), 3000, "PiP check"); }
    catch { alive = true; }
    if (alive) { requestPipReturn("mini"); return; }
    p.pipOut = false;
    p.root.classList.remove("pip-out");
    syncSurface();
  }
  await openPip(null);
}
/** Open the PiP window from watch or mini. `autoFrom` is the
 *  origin surface when feature 12 opened it on minimize (null for
 *  a manual open): restoring the window then returns it there. */
async function openPip(autoFrom) {
  const p = build();
  if (!p.session || p.pipOut || p._pipOpening) return false;
  const fromMini = p.mini;
  const payload = slimPipPayload(pipPayload());
  p._pipOpening = true;
  // Poster decoded (bounded) before Rust shows the window: the
  // first PiP frame is poster + spinner, never a white flash.
  // Main keeps playing through this, so there is no gap either.
  await preloadPoster(payload.thumb);
  try {
    await withTimeout(window.desktop.pipOpen(payload), 10000, "Picture-in-picture");
  } catch (err) {
    // No native PiP fallback: WebView2 labels it with the app origin
    // (tauri.localhost) instead of YouTube. Own PiP window or toast.
    // The reason rides in the toast: a silent failure here read as
    // "PiP button does nothing" on PC.
    const why = err?.message ? `: ${String(err.message).slice(0, 80)}` : "";
    toast(`Picture-in-picture is unavailable here${why}`, 4200);
    return false;
  } finally {
    p._pipOpening = false;
  }
  p._pipReturnTo = fromMini ? "mini" : "watch";
  p._pipReturnRequested = false;
  p._autoPipFrom = autoFrom || null;
  if (fromMini) hideMiniChrome(); // mini closes, PiP is the surface
  if (p.root.parentElement === document.body) p.root.classList.remove("watch-page");
  p.pipOut = true;
  p.root.classList.add("pip-out");
  syncSurface();
  p.video.pause();
  p.engine?.audioEl?.pause?.();
  closeMenu();
  p.session.onMiniChange?.(true);
  return true;
}
/** Switch the floating PiP window to a new session in place
 *  (card click while PiP plays: the page stays, PiP changes
 *  video). The payload goes out first; the main session only
 *  swaps once PiP accepted it, so a failed handoff leaves the
 *  old video playing in PiP untouched. Main engine stops: PiP
 *  owns playback, and a later expand re-attaches from the
 *  returned state / cached page. */
export async function handoffSessionToPip(session, opts = {}) {
  const p = build();
  if (!session || p._pipOpening) return false;
  const payload = slimPipPayload(pipPayload(session, opts));
  p._pipOpening = true;
  try {
    await preloadPoster(payload.thumb);
    await withTimeout(window.desktop.pipOpen(payload), 10000, "Picture-in-picture");
  } finally {
    p._pipOpening = false;
  }
  if (p.engine) { p.engine.stop(); p.engine = null; }
  p.session = session;
  p.hasPlayed = false;
  p._forcedEnded = false;
  p._endedHandled = false;
  p.playbackFailed = false;
  p.captionIndex = pickCaptionIndex(session.subtitles || []);
  hideMiniChrome();
  p.pipOut = true;
  p.root.classList.add("pip-out");
  p.root.classList.remove("watch-page");
  document.body.append(p.root);
  p.root.hidden = false;
  p._pipReturnTo = "watch";
  p._pipReturnRequested = false;
  p._autoPipFrom = null;
  syncSurface();
  p.video.pause();
  closeMenu();
  paintTitles();
  session.onMiniChange?.(true);
  return true;
}
/** Feature 12: Rust reports main-window minimise/restore (title-bar
 *  button, taskbar, Win+D alike — see on_window_event in main.rs).
 *  Minimise pops a playing watch/mini session into PiP; restore
 *  returns an auto-opened PiP to its origin surface. A PiP the
 *  user closed or expanded by hand is never second-guessed:
 *  resume() clears _autoPipFrom, so restore then does nothing. */
function wireWindowMinimize() {
  const p = P;
  window.desktop?.onWindowMinimized?.(() => {
    const surface = playbackSurface();
    const target = minimizeAutoPip({
      enabled: p.autoPip,
      surface,
      playing: !!p.session && !p.video.paused,
      ended: !!p.video.ended,
    });
    if (target === "pip") openPip(surface);
  });
  window.desktop?.onWindowRestored?.(() => {
    const back = restoreAutoPip({ autoFrom: p._autoPipFrom, surface: playbackSurface() });
    if (back && !p._pipReturnRequested) requestPipReturn(back);
  });
}
function wirePipEvents() {
  const p = P;
  const resume = (payload) => {
    const suspended = !!p._pipSuspended;
    // Stale return after watch-open/close already took over: ignore,
    // it must not hijack the new surface.
    if (!p.pipOut && !suspended) return;
    p._pipSuspended = false;
    const focus = payload?.focus;
    // A return the main window asked for (mini restore, I key,
    // window un-minimise) lands on the surface it named; PiP's own
    // expand/close buttons decide by focus as before.
    const returnTo = p._pipReturnRequested && p._pipReturnTo ? p._pipReturnTo
      : focus === true ? "watch"
      : focus === false ? "mini"
      : (p._pipReturnTo || "mini");
    p._pipReturnTo = null;
    p._pipReturnRequested = false;
    p._autoPipFrom = null;
    p.pipOut = false;
    p.root.classList.remove("pip-out");
    const st = payload?.state || payload;
    // SponsorBlock toggles made in PiP land here: persist + live
    // engine, or returning silently reverted them.
    if (st && typeof st.sponsorBlock === "boolean" && st.sponsorBlock !== state.sponsorBlock) {
      setSponsorBlock(st.sponsorBlock);
    }
    if (st && Array.isArray(st.sbMuted)) {
      p.mutedCats = st.sbMuted.filter((c) => typeof c === "string");
      savePrefs({ sbMuted: p.mutedCats });
    }
    if (st && Array.isArray(st.sponsorSegments) && p.session) {
      p.session.sponsorSegments = st.sponsorSegments;
    }
    if (p.engine && st && typeof st.sponsorBlock === "boolean") {
      p.engine.setSponsorBlock(st.sponsorBlock, p.session?.sponsorSegments);
    }
    if (suspended) { syncSurface(); return; }
    if (st && st.videoId && p.session && st.videoId !== p.session.videoId) {
      // PiP switched video: land on the return surface with it.
      if (returnTo === "mini") {
        // Show mini shell first so the switch loads into it.
        p.mini = true; paintCueStyle();
        p.root.classList.add("mini");
        document.body.append(p.root);
        p.root.hidden = false;
        p.miniBar.hidden = false;
        applyMiniPos();
        syncSurface();
      }
      p.session.onNavigate?.(st.videoId, p.session, {
        startAt: st.time || 0,
        resumePlay: st.playing !== false,
        surface: returnTo,
        // PiP already resolved this video: its state seeds the
        // watch/mini page cache so expand paints with no fetch.
        pipState: st,
      });
      return;
    }
    if (st && Number.isFinite(st.time)) seekTo(st.time);
    if (returnTo === "mini") {
      const wasMini = p.mini;
      p.mini = false; paintCueStyle(); // enterMini re-adds chrome at saved position
      enterMini();
      if (!wasMini && st && st.playing === false) p.video.pause();
      else if (st && st.playing !== false) p.video.play().catch(() => {});
    } else {
      // Expand: watch surface. If root is parked in body (came
      // from mini), re-open the watch page at PiP position.
      syncSurface();
      if (p.root.parentElement === document.body && p.session) {
        p.session.onExpand?.(p.session.videoId, {
          startAt: st?.time || p.video.currentTime || 0,
          resumePlay: st?.playing !== false,
        });
      } else if (st && st.playing !== false) {
        p.video.play().catch(() => {});
      }
      p.session?.onMiniChange?.(false);
      document.getElementById("yt-mini-placeholder")?.setAttribute("hidden", "");
      shellSwitching(false);
      clearSwitchPoster();
    }
    syncSurface();
    wake(true);
  };
  window.desktop?.onPipReturn?.((payload) => resume(payload));
  window.desktop?.onPipClosed?.((payload) => resume(payload));
  window.desktop?.onPipState?.(() => {
    // First heartbeat: PiP owns playback now (already suspended).
  });
}

/* ------------------------------ session ------------------------------ */

function sessionBack() {
  const p = P;
  if (p.mini) { exitMini(); return; }
  if (p.session?.onBack) p.session.onBack();
  else history.back();
}

export function hasSession() { return !!(P && P.session); }
export function currentVideoId() { return P?.session?.videoId || null; }
/** The live session object (details/streams/queue), or null. The
 *  watch page reuses it to paint expand/back with no fetch. */
export function currentSession() { return P?.session || null; }
export function isMini() { return !!(P && (P.mini || P.pipOut)); }
export function playerVideo() { return build().video; }
export function playerToast(msg, ms) { build(); toast(msg, ms); }

/**
 * Opens (or re-slots) a session in the watch page slot.
 * session: { videoId, details, thumb, streams, subtitles,
 *   sponsorSegments, queue, autoplayNext, startAt, resumePlay,
 *   youtube, onNavigate(id, session, opts), onExpand(id), onBack(),
 *   onDownload(), onEnded(), onMiniChange(mini), onSponsorChange(on) }
 */
const MAX_AUTO_RECOVER = 2;
/**
 * A stream was refused (expired / range-limited signed URL).
 * Re-resolve fresh streams and reopen at the same position.
 * Auto-recovery is capped; after that the error stage offers a
 * manual Retry that re-resolves again. Never a dead black player.
 */
async function recoverPlayback(session, slot, api, manual, cause) {
  const p = build();
  if (p.session && p.session.videoId !== session.videoId) return; // superseded
  // One recovery chain per failure: the video and audio elements can
  // both error within the same tick. Two concurrent chains awaited
  // the same cached watch and opened two engines on one <video>
  // (the phone log's attempts two and three, 10 ms apart).
  if (!manual && session._recovering) return;
  const tries = manual ? 0 : session._recoverTries || 0;
  if (!manual && tries >= MAX_AUTO_RECOVER) {
    p.playbackFailed = true;
    spinnerHide();
    playbackErrorShow(
      "Playback failed" + (cause?.message ? `: ${cause.message}` : ""),
      () => recoverPlayback(session, slot, api, true)
    );
    return;
  }
  session._recoverTries = tries + 1;
  session._recovering = true;
  logError("playback-recover", cause?.message || "stream refused, re-resolving", {
    videoId: session.videoId,
    try: session._recoverTries,
    manual: !!manual,
  });
  // Before first frame the element may still hold the previous
  // video's position; recovery must not seek the new video there.
  const at = p.hasPlayed ? p.video.currentTime || 0 : session.startAt || 0;
  const wasPlaying = !p.video.paused || !p.hasPlayed;
  loadStageShow("Stream refused, reloading…");
  try {
    const fresh = await api.watch(session.videoId, state.maxHeight, state.sponsorBlock);
    if (!fresh?.streams?.length) throw new Error("no streams in fresh resolve");
    session.streams = fresh.streams;
    session.sponsorSegments = fresh.sponsorSegments || session.sponsorSegments;
    session.subtitles = fresh.subtitles || session.subtitles;
    if (Array.isArray(fresh.audioTracks)) session.audioTracks = fresh.audioTracks;
    if (fresh.storyboard || fresh.storyboardSpec) session.storyboard = fresh.storyboard || fresh.storyboardSpec;
    if (fresh.chapters) session.chapters = fresh.chapters;
    if (fresh.heatmap || fresh.mostReplayed) session.heatmap = fresh.heatmap || fresh.mostReplayed;
    const keep = { ...session, startAt: at, resumePlay: wasPlaying };
    p.session = null; // force a fresh engine on the new URLs
    p.playbackFailed = false;
    if (p.engine) { p.engine.stop(); p.engine = null; }
    await openSession(keep, p.mini ? document.body : slot, { keepMini: p.mini });
    if (p.mini) enterMiniKeep();
  } catch (e) {
    p.playbackFailed = true;
    spinnerHide();
    playbackErrorShow(
      "Playback failed: " + (e?.message || cause?.message || "could not reload the stream"),
      () => recoverPlayback(session, slot, api, true)
    );
  } finally {
    session._recovering = false;
  }
}

/**
 * Where a (re)opened session starts. startAt is authoritative:
 * Continue/history/crash/PiP intent carries ?t=, a fresh
 * feed/search/up-next click carries 0 and starts at 0 — even
 * when the same video is live in the mini player at 0:14.
 * Only keepPosition (mini expand / back-to-player) keeps the
 * live position. Pure; tested per entry point.
 */
export function resolveSessionStart(session, currentTime = 0) {
  const s = session || {};
  const startAt = Math.max(0, Number(s.startAt) || 0);
  if (s.keepPosition) {
    return {
      seek: startAt > 0 && Math.abs((Number(currentTime) || 0) - startAt) > 2 ? startAt : null,
      play: typeof s.resumePlay === "boolean" ? s.resumePlay : null,
    };
  }
  return { seek: startAt, play: typeof s.resumePlay === "boolean" ? s.resumePlay : true };
}

export async function openSession(session, slot, opts = {}) {
  const p = build();
  if (p.session && p.session.videoId === session.videoId && p.engine && !p.pipOut && !p.playbackFailed) {
    // Same video and the stream is healthy: keep it. A failed
    // stream never survives a reopen — the caller just fetched
    // fresh streams, use those. Position follows intent
    // (resolveSessionStart): fresh click restarts at 0.
    p.session = { ...p.session, ...session };
    if (p.mini && !opts.keepMini) leaveMiniToSlot(slot);
    else if (p.mini && opts.keepMini) { p.miniTitleEl.textContent = session.details?.title || ""; }
    else { slot.append(p.root); p.root.classList.add("watch-page"); p.root.hidden = false; }
    shellSwitching(false);
    clearSwitchPoster();
    syncSurface();
    const start = resolveSessionStart(session, p.video.currentTime || 0);
    if (start.seek != null) seekTo(start.seek);
    if (start.play === true && p.video.paused) p.video.play().catch(() => {});
    if (start.play === false && !p.video.paused) p.video.pause();
    paintTitles();
    paintPlay();
    wake();
    return p.session;
  }
  if (p.pipOut && !opts.keepMini) {
    p.pipOut = false;
    p._pipReturnTo = null;
    p._pipReturnRequested = false;
    p._autoPipFrom = null;
    p.root.classList.remove("pip-out");
    window.desktop?.pipClose?.().catch(() => {});
  }
  if (p.mini && !opts.keepMini) hideMiniChrome();
  dismissCountdown();
  closeMenu();
  // Switching videos: hide the old frame (it is not the new
  // video) over the new poster until canplay — no old-frame
  // flash, no black shell. First open has no frame to hide.
  if (p.session && p.hasPlayed) { shellSwitching(true); switchPoster(session); }
  if (p.engine) { p.engine.stop(); p.engine = null; }
  p.session = session;
  // PiP prewarm is intent-only now (hover/focus on the PiP button,
  // wired at chrome build): the hidden PiP window is a second
  // WebView2 renderer held for the whole watch session, a large
  // slice of the ~750MB seen at 1080p. Hovering the button still
  // warms it before the click lands.
  p.hasPlayed = false;
  p.playbackFailed = false;
  p.captionIndex = pickCaptionIndex(session.subtitles || []);
  if (p.mini && opts.keepMini) {
    // Internal switch: new video plays in the mini card.
    p.miniTitleEl.textContent = session.details?.title || "";
    document.body.append(p.root);
    p.root.hidden = false;
    p.miniBar.hidden = false;
  } else {
    slot.append(p.root);
    p.root.classList.add("watch-page");
    p.root.hidden = false;
  }
  p.root.classList.remove("idle", "chrome-hidden", "clean");
  paintTitles();
  paintAmbient();
  paintCc();
  paintMarks();
  $("p-cur").textContent = "0:00";
  $("p-dur").textContent = session.details?.durationSecs ? formatDuration(session.details.durationSecs) : "--:--";
  spinnerShow();
  loadStageShow("Loading video…");
  preservePitch(p.video); p.video.playbackRate = p.speed;

  const api = session.youtube || window.youtube;
  // A failed attach asks for recovery once: video and audio errors
  // in the same tick must not open two recovery chains / engines.
  let recoverAsked = false;
  const askRecover = (cause) => {
    if (recoverAsked || p.session !== session) return;
    recoverAsked = true;
    recoverPlayback(session, slot, api, false, cause);
  };
  const engine = await attachPlayer(p.video, null, session.streams, {
    youtube: api,
    videoId: session.videoId,
    onSponsorSegments: (segments) => { session.sponsorSegments = segments; if (p.session === session) { paintMarks(); if (p.menuOpen) paintMenu(); } },
    startAt: session.startAt || 0,
    audioTracks: session.audioTracks || [],
    selectedAudioTrackId: session.selectedAudioTrackId || null,
    storyboard: session.storyboard || null,
    chapters: session.chapters || [],
    heatmap: session.heatmap || null,
    maxHeight: state.maxHeight,
    sponsorSegments: session.sponsorSegments || [],
    sponsorBlock: state.sponsorBlock,
    sponsorSegmentEnabled: (seg) => segmentEnabled(seg, p.mutedCats),
    onSponsorSkip: (seg) => toast(`Skipped ${seg.category} segment`, 3400),
    onStatus: (text) => { if (text) loadStageShow(text); },
    onEnded: () => { /* chrome's own ended listener runs the queue */ },
    // Ramp/downshift/resize landed: an open settings menu must not
    // keep showing the previous quality.
    onQualityChange: () => { if (p.menuOpen) paintMenu(); },
    onExpired: () => askRecover(null),
    onError: (e) => askRecover(e),
  });
  if (p.session !== session) {
    // Superseded while loading: never leave this engine attached to
    // the shared <video> next to the newer one.
    try { engine.stop(); } catch { /* ignore */ }
    return session;
  }
  p.engine = engine;
  p.engine.setSpeed(p.speed);
  p.root.classList.remove("audio-only");
  applyRvxPlayer(); // audio-only / stable / silence / pitch for this stream
  if (session.startAt > 0) {
    const seek = () => seekTo(session.startAt);
    if (p.video.readyState >= 1) seek();
    else p.video.addEventListener("loadedmetadata", seek, { once: true });
  }
  if (session.resumePlay === false) p.video.pause();
  else if (p.video.paused && !p.video.ended) {
    // A fresh session (incl. auto-next after ended) must actually
    // play: attachPlayer's own tryPlay rides loadedmetadata / MSE
    // first-append, and a missed one left the next video sitting
    // paused on its poster. Explicit play here is idempotent.
    p.video.play().catch(() => {});
  }
  applyCaptions();
  paintPlay();
  paintMarks();
  syncSurface();
  wake();
  return session;
}
function enterMiniKeep() {
  // openSession already kept the mini card up; just refresh its title.
  P.miniTitleEl.textContent = P.session?.details?.title || "";
}
function paintTitles() {
  const s = P.session;
  $("p-title").textContent = s?.details?.title || "";
  $("p-sub").textContent = s?.details?.channelName || "";
  const q = youtubeQueue.getState();
  const inQueue = q.items.some((i) => i.id === s?.videoId);
  const hasPrev = !!queueStep(s?.queue, s?.videoId, -1) || (inQueue && q.currentIndex > 0);
  const hasNext = !!queueStep(s?.queue, s?.videoId, 1) || (inQueue && q.items.length > 1);
  $("p-prev").disabled = !hasPrev;
  $("p-next").disabled = !hasNext;
}

export function closeSession() {
  const p = build();
  dismissCountdown();
  closeMenu();
  setScreenLock(false);
  setSleepTimer(0);
  stopSilenceWatch();
  p.root.classList.remove("audio-only");
  syncOnTheGo(false);
  if (p.pipOut) {
    p.pipOut = false;
    p.root.classList.remove("pip-out");
    window.desktop?.pipClose?.().catch(() => {});
  }
  if (document.fullscreenElement === p.root) {
    p._leavingFullscreen = true;
    document.exitFullscreen().catch(() => {});
  }
  if (p.engine) { p.engine.stop(); p.engine = null; }
  p.session = null;
  p._pipReturnTo = null;
  p._pipReturnRequested = false;
  p._autoPipFrom = null;
  p.mini = false; paintCueStyle();
  p._forcedEnded = false;
  p._endedHandled = false;
  p.root.classList.remove("mini", "idle", "chrome-hidden", "clean", "watch-page", "countdown");
  p.miniBar.hidden = true;
  p.miniUpNextEl.hidden = true;
  clearMiniPos();
  stopPreview();
  shellSwitching(false);
  clearSwitchPoster();
  spinnerHide();
  syncSurface();
  p.skipBtn.hidden = true;
  $("p-marks").replaceChildren();
  document.body.append(p.root);
  p.root.hidden = true;
  // Features 2/19: overlay cleared, media keys unbound, wake lock
  // and native keep-awake released (yt-media.js).
  mediaController().clear();
}

/**
 * Features 2/19: bind media keys / Windows media overlay and
 * keep-screen-on to the live session. yt-media.js owns the page
 * Media Session (metadata, playback/position state, full handler
 * set), the native SMTC mirror, hardware-key keydown, and the
 * WakeLock; this only hands it the session's transport actions.
 */
export function bindMediaSession(details, thumb) {
  const p = build();
  mediaController().bind({
    details,
    thumb,
    video: p.video,
    handlers: {
      // Ended -> replay() (audio element + countdown handled there),
      // never a bare play() parked at the end.
      play: () => { if (p.video.ended) replay(); else p.video.play().catch(() => {}); },
      pause: () => p.video.pause(),
      stop: () => p.video.pause(),
      prev: () => stepQueue(-1),
      next: () => stepQueue(1),
      seekBy: (secs) => nudge(secs),
      seekTo: (secs) => seekTo(secs),
    },
  });
}

export { escapeHtml };

/* Gamepad (round 6): standard mapping, edge-triggered. A play/pause,
   B back, X subtitles, Y settings, LB/RB prev/next, d-pad seek/volume,
   Start fullscreen, Back mini. Only while a session is up. */
function wireGamepad() {
  let prev = [];
  setInterval(() => {
    const p = P;
    if (!p?.session || p.root.hidden || p.pipOut) { prev = []; return; }
    const gp = navigator.getGamepads ? [...navigator.getGamepads()].find(Boolean) : null;
    if (!gp) { prev = []; return; }
    const pressed = gp.buttons.map((b) => !!b.pressed);
    const hit = (i) => pressed[i] && !prev[i];
    if (hit(0)) togglePlay();
    else if (hit(1)) { if (p.menuOpen) closeMenu(); else sessionBack(); }
    else if (hit(2)) toggleCaptions();
    else if (hit(3)) p.menuOpen ? closeMenu() : openMenu();
    else if (hit(4)) stepQueue(-1);
    else if (hit(5)) stepQueue(1);
    else if (hit(8)) p.mini ? exitMini() : enterMini();
    else if (hit(9)) toggleFullscreen();
    else if (hit(12)) volumeBy(0.05);
    else if (hit(13)) volumeBy(-0.05);
    else if (hit(14)) nudge(-10);
    else if (hit(15)) nudge(10);
    prev = pressed;
  }, 90);
}
