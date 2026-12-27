// Player preferences in Settings (features 3 + 10): default speed,
// default aspect ratio, subtitle style with a live preview, and the
// preferred audio language / always-original choice.
//
// One store, the player's own: every value lives in
// `youtube.player.prefs`, the same object yt-chrome.js already reads
// at build (speed / aspect / subStyle / subPos) and the backup
// allowlist already carries. Settings writes here and dispatches
// `yt:player-prefs`; the chrome and the engine listen and apply to
// the video on screen, so a change is never "restart to apply".
//
// `audioPref` is "original" (the default: every video starts on its
// Original track, Shihab's standing rule) or a language code. A
// language pick is explicit, so the engine may start a video on that
// dub when the video has one, and falls back to Original when it
// does not. The remembered per-video pick (yt.audio-language) stays
// recorded-only and is never auto-applied.

import { SPEEDS, normalizeSpeed, formatSpeed } from "./yt-speed.js";

export const PLAYER_PREFS_KEY = "youtube.player.prefs";
export const PLAYER_PREFS_EVENT = "yt:player-prefs";

/* Mirrors yt-chrome.js SPEEDS / ASPECTS / SUB_* (the player popup's
 * own lists). yt-player-prefs.test.mjs asserts they stay equal, so
 * Settings can never offer a value the player does not understand. */
export const PREF_SPEEDS = SPEEDS;
export const PREF_ASPECTS = [
  ["fit", "Fit Screen"],
  ["stretch", "Stretch"],
  ["crop", "Crop"],
  ["16:9", "16:9"],
  ["4:3", "4:3"],
  ["21:9", "21:9"],
];
export const PREF_SUB_SIZES = [["s", "S", 16], ["m", "M", 19], ["l", "L", 23], ["xl", "XL", 28]];
export const PREF_SUB_COLORS = [
  ["white", "White", "#ffffff"], ["yellow", "Yellow", "#ffe14d"],
  ["cyan", "Cyan", "#7ee8ff"], ["green", "Green", "#a6f28f"],
];
export const PREF_SUB_EDGES = [
  ["off", "None", "none"],
  ["shadow", "Shadow", "0 0.1em 0.24em rgba(0, 0, 0, 0.92)"],
  ["outline", "Outline", "-0.055em -0.055em 0 #000, 0.055em -0.055em 0 #000, -0.055em 0.055em 0 #000, 0.055em 0.055em 0 #000, 0 0 0.09em rgba(0, 0, 0, 0.8)"],
];
export const PREF_SUB_BGS = [["off", "Off", "transparent"], ["soft", "Box", "rgba(0, 0, 0, 0.55)"], ["solid", "Solid", "#000"]];
export const PREF_SUB_POSITIONS = [64, 72, 80, 84, 88, 92];

/** Languages YouTube commonly offers as alternate audio / AI dubs.
 *  A stored code outside this list still renders (labelled by code)
 *  so a backup from another build never silently resets the pick. */
export const AUDIO_LANGUAGES = [
  ["en", "English"], ["bn", "Bengali"], ["hi", "Hindi"], ["ur", "Urdu"],
  ["es", "Spanish"], ["pt", "Portuguese"], ["fr", "French"], ["de", "German"],
  ["it", "Italian"], ["ja", "Japanese"], ["ko", "Korean"], ["ar", "Arabic"],
  ["ru", "Russian"], ["id", "Indonesian"], ["tr", "Turkish"], ["ta", "Tamil"],
  ["te", "Telugu"], ["ml", "Malayalam"], ["mr", "Marathi"], ["pa", "Punjabi"],
];

export const DEFAULT_PLAYER_PREFS = {
  speed: 1,
  aspect: "fit",
  subStyle: { size: "m", color: "white", edge: "shadow", bg: "soft" },
  subPos: 84,
  audioPref: "original",
};

const pick = (options, value, fallback) =>
  options.some(([v]) => v === value) ? value : fallback;

/** Validates a raw prefs object (stored JSON, backup, hand-edited)
 *  into the shape Settings and the player rely on. Unknown values
 *  fall back to the defaults, never through to the player. */
export function normalizePlayerPrefs(raw) {
  const p = raw && typeof raw === "object" ? raw : {};
  const st = p.subStyle && typeof p.subStyle === "object" ? p.subStyle : {};
  const audio = typeof p.audioPref === "string" ? p.audioPref.trim().toLowerCase() : "";
  return {
    speed: normalizeSpeed(p.speed, DEFAULT_PLAYER_PREFS.speed),
    aspect: pick(PREF_ASPECTS, p.aspect, DEFAULT_PLAYER_PREFS.aspect),
    subStyle: {
      size: pick(PREF_SUB_SIZES, st.size, DEFAULT_PLAYER_PREFS.subStyle.size),
      color: pick(PREF_SUB_COLORS, st.color, DEFAULT_PLAYER_PREFS.subStyle.color),
      edge: pick(PREF_SUB_EDGES, st.edge, DEFAULT_PLAYER_PREFS.subStyle.edge),
      bg: pick(PREF_SUB_BGS, st.bg, DEFAULT_PLAYER_PREFS.subStyle.bg),
    },
    subPos: Number.isFinite(Number(p.subPos)) && p.subPos !== "" && p.subPos != null
      ? Math.max(8, Math.min(92, Math.round(Number(p.subPos))))
      : DEFAULT_PLAYER_PREFS.subPos,
    // "original" or a bare language code (letters, optional region).
    audioPref: audio === "original" || /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(audio)
      ? audio
      : DEFAULT_PLAYER_PREFS.audioPref,
  };
}

function defaultStore() {
  try { return localStorage; } catch { return null; }
}

export function readPlayerPrefs(store = defaultStore()) {
  try { return normalizePlayerPrefs(JSON.parse(store?.getItem(PLAYER_PREFS_KEY) || "{}")); }
  catch { return normalizePlayerPrefs(null); }
}

/** Merges `patch` into the stored prefs object, preserving every
 *  other key the player keeps there (volume, muted, captions…).
 *  Returns the normalized prefs now in effect. */
export function savePlayerPrefs(patch, store = defaultStore()) {
  let raw = {};
  try { raw = JSON.parse(store?.getItem(PLAYER_PREFS_KEY) || "{}") || {}; } catch { raw = {}; }
  const next = { ...raw, ...(patch || {}) };
  if (patch?.subStyle) next.subStyle = { ...(raw.subStyle || {}), ...patch.subStyle };
  try { store?.setItem(PLAYER_PREFS_KEY, JSON.stringify(next)); } catch { /* private mode */ }
  return normalizePlayerPrefs(next);
}

/** The language a fresh video should start on, or null for the
 *  always-original default (the engine then picks Original). */
export function preferredAudioLanguage(prefs) {
  const p = normalizePlayerPrefs(prefs);
  return p.audioPref === "original" ? null : p.audioPref;
}

const baseLang = (code) => String(code || "").trim().toLowerCase().replace("_", "-").split("-")[0];

/**
 * Which of a video's audio tracks the preference selects: the
 * preferred language when the video has it (region variants match
 * their base language, so "hi" finds "hi-IN"), otherwise the
 * Original track, otherwise the first non-dub, otherwise the first.
 * Null when the video has no tracks at all.
 */
export function pickPreferredAudioTrack(tracks, audioPref) {
  const list = Array.isArray(tracks) ? tracks.filter(Boolean) : [];
  if (!list.length) return null;
  const want = baseLang(audioPref);
  if (want && want !== "original") {
    const hit = list.find((t) => baseLang(t.language || t.languageCode) === want);
    if (hit) return hit;
  }
  return list.find((t) => t.isOriginal) || list.find((t) => !t.isAutoDubbed) || list[0];
}

/** Inline style for the Settings preview cue, from the same values
 *  cueStyleCss paints on the real ::cue. Preview font sizes are
 *  fixed px (the frame is a fixed height); position maps the
 *  player's subPos % (from the top) to a bottom offset. */
export function subtitlePreviewStyle(prefs) {
  const p = normalizePlayerPrefs(prefs);
  const size = (PREF_SUB_SIZES.find(([v]) => v === p.subStyle.size) || PREF_SUB_SIZES[1])[2];
  const color = (PREF_SUB_COLORS.find(([v]) => v === p.subStyle.color) || PREF_SUB_COLORS[0])[2];
  const edge = (PREF_SUB_EDGES.find(([v]) => v === p.subStyle.edge) || PREF_SUB_EDGES[1])[2];
  const bg = (PREF_SUB_BGS.find(([v]) => v === p.subStyle.bg) || PREF_SUB_BGS[1])[2];
  return `font-size:${size}px;color:${color};background-color:${bg};text-shadow:${edge};bottom:${100 - p.subPos}%;`;
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const select = (id, label, options, current) =>
  `<select id="${id}" class="yt-stg-select" aria-label="${esc(label)}">` +
  options.map(([value, text]) =>
    `<option value="${esc(value)}"${String(value) === String(current) ? " selected" : ""}>${esc(text)}</option>`
  ).join("") +
  `</select>`;

const row = (title, hint, control) =>
  `<div class="stg-row"><span class="pf-sw-text"><b>${esc(title)}</b>` +
  (hint ? `<em>${esc(hint)}</em>` : "") +
  `</span><span class="stg-ctl">${control}</span></div>`;

/** The Player section for Settings → Playback: default speed and
 *  aspect, preferred audio, and subtitle style with live preview.
 *  Values come from the stored prefs unless `prefs` is passed. */
export function renderPlayerPrefsSection(prefs) {
  const p = prefs ? normalizePlayerPrefs(prefs) : readPlayerPrefs();
  const audioOptions = [["original", "Always original"],
    ...AUDIO_LANGUAGES];
  if (p.audioPref !== "original" && !AUDIO_LANGUAGES.some(([v]) => v === p.audioPref)) {
    audioOptions.push([p.audioPref, p.audioPref]);
  }
  const positions = [...new Set([...PREF_SUB_POSITIONS, p.subPos])].sort((a, b) => a - b)
    .map((v) => [v, v === 84 ? "Default (84%)" : v < 84 ? `${v}% (higher)` : `${v}% (lower)`]);
  return (
    `<section class="stg-section"><div class="stg-section-head"><h3>Player</h3></div>` +
    `<div class="stg-card">` +
    row("Default playback speed",
      "Videos start at this speed. Changing it here also applies to the video playing now.",
      select("yt-pp-speed", "Default playback speed",
        [...PREF_SPEEDS, ...(PREF_SPEEDS.includes(p.speed) ? [] : [p.speed])]
          .map((s) => [s, s === 1 ? "Normal (1x)" : formatSpeed(s)]), p.speed) +
      `<span class="yt-pp-custom-speed"><input id="yt-pp-speed-custom" type="number" min="0.1" max="8" step="0.05" value="${p.speed}" aria-label="Custom default speed, 0.1 to 8" title="Custom speed (0.1-8)"><span>x</span>` +
      `<button id="yt-pp-speed-apply" type="button">Apply</button></span>`) +
    `<div class="stg-divider"></div>` +
    row("Default aspect ratio",
      "Fit shows the whole picture. Crop is the only mode that cuts the edges.",
      select("yt-pp-aspect", "Default aspect ratio", PREF_ASPECTS, p.aspect)) +
    `<div class="stg-divider"></div>` +
    row("Preferred audio language",
      "Always original starts every video on its original voice. Pick a language to start on that dub when the video has one; videos without it stay on the original.",
      select("yt-pp-audio", "Preferred audio language", audioOptions, p.audioPref)) +
    `</div>` +
    `<div class="stg-card">` +
    row("Subtitle size", "", select("yt-pp-sub-size", "Subtitle size",
      PREF_SUB_SIZES.map(([v, t]) => [v, t]), p.subStyle.size)) +
    `<div class="stg-divider"></div>` +
    row("Subtitle colour", "", select("yt-pp-sub-color", "Subtitle colour",
      PREF_SUB_COLORS.map(([v, t]) => [v, t]), p.subStyle.color)) +
    `<div class="stg-divider"></div>` +
    row("Subtitle outline", "", select("yt-pp-sub-edge", "Subtitle outline",
      PREF_SUB_EDGES.map(([v, t]) => [v, t]), p.subStyle.edge)) +
    `<div class="stg-divider"></div>` +
    row("Subtitle backdrop", "", select("yt-pp-sub-bg", "Subtitle backdrop",
      PREF_SUB_BGS.map(([v, t]) => [v, t]), p.subStyle.bg)) +
    `<div class="stg-divider"></div>` +
    row("Subtitle position", "The percentage is measured from the top: lower percentages move the line up the picture.",
      select("yt-pp-sub-pos", "Subtitle position", positions, p.subPos)) +
    `<div class="stg-sub-preview-row"><div class="stg-sub-preview" id="yt-pp-preview">` +
    `<span class="stg-sub-preview-tag">Subtitle preview</span>` +
    `<span class="stg-sub-preview-line" id="yt-pp-cue" style="${esc(subtitlePreviewStyle(p))}">` +
    `The quick brown fox jumps over the lazy dog</span>` +
    `</div></div>` +
    `</div></section>`
  );
}

/**
 * Wires the section's controls under `root`: every change saves to
 * youtube.player.prefs, repaints the preview at once, and dispatches
 * yt:player-prefs so the player on screen applies it live.
 */
export function wirePlayerPrefsSection(root, { store, onChange } = {}) {
  if (!root?.querySelector) return null;
  const apply = (patch) => {
    const prefs = savePlayerPrefs(patch, store);
    const cue = root.querySelector("#yt-pp-cue");
    if (cue) cue.setAttribute("style", subtitlePreviewStyle(prefs));
    try { window.dispatchEvent(new CustomEvent(PLAYER_PREFS_EVENT, { detail: patch })); } catch { /* node */ }
    onChange?.(prefs);
    return prefs;
  };
  const on = (id, fn) => root.querySelector(id)?.addEventListener("change", (e) => fn(e.target.value));
  on("#yt-pp-speed", (v) => apply({ speed: normalizeSpeed(v) }));
  const customSpeed = root.querySelector("#yt-pp-speed-custom");
  const applyCustom = () => { if (customSpeed) apply({ speed: normalizeSpeed(customSpeed.value) }); };
  root.querySelector("#yt-pp-speed-apply")?.addEventListener("click", applyCustom);
  customSpeed?.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); applyCustom(); } });
  on("#yt-pp-aspect", (v) => apply({ aspect: v }));
  on("#yt-pp-audio", (v) => apply({ audioPref: v }));
  on("#yt-pp-sub-size", (v) => apply({ subStyle: { size: v } }));
  on("#yt-pp-sub-color", (v) => apply({ subStyle: { color: v } }));
  on("#yt-pp-sub-edge", (v) => apply({ subStyle: { edge: v } }));
  on("#yt-pp-sub-bg", (v) => apply({ subStyle: { bg: v } }));
  on("#yt-pp-sub-pos", (v) => apply({ subPos: Number(v) || 84 }));
  return readPlayerPrefs(store);
}
