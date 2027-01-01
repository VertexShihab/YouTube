// RVX-derived player / mini player / Shorts / Hide preferences.
//
// Settings > Player, Mini player, Shorts and Hide write here; the
// player chrome, home feed, Shorts player and watch page read the
// same store. Persisted as one JSON object in localStorage under
// youtube.rvx (separate from youtube.player.prefs so the player's
// existing normalization and backup shape stay untouched).
//
// Every value maps to a setting from the RVX APK's own settings
// definition (assets/reseam/rvx-patches/settings.json) that makes
// sense for our HTML player; RVX-only Android internals (ExoPlayer
// player type, cast, sponsor-blocking internals, system brightness)
// are deliberately left out.
//
// CSS-driven hides are applied as classes on <html> (rvx-*), so a
// change is live everywhere without re-rendering the page; the
// player listens for the yt:rvx event for the behavioural ones.

export const RVX_KEY = "youtube.rvx";
export const RVX_EVENT = "yt:rvx";

export const RVX_DEFAULTS = {
  // --- Player (RVX player / player buttons / seekbar) ---
  loopVideo: false,            // revanced_overlay_button_always_repeat
  ambientMode: false,          // player ambient glow (Android popup; off = no perf cost)
  stableVolume: false,         // volume normalization (compressor, proxy/MSE streams)
  onTheGo: false,              // background audio (On-the-go in the player popup)
  skipSilence: false,          // NewPipe skip silence (analyser + rate boost, proxy/MSE)
  audioOnly: false,            // NewPipe audio-only: audio stream only, no video bytes
  playbackCache: true,         // NewPipe disk cache: proxy spans cached, seek-back instant
  pitchSemitones: 0,           // NewPipe pitch control, -6..+6 semitones (WSOLA worklet)
  skipAutoplayCountdown: false, // revanced_skip_autoplay_countdown
  speedOverlay: true,          // revanced_disable_speed_overlay = false
  speedOverlayValue: 2,        // revanced_speed_overlay_value
  expandDescription: false,    // revanced_expand_video_description
  hideRelated: false,          // revanced_hide_related_videos
  hideComments: false,         // revanced_hide_comments_section
  brightness: 100,             // in-player dim (swipe left zone)
  hideCaptionsBtn: false,      // revanced_hide_player_captions_button
  hideDownloadBtn: false,      // action bar / player download button
  hidePrevNext: false,         // revanced_hide_player_previous_next_button
  hideFullscreenBtn: false,    // revanced_hide_player_fullscreen_button
  hideSettingsBtn: false,
  hideTime: false,             // revanced_hide_time_stamp
  hideSeekbar: false,          // revanced_hide_seekbar
  hideSeekMarks: false,        // revanced_disable_seekbar_chapters (marks)
  // --- Gestures (RVX swipe controls + double tap) ---
  swipeControls: true,         // revanced_swipe_* zones
  swipeBrightness: true,       // left-half vertical swipe
  swipeVolume: true,           // right-half vertical swipe
  doubleTapSeek: true,
  // --- SponsorBlock / Return YouTube Dislike ---
  returnDislike: true,         // dislike count from RYD API
  // --- Start page / navigation chrome ---
  startPage: "home",           // home | subscriptions | shorts
  hideNavLabels: false,        // bottom nav text labels
  hideCreateBtn: false,        // top-bar Create (video) button
  copyLongPress: true,         // long-press title/comment to copy
  hideShortsHome: false,       // Shorts shelf on Home only
  hideShortsSubs: false,       // Shorts in Subscriptions only
  hideShortsSearch: false,     // Shorts in Search only
  // --- Mini player (RVX miniplayer) ---
  miniStyle: "modern",         // revanced_miniplayer_type (modern | classic)
  miniWidth: 360,              // revanced_miniplayer_width_dip
  miniRounded: true,           // revanced_miniplayer_rounded_corners
  miniGlass: true,             // revanced_miniplayer_glass
  miniHideTitle: false,        // revanced_miniplayer_hide_title
  miniHideExtras: false,       // hide up-next + PiP buttons on the mini bar
  miniDrag: true,              // revanced_miniplayer_drag_and_drop
  miniDoubleTapExpand: true,   // revanced_miniplayer_double_tap_action
  miniSwipeDismiss: true,      // swipe down closes the mini card
  // --- Shorts (RVX shorts / shorts player) ---
  hideShorts: false,
  shortsOpenInPlayer: false,
  shortsLoop: true,
  shortsHideButtons: false,
  // --- Hide (RVX feed / comments / navigation / action buttons) ---
  hideChips: false,            // revanced_hide_chips_shelf
  hideContinueWatching: false,
  hideLive: false,             // revanced_hide_live_streams
  hideSearchSuggestions: false,
  hideNavShorts: false,
  hideNavSubscriptions: false,
  hideNavLibrary: false,
  hideNavHistory: false,
  hideNavDownloads: false,
  hideNavProfile: false,
  hideActionLike: false,       // revanced_hide_like_button
  hideActionDislike: false,    // revanced_hide_dislike_button
  hideActionShare: false,      // revanced_hide_share_button
  hideActionSave: false,       // revanced_hide_playlist_button
  hideActionDownload: false,   // revanced_hide_download_button
};

// Boolean preference -> <html> class used by styles-rvx.css.
export const RVX_CLASSES = {
  hideCaptionsBtn: "rvx-hide-pp-captions",
  hideDownloadBtn: "rvx-hide-pp-download",
  hidePrevNext: "rvx-hide-pp-prevnext",
  hideFullscreenBtn: "rvx-hide-pp-fullscreen",
  hideSettingsBtn: "rvx-hide-pp-settings",
  hideTime: "rvx-hide-time",
  hideSeekbar: "rvx-hide-seekbar",
  hideSeekMarks: "rvx-hide-seek-marks",
  hideRelated: "rvx-hide-related",
  hideComments: "rvx-hide-comments",
  expandDescription: "rvx-expand-desc",
  hideShorts: "rvx-hide-shorts",
  shortsHideButtons: "rvx-shorts-no-buttons",
  hideChips: "rvx-hide-chips",
  hideContinueWatching: "rvx-hide-continue",
  hideSearchSuggestions: "rvx-hide-suggest",
  hideNavShorts: "rvx-hide-nav-shorts",
  hideNavSubscriptions: "rvx-hide-nav-subs",
  hideNavLibrary: "rvx-hide-nav-library",
  hideNavHistory: "rvx-hide-nav-history",
  hideNavDownloads: "rvx-hide-nav-downloads",
  hideNavProfile: "rvx-hide-nav-profile",
  hideActionLike: "rvx-hide-act-like",
  hideActionDislike: "rvx-hide-act-dislike",
  hideActionShare: "rvx-hide-act-share",
  hideActionSave: "rvx-hide-act-save",
  hideActionDownload: "rvx-hide-act-download",
  hideNavLabels: "rvx-hide-nav-labels",
  hideCreateBtn: "rvx-hide-create",
  hideShortsHome: "rvx-hide-shorts-home",
  hideShortsSubs: "rvx-hide-shorts-subs",
  hideShortsSearch: "rvx-hide-shorts-search",
  miniHideTitle: "rvx-mini-no-title",
  miniHideExtras: "rvx-mini-no-extras",
};

export const MINI_STYLES = ["modern", "classic"];
export const START_PAGES = ["home", "subscriptions", "shorts"];
export const SPEED_OVERLAY_VALUES = [1.5, 2, 2.5, 3];
const BOOL_KEYS = Object.keys(RVX_DEFAULTS).filter((k) => typeof RVX_DEFAULTS[k] === "boolean");
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** Validate a stored/partial object into the full RVX pref shape. Pure. */
export function normalizeRvx(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const out = { ...RVX_DEFAULTS };
  for (const k of BOOL_KEYS) if (typeof r[k] === "boolean") out[k] = r[k];
  out.speedOverlayValue = SPEED_OVERLAY_VALUES.includes(Number(r.speedOverlayValue))
    ? Number(r.speedOverlayValue)
    : RVX_DEFAULTS.speedOverlayValue;
  const bright = Number(r.brightness);
  out.brightness = Number.isFinite(bright) && r.brightness !== "" && r.brightness != null
    ? Math.round(clamp(bright, 20, 100))
    : RVX_DEFAULTS.brightness;
  const width = Number(r.miniWidth);
  out.miniWidth = Number.isFinite(width) && r.miniWidth !== "" && r.miniWidth != null
    ? Math.round(clamp(width, 220, 520))
    : RVX_DEFAULTS.miniWidth;
  const pitch = Number(r.pitchSemitones);
  out.pitchSemitones = Number.isFinite(pitch) && r.pitchSemitones !== "" && r.pitchSemitones != null
    ? Math.round(clamp(pitch, -6, 6))
    : RVX_DEFAULTS.pitchSemitones;
  out.miniStyle = MINI_STYLES.includes(r.miniStyle) ? r.miniStyle : RVX_DEFAULTS.miniStyle;
  out.startPage = START_PAGES.includes(r.startPage) ? r.startPage : RVX_DEFAULTS.startPage;
  return out;
}

function storage() {
  try { return localStorage; } catch { return null; }
}

export function getRvx(store = storage()) {
  try {
    const raw = store?.getItem(RVX_KEY);
    if (!raw) return { ...RVX_DEFAULTS };
    return normalizeRvx(JSON.parse(raw));
  } catch {
    return { ...RVX_DEFAULTS };
  }
}

/** Classes + CSS vars the <html> element carries for a pref set. Pure. */
export function rvxClassState(prefs) {
  const p = normalizeRvx(prefs);
  const on = [];
  for (const [key, cls] of Object.entries(RVX_CLASSES)) if (p[key]) on.push(cls);
  if (!p.miniRounded) on.push("rvx-mini-square");
  if (!p.miniGlass) on.push("rvx-mini-no-glass");
  if (p.miniStyle === "classic") on.push("rvx-mini-classic");
  return { classes: on, miniWidth: p.miniWidth, brightness: p.brightness };
}

/** Paint the class/vars state onto <html>. */
export function applyRvx(prefs = getRvx()) {
  if (typeof document === "undefined" || !document.documentElement) return;
  const root = document.documentElement;
  const state = rvxClassState(prefs);
  const all = new Set([...Object.values(RVX_CLASSES), "rvx-mini-square", "rvx-mini-no-glass", "rvx-mini-classic"]);
  try {
    for (const cls of all) root.classList?.toggle?.(cls, state.classes.includes(cls));
    root.style?.setProperty?.("--mini-w", `${state.miniWidth}px`);
  } catch { /* ignore */ }
}

/** Merge a patch, persist, repaint and notify listeners (yt:rvx). */
export function setRvx(patch, store = storage()) {
  const next = normalizeRvx({ ...getRvx(store), ...(patch || {}) });
  try { store?.setItem(RVX_KEY, JSON.stringify(next)); } catch { /* private mode */ }
  applyRvx(next);
  try {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent(RVX_EVENT, { detail: next }));
    }
  } catch { /* ignore */ }
  return next;
}

if (typeof document !== "undefined" && document.documentElement) {
  applyRvx();
}
