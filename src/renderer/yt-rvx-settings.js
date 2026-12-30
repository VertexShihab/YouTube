// Settings pages for the RVX-derived features: Player, Mini player,
// Shorts and Hide. The options come from the RVX APK's own settings
// definition (assets/reseam/rvx-patches/settings.json) — only the ones
// that make sense for our HTML player / feed are offered here.
//
// Every control carries a data-rvx-* hook; wireRvxPage() saves through
// rvx-prefs.js (localStorage youtube.rvx) and the change is live at
// once (CSS classes on <html> + the yt:rvx event for behaviour).

import {
  RVX_DEFAULTS, getRvx, setRvx, MINI_STYLES, SPEED_OVERLAY_VALUES,
} from "./rvx-prefs.js";
import { formatSpeed } from "./yt-speed.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const row = (title, hint, control) =>
  `<div class="stg-row"><span class="pf-sw-text"><b>${esc(title)}</b>` +
  (hint ? `<em>${esc(hint)}</em>` : "") +
  `</span><span class="stg-ctl">${control}</span></div>`;

const section = (title, inner, note = "") =>
  `<section class="stg-section"><div class="stg-section-head"><h3>${esc(title)}</h3></div>` +
  `<div class="stg-card">${inner}</div>` +
  (note ? `<p class="stg-section-note">${esc(note)}</p>` : "") +
  `</section>`;

const toggle = (key, title, hint, p) =>
  `<label class="stg-row stg-row-toggle"><span class="pf-sw-text"><b>${esc(title)}</b>` +
  (hint ? `<em>${esc(hint)}</em>` : "") +
  `</span><span class="stg-ctl"><span class="pf-sw stg-sw"><input type="checkbox" id="rvx-${key}" data-rvx-toggle="${key}"${p[key] ? " checked" : ""} /><span class="track"></span></span></span></label>`;

const select = (key, title, hint, options, p, numeric = false) =>
  row(title, hint,
    `<select id="rvx-${key}" class="yt-stg-select" data-rvx-select="${key}"${numeric ? ' data-rvx-type="number"' : ""} aria-label="${esc(title)}">` +
    options.map(([value, label]) =>
      `<option value="${esc(value)}"${String(value) === String(p[key]) ? " selected" : ""}>${esc(label)}</option>`).join("") +
    `</select>`);

const range = (key, title, hint, min, max, step, p, unit = "") =>
  row(title, hint,
    `<span class="brd-size-ctl"><input type="range" id="rvx-${key}" min="${min}" max="${max}" step="${step}" value="${p[key]}" data-rvx-range="${key}" data-rvx-unit="${esc(unit)}" aria-label="${esc(title)}" /><output data-rvx-out="${key}">${p[key]}${esc(unit)}</output></span>`);

const divider = `<div class="stg-divider"></div>`;

/** Settings > Player (RVX Player, Player buttons, Seekbar, Swipe controls). */
export function renderRvxPlayerPage() {
  const p = getRvx();
  return (
    section(
      "Player",
      toggle("loopVideo", "Always repeat", "Loops the video instead of ending it — no Up next countdown.", p) + divider +
        toggle("skipAutoplayCountdown", "Skip autoplay countdown", "When a video ends, plays the next one straight away instead of showing the 5-second Up next card.", p) + divider +
        toggle("speedOverlay", "Hold for 2x speed", "Press and hold on the video to temporarily play at the speed below; release to go back.", p) + divider +
        select("speedOverlayValue", "Hold speed", "Speed used while holding on the video.", SPEED_OVERLAY_VALUES.map((v) => [v, formatSpeed(v)]), p, true) + divider +
        toggle("expandDescription", "Always expand description", "Shows the full description under the video without the “…more” button.", p) + divider +
        toggle("hideRelated", "Hide related videos", "Hides the Up next column beside the video.", p) + divider +
        toggle("hideComments", "Hide comments", "Hides the comments section under the video.", p) + divider +
        range("brightness", "Video brightness", "Dims the picture inside the player (20–100%). Swiping up or down on the left side of the video also changes it.", 20, 100, 5, p, "%")
    ) +
    section(
      "Player buttons",
      toggle("hideCaptionsBtn", "Hide captions button", "Hides the CC button in the player.", p) + divider +
        toggle("hideDownloadBtn", "Hide download button", "Hides the download button in the player bar.", p) + divider +
        toggle("hidePrevNext", "Hide previous / next buttons", "Hides the queue previous and next buttons in the player bar.", p) + divider +
        toggle("hideFullscreenBtn", "Hide fullscreen button", "Hides the fullscreen button in the player bar.", p) + divider +
        toggle("hideSettingsBtn", "Hide settings button", "Hides the playback settings gear in the player.", p)
    ) +
    section(
      "Seekbar",
      toggle("hideTime", "Hide time", "Hides the elapsed and total time beside the seekbar.", p) + divider +
        toggle("hideSeekbar", "Hide seekbar", "Hides the seekbar row completely. Arrow keys and double-tap still seek.", p) + divider +
        toggle("hideSeekMarks", "Hide chapter marks", "Hides the chapter / sponsor marks drawn on the seekbar.", p)
    ) +
    section(
      "Swipe and tap gestures",
      toggle("swipeControls", "Swipe controls", "On touch screens: swipe up or down on the left half of the video for brightness and on the right half for volume; swipe left or right along the top half to seek and along the bottom half to change speed.", p) + divider +
        toggle("doubleTapSeek", "Double-tap to seek", "Double-tap the left or right side of the video to skip 10 seconds; double-tap the middle to play or pause.", p)
    )
  );
}

/** Settings > Mini player (RVX Miniplayer). */
export function renderRvxMiniPlayerPage() {
  const p = getRvx();
  return (
    section(
      "Mini player",
      select("miniStyle", "Mini player style", "Modern is the full card with title and buttons. Classic is a compact bar with just the essential controls.", [["modern", "Modern"], ["classic", "Classic"]], p) + divider +
        range("miniWidth", "Mini player width", "Width of the floating mini card (height follows at 16:9).", 220, 520, 10, p, "px") + divider +
        toggle("miniRounded", "Rounded corners", "Rounds the corners of the mini card.", p) + divider +
        toggle("miniGlass", "Glass bar", "Frosted glass controls on the mini card.", p) + divider +
        toggle("miniHideTitle", "Hide title", "Hides the video title on the mini bar.", p) + divider +
        toggle("miniHideExtras", "Hide up-next and PiP buttons", "Keeps only play, expand and close on the mini bar.", p) + divider +
        toggle("miniDrag", "Drag to move", "Drag the mini card by its bar; the last position is remembered.", p) + divider +
        toggle("miniDoubleTapExpand", "Double-tap to expand", "Double-tap the mini card to return to the full player.", p) + divider +
        toggle("miniSwipeDismiss", "Swipe down to close", "On touch screens, swipe down on the mini card to close the player.", p)
    )
  );
}

/** Settings > Shorts (RVX Shorts / Shorts player). */
export function renderRvxShortsPage() {
  const p = getRvx();
  return (
    section(
      "Shorts",
      toggle("hideShorts", "Hide Shorts", "Removes Shorts shelves and Shorts cards from the home feed.", p) + divider +
        toggle("shortsOpenInPlayer", "Open Shorts in the normal player", "Short cards open in the watch player instead of the Shorts snap player.", p) + divider +
        toggle("shortsLoop", "Loop Shorts", "Replays the current Short instead of moving to the next one.", p) + divider +
        toggle("shortsHideButtons", "Hide Shorts buttons", "Hides the like, dislike, comments, save and share rail in the Shorts player.", p)
    )
  );
}

/** Settings > Hide (RVX Hide feed / comments / navigation / action buttons). */
export function renderRvxHidePage() {
  const p = getRvx();
  return (
    section(
      "Home feed",
      toggle("hideChips", "Hide category chips", "Hides the filter chips row on the home feed.", p) + divider +
        toggle("hideContinueWatching", "Hide Continue watching", "Hides the Continue watching shelf on the home feed.", p) + divider +
        toggle("hideLive", "Hide live streams", "Removes live videos from the home feed.", p)
    ) +
    section(
      "Comments",
      toggle("hideComments", "Hide comments", "Hides the comments section under the video.", p)
    ) +
    section(
      "Search",
      toggle("hideSearchSuggestions", "Hide search suggestions", "Stops the suggestion list from showing under the search box.", p)
    ) +
    section(
      "Navigation bar",
      toggle("hideNavShorts", "Hide Shorts", "Removes Shorts from the sidebar.", p) + divider +
        toggle("hideNavSubscriptions", "Hide Subscriptions", "Removes Subscriptions from the sidebar.", p) + divider +
        toggle("hideNavLibrary", "Hide Library", "Removes Library from the sidebar.", p) + divider +
        toggle("hideNavHistory", "Hide History", "Removes History from the sidebar.", p) + divider +
        toggle("hideNavDownloads", "Hide Downloads", "Removes Downloads from the sidebar.", p) + divider +
        toggle("hideNavProfile", "Hide Profile", "Removes Profile from the sidebar.", p)
    ) +
    section(
      "Video action buttons",
      toggle("hideActionLike", "Hide Like", "Hides the Like pill under the video.", p) + divider +
        toggle("hideActionDislike", "Hide Dislike", "Hides the Dislike pill under the video.", p) + divider +
        toggle("hideActionShare", "Hide Share", "Hides the Share pill under the video.", p) + divider +
        toggle("hideActionSave", "Hide Save", "Hides the Save pill under the video.", p) + divider +
        toggle("hideActionDownload", "Hide Download", "Hides the Download pill under the video.", p)
    )
  );
}

/** Search index rows for the new pages. */
export const RVX_SETTINGS_INDEX = [
  { page: "player", label: "Always repeat", hint: "loop video repeat" },
  { page: "player", label: "Skip autoplay countdown", hint: "next video up next autoplay" },
  { page: "player", label: "Hold for 2x speed", hint: "speed overlay long press hold" },
  { page: "player", label: "Always expand description", hint: "description more" },
  { page: "player", label: "Hide related videos", hint: "up next sidebar related" },
  { page: "player", label: "Hide comments", hint: "comments section" },
  { page: "player", label: "Video brightness", hint: "dim screen brightness" },
  { page: "player", label: "Hide captions button", hint: "player buttons cc subtitles" },
  { page: "player", label: "Hide download button", hint: "player buttons download" },
  { page: "player", label: "Hide previous / next buttons", hint: "player buttons queue" },
  { page: "player", label: "Hide fullscreen button", hint: "player buttons fullscreen" },
  { page: "player", label: "Hide settings button", hint: "player buttons gear" },
  { page: "player", label: "Hide time", hint: "seekbar time elapsed duration" },
  { page: "player", label: "Hide seekbar", hint: "seekbar progress bar" },
  { page: "player", label: "Hide chapter marks", hint: "seekbar chapters sponsor marks" },
  { page: "player", label: "Swipe controls", hint: "gestures swipe brightness volume seek speed touch" },
  { page: "player", label: "Double-tap to seek", hint: "gestures double tap skip 10 seconds" },
  { page: "miniplayer", label: "Mini player style", hint: "mini player modern classic" },
  { page: "miniplayer", label: "Mini player width", hint: "mini player size width" },
  { page: "miniplayer", label: "Rounded corners", hint: "mini player corners radius" },
  { page: "miniplayer", label: "Glass bar", hint: "mini player glass blur" },
  { page: "miniplayer", label: "Hide title", hint: "mini player title" },
  { page: "miniplayer", label: "Hide up-next and PiP buttons", hint: "mini player buttons" },
  { page: "miniplayer", label: "Drag to move", hint: "mini player drag position move" },
  { page: "miniplayer", label: "Double-tap to expand", hint: "mini player expand" },
  { page: "miniplayer", label: "Swipe down to close", hint: "mini player dismiss close swipe" },
  { page: "shorts", label: "Hide Shorts", hint: "shorts shelf feed hide" },
  { page: "shorts", label: "Open Shorts in the normal player", hint: "shorts watch player" },
  { page: "shorts", label: "Loop Shorts", hint: "shorts loop repeat" },
  { page: "shorts", label: "Hide Shorts buttons", hint: "shorts like comments share rail" },
  { page: "hide", label: "Hide category chips", hint: "feed chips filters" },
  { page: "hide", label: "Hide Continue watching", hint: "feed continue watching shelf" },
  { page: "hide", label: "Hide live streams", hint: "feed live" },
  { page: "hide", label: "Hide comments", hint: "comments section" },
  { page: "hide", label: "Hide search suggestions", hint: "search suggest" },
  { page: "hide", label: "Hide Shorts", hint: "navigation bar shorts sidebar" },
  { page: "hide", label: "Hide Subscriptions", hint: "navigation bar subscriptions sidebar" },
  { page: "hide", label: "Hide Library", hint: "navigation bar library sidebar" },
  { page: "hide", label: "Hide History", hint: "navigation bar history sidebar" },
  { page: "hide", label: "Hide Downloads", hint: "navigation bar downloads sidebar" },
  { page: "hide", label: "Hide Profile", hint: "navigation bar profile sidebar" },
  { page: "hide", label: "Hide Like", hint: "action buttons like" },
  { page: "hide", label: "Hide Dislike", hint: "action buttons dislike" },
  { page: "hide", label: "Hide Share", hint: "action buttons share" },
  { page: "hide", label: "Hide Save", hint: "action buttons save playlist" },
  { page: "hide", label: "Hide Download", hint: "action buttons download" },
];

/** Wires every data-rvx-* control under `root` to the RVX pref store.
 *  Changes save and apply live — no re-render needed. */
export function wireRvxPage(root) {
  if (!root?.querySelectorAll) return;
  root.querySelectorAll("[data-rvx-toggle]").forEach((el) => {
    el.addEventListener("change", () => setRvx({ [el.dataset.rvxToggle]: !!el.checked }));
  });
  root.querySelectorAll("[data-rvx-select]").forEach((el) => {
    el.addEventListener("change", () => {
      const key = el.dataset.rvxSelect;
      setRvx({ [key]: el.dataset.rvxType === "number" ? Number(el.value) : el.value });
    });
  });
  root.querySelectorAll("[data-rvx-range]").forEach((el) => {
    const key = el.dataset.rvxRange;
    const out = root.querySelector(`[data-rvx-out="${key}"]`);
    const paint = () => {
      if (!out) return;
      const next = setRvx({ [key]: Number(el.value) });
      out.textContent = `${next[key]}${el.dataset.rvxUnit || ""}`;
    };
    el.addEventListener("input", paint);
    el.addEventListener("change", paint);
  });
}

export { RVX_DEFAULTS, MINI_STYLES };
