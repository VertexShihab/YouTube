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
import { isAndroid } from "./yt-platform.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const row = (title, hint, control, cls = "") =>
  `<div class="stg-row ${cls}"><span class="pf-sw-text"><b>${esc(title)}</b>` +
  (hint ? `<em>${esc(hint)}</em>` : "") +
  `</span><span class="stg-ctl">${control}</span></div>`;

/** Chevron subpage link (RVX: the link sits before the page's own
 *  settings). Wired by yt-settings.js via data-settings-subpage. */
export const subpageRow = (page, ret, title, hint) =>
  `<button type="button" class="stg-link-row stg-subpage-row" data-settings-subpage="${page}" data-subpage-return="${ret}">` +
  `<span class="pf-sw-text"><b>${esc(title)}</b><em>${esc(hint)}</em></span>` +
  `<span class="stg-link-chev" aria-hidden="true">›</span></button>`;

const section = (title, inner, note = "") =>
  `<section class="stg-section"><div class="stg-section-head"><h3>${esc(title)}</h3></div>` +
  `<div class="stg-card">${inner}</div>` +
  (note ? `<p class="stg-section-note">${esc(note)}</p>` : "") +
  `</section>`;

const toggle = (key, title, hint, p, disabled = false) =>
  `<label class="stg-row stg-row-toggle${disabled ? " stg-dimmed" : ""}"><span class="pf-sw-text"><b>${esc(title)}</b>` +
  (hint ? `<em>${esc(hint)}</em>` : "") +
  `<em class="stg-state">${p[key] ? "On" : "Off"}</em>` +
  `</span><span class="stg-ctl"><span class="pf-sw stg-sw"><input type="checkbox" id="rvx-${key}" data-rvx-toggle="${key}"${p[key] ? " checked" : ""}${disabled ? " disabled" : ""} /><span class="track"></span></span></span></label>`;

const select = (key, title, hint, options, p, numeric = false, disabled = false) => {
  const current = options.find(([v]) => String(v) === String(p[key]))?.[1] ?? "";
  return `<div class="stg-row stg-select-row${disabled ? " stg-dimmed" : ""}"><span class="pf-sw-text"><b>${esc(title)}</b>` +
    `<em class="stg-select-value">${esc(current)}</em>` +
    (hint ? `<em class="stg-hint">${esc(hint)}</em>` : "") +
    `</span><span class="stg-ctl"><select id="rvx-${key}" class="yt-stg-select" data-rvx-select="${key}"${numeric ? ' data-rvx-type="number"' : ""}${disabled ? " disabled" : ""} aria-label="${esc(title)}">` +
    options.map(([value, label]) =>
      `<option value="${esc(value)}"${String(value) === String(p[key]) ? " selected" : ""}>${esc(label)}</option>`).join("") +
    `</select></span></div>`;
};

const range = (key, title, hint, min, max, step, p, unit = "") =>
  `<div class="stg-row stg-slider-row"><span class="pf-sw-text"><b>${esc(title)}</b>` +
  (hint ? `<em>${esc(hint)}</em>` : "") +
  `</span><output class="stg-slider-value" data-rvx-out="${key}">${p[key]}${esc(unit)}</output>` +
  `<span class="stg-slider-ctl">` +
  `<button type="button" class="stg-step-btn" data-rvx-step="-1" data-rvx-step-for="${key}" aria-label="Decrease ${esc(title)}">−</button>` +
  `<span class="stg-slider-min">${min}${esc(unit)}</span>` +
  `<input type="range" id="rvx-${key}" min="${min}" max="${max}" step="${step}" value="${p[key]}" data-rvx-range="${key}" data-rvx-unit="${esc(unit)}" aria-label="${esc(title)}" />` +
  `<span class="stg-slider-max">${max}${esc(unit)}</span>` +
  `<button type="button" class="stg-step-btn" data-rvx-step="1" data-rvx-step-for="${key}" aria-label="Increase ${esc(title)}">+</button>` +
  `</span></div>`;

const divider = `<div class="stg-divider"></div>`;

/** Settings > Player (RVX Player, Player buttons, Seekbar).
 *  Swipe/brightness live on Swipe controls, Hide comments on Feed,
 *  Miniplayer is a subpage link before Player's own settings. */
export function renderRvxPlayerPage() {
  const p = getRvx();
  const android = isAndroid();
  return (
    (android
      ? `<section class="stg-section"><div class="stg-card">` +
        subpageRow("miniplayer", "player", "Miniplayer", "Mini player style, size and controls.") +
        `</div></section>`
      : "") +
    section(
      "Player",
      toggle("loopVideo", "Always repeat", "Loops the video instead of ending it — no Up next countdown.", p) + divider +
        toggle("skipAutoplayCountdown", "Skip autoplay countdown", "When a video ends, plays the next one straight away instead of showing the 5-second Up next card.", p) + divider +
        toggle("speedOverlay", "Hold for 2x speed", "Press and hold on the video to temporarily play at the speed below; release to go back.", p) + divider +
        select("speedOverlayValue", "Hold speed", "Speed used while holding on the video.", SPEED_OVERLAY_VALUES.map((v) => [v, formatSpeed(v)]), p, true, !p.speedOverlay) + divider +
        toggle("expandDescription", "Always expand description", "Shows the full description under the video without the “…more” button.", p) + divider +
        toggle("hideRelated", "Hide related videos", "Hides the Up next column beside the video.", p) + divider +
        toggle("ambientMode", "Ambient mode", "Blurred poster glow around the video in the player. Off by default — it costs performance on low-end phones.", p) + divider +
        toggle("stableVolume", "Stable volume", "Evens out loud and quiet parts of the audio. Works on proxy/MSE streams.", p) + divider +
        toggle("skipSilence", "Skip silence", "Speeds through silent gaps in speech. Works on proxy/MSE streams.", p) + divider +
        toggle("audioOnly", "Audio only", "Plays the audio stream only and stops downloading video. Saves data.", p) + divider +
        select("pitchSemitones", "Pitch", "Raises or lowers the voice pitch without changing speed.", [[-6, "-6 semitones"], [-4, "-4 semitones"], [-2, "-2 semitones"], [-1, "-1 semitone"], [0, "Normal"], [1, "+1 semitone"], [2, "+2 semitones"], [4, "+4 semitones"], [6, "+6 semitones"]], p, true) + divider +
        toggle("playbackCache", "Playback cache", "Caches downloaded stream parts on disk so seeking back and rewatching start instantly. Up to 512 MB, cleared with Clear cache.", p) + divider +
        toggle("onTheGo", "On-the-go", "Keeps audio playing when the app goes to the background.", p)
    ) +
    section(
      "Player buttons",
      toggle("hideCaptionsBtn", "Hide captions button", "Hides the CC button in the player.", p) + divider +
        (android ? "" : toggle("hideDownloadBtn", "Hide download button", "Hides the download button in the player bar.", p) + divider) +
        toggle("hidePrevNext", "Hide previous / next buttons", "Hides the queue previous and next buttons in the player bar.", p) + divider +
        toggle("hideFullscreenBtn", "Hide fullscreen button", "Hides the fullscreen button in the player bar.", p) + divider +
        toggle("hideSettingsBtn", "Hide settings button", "Hides the playback settings gear in the player.", p)
    ) +
    section(
      "Seekbar",
      toggle("hideTime", "Hide time", "Hides the elapsed and total time beside the seekbar.", p) + divider +
        toggle("hideSeekbar", "Hide seekbar", "Hides the seekbar row completely. Arrow keys and double-tap still seek.", p) + divider +
        toggle("hideSeekMarks", "Hide chapter marks", "Hides the chapter / sponsor marks drawn on the seekbar.", p)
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
    ) +
    section(
      "Hide Shorts by page",
      toggle("hideShortsHome", "Hide Shorts on Home", "Removes the Shorts shelf from the home feed only.", p, p.hideShorts) + divider +
        toggle("hideShortsSubs", "Hide Shorts in Subscriptions", "Removes Shorts from the subscriptions feed only.", p, p.hideShorts) + divider +
        toggle("hideShortsSearch", "Hide Shorts in Search", "Removes Shorts from search results only.", p, p.hideShorts)
    )
  );
}

/** Settings > Swipe controls (RVX Swipe controls). */
export function renderRvxSwipePage() {
  const p = getRvx();
  return section(
    "Swipe controls",
    toggle("swipeControls", "Swipe controls", "Touch gestures on the video: left side for brightness, right side for volume, top for seek, bottom for speed.", p) + divider +
      toggle("swipeBrightness", "Swipe for brightness", "Swipe up or down on the left half of the video to change brightness.", p, !p.swipeControls) + divider +
      toggle("swipeVolume", "Swipe for volume", "Swipe up or down on the right half of the video to change volume.", p, !p.swipeControls) + divider +
      toggle("doubleTapSeek", "Double-tap to seek", "Double-tap the left or right side of the video to skip 10 seconds; double-tap the middle to play or pause.", p) + divider +
      range("brightness", "Video brightness", "Dims the picture inside the player (20–100%).", 20, 100, 5, p, "%")
  );
}

export const SPONSOR_CATEGORIES = [
  ["sponsor", "Sponsor", "Paid promotion segments."],
  ["selfpromo", "Self-promotion", "Unpaid self-promotion and merch."],
  ["interaction", "Interaction", "Like, subscribe and bell reminders."],
  ["intro", "Intro", "Intro animation and title cards."],
  ["outro", "Outro", "End screens and credits."],
  ["preview", "Preview", "Recap and preview of what is coming."],
  ["music_offtopic", "Music off-topic", "Non-music parts of music videos."],
  ["filler", "Filler", "Tangents and jokes not needed for the video."],
];

/** Settings > SponsorBlock: master switch + per-category skip.
 *  Categories share the player menu store (youtube.player.prefs
 *  sbMuted), so both places always agree. */
export function renderRvxSponsorPage(sponsorBlock = true, muted = []) {
  const rows = SPONSOR_CATEGORIES.map(([key, label, hint], i) =>
    (i ? divider : "") +
    `<label class="stg-row stg-row-toggle${sponsorBlock ? "" : " stg-dimmed"}"><span class="pf-sw-text"><b>${esc(label)}</b><em>${esc(hint)}</em>` +
    `<em class="stg-state">${muted.includes(key) ? "Off" : "On"}</em></span>` +
    `<span class="stg-ctl"><span class="pf-sw stg-sw"><input type="checkbox" data-sb-category="${key}"${muted.includes(key) ? "" : " checked"}${sponsorBlock ? "" : " disabled"} /><span class="track"></span></span></span></label>`
  ).join("");
  return section(
    "SponsorBlock",
    `<label class="stg-row stg-row-toggle"><span class="pf-sw-text"><b>Skip SponsorBlock segments</b>` +
      `<em>On by default. Segments are skipped automatically. The video ID is sent to SponsorBlock to look up segments.</em>` +
      `<em class="stg-state">${sponsorBlock ? "On" : "Off"}</em></span>` +
      `<span class="stg-ctl"><span class="pf-sw stg-sw"><input type="checkbox" id="yt-setting-sb-vertex" data-sb-master${sponsorBlock ? " checked" : ""} /><span class="track"></span></span></span></label>`
  ) + section("Skip these categories", rows);
}

/** Settings > Return YouTube Dislike. */
export function renderRvxDislikePage() {
  const p = getRvx();
  return section(
    "Return YouTube Dislike",
    toggle("returnDislike", "Show dislike count", "Shows the dislike count beside the Dislike button, from the Return YouTube Dislike service. The video ID is sent to that service.", p)
  );
}

/** Settings > Feed (RVX Hide feed / comments / navigation / action buttons). */
export function renderRvxHidePage() {
  const p = getRvx();
  const android = isAndroid();
  const navRows =
    toggle("hideNavShorts", "Hide Shorts in navigation", "Removes Shorts from the navigation bar.", p) + divider +
    toggle("hideNavSubscriptions", "Hide Subscriptions in navigation", "Removes Subscriptions from the navigation bar.", p) + divider +
    (android ? "" :
      toggle("hideNavLibrary", "Hide Library in navigation", "Removes Library from the sidebar.", p) + divider +
      toggle("hideNavHistory", "Hide History in navigation", "Removes History from the sidebar.", p) + divider +
      toggle("hideNavDownloads", "Hide Downloads in navigation", "Removes Downloads from the sidebar.", p) + divider) +
    toggle("hideNavProfile", android ? "Hide You in navigation" : "Hide Profile in navigation",
      android ? "Removes the You tab from the navigation bar." : "Removes Profile from the sidebar.", p);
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
    section("Navigation bar", navRows) +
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
  { page: "player", label: "Hold speed", hint: "speed overlay long press hold value" },
  { page: "player", label: "Always expand description", hint: "description more" },
  { page: "player", label: "Hide related videos", hint: "up next related" },
  { page: "player", label: "Hide captions button", hint: "player buttons cc subtitles" },
  { page: "player", label: "Hide download button", hint: "player buttons download" },
  { page: "player", label: "Hide previous / next buttons", hint: "player buttons queue" },
  { page: "player", label: "Hide fullscreen button", hint: "player buttons fullscreen" },
  { page: "player", label: "Hide settings button", hint: "player buttons gear" },
  { page: "player", label: "Hide time", hint: "seekbar time elapsed duration" },
  { page: "player", label: "Hide seekbar", hint: "seekbar progress bar" },
  { page: "player", label: "Hide chapter marks", hint: "seekbar chapters sponsor marks" },
  { page: "miniplayer", label: "Miniplayer", hint: "mini player style size controls", sub: "player" },
  { page: "miniplayer", label: "Mini player style", hint: "mini player modern classic", sub: "player" },
  { page: "miniplayer", label: "Mini player width", hint: "mini player size width slider", sub: "player" },
  { page: "miniplayer", label: "Rounded corners", hint: "mini player corners radius", sub: "player" },
  { page: "miniplayer", label: "Glass bar", hint: "mini player glass blur", sub: "player" },
  { page: "miniplayer", label: "Hide title", hint: "mini player title", sub: "player" },
  { page: "miniplayer", label: "Hide up-next and PiP buttons", hint: "mini player buttons", sub: "player" },
  { page: "miniplayer", label: "Drag to move", hint: "mini player drag position move", sub: "player" },
  { page: "miniplayer", label: "Double-tap to expand", hint: "mini player expand", sub: "player" },
  { page: "miniplayer", label: "Swipe down to close", hint: "mini player dismiss close swipe", sub: "player" },
  { page: "shorts", label: "Hide Shorts", hint: "shorts shelf feed hide" },
  { page: "shorts", label: "Open Shorts in the normal player", hint: "shorts watch player" },
  { page: "shorts", label: "Loop Shorts", hint: "shorts loop repeat" },
  { page: "shorts", label: "Hide Shorts buttons", hint: "shorts like comments share rail" },
  { page: "shorts", label: "Hide Shorts on Home", hint: "shorts shelf home hide" },
  { page: "shorts", label: "Hide Shorts in Subscriptions", hint: "shorts subscriptions hide" },
  { page: "shorts", label: "Hide Shorts in Search", hint: "shorts search hide" },
  { page: "hide", label: "Hide category chips", hint: "feed chips filters" },
  { page: "hide", label: "Hide Continue watching", hint: "feed continue watching shelf" },
  { page: "hide", label: "Hide live streams", hint: "feed live" },
  { page: "hide", label: "Hide comments", hint: "comments section" },
  { page: "hide", label: "Hide search suggestions", hint: "search suggest" },
  { page: "hide", label: "Hide Shorts in navigation", hint: "navigation bar shorts" },
  { page: "hide", label: "Hide Subscriptions in navigation", hint: "navigation bar subscriptions" },
  { page: "hide", label: "Hide Library in navigation", hint: "navigation bar library sidebar" },
  { page: "hide", label: "Hide History in navigation", hint: "navigation bar history sidebar" },
  { page: "hide", label: "Hide Downloads in navigation", hint: "navigation bar downloads sidebar" },
  { page: "hide", label: "Hide You in navigation", hint: "navigation bar profile you" },
  { page: "hide", label: "Hide Like", hint: "action buttons like" },
  { page: "hide", label: "Hide Dislike", hint: "action buttons dislike" },
  { page: "hide", label: "Hide Share", hint: "action buttons share" },
  { page: "hide", label: "Hide Save", hint: "action buttons save playlist" },
  { page: "hide", label: "Hide Download", hint: "action buttons download" },
  { page: "swipe", label: "Swipe controls", hint: "gestures swipe brightness volume seek speed touch" },
  { page: "swipe", label: "Swipe for brightness", hint: "brightness swipe left" },
  { page: "swipe", label: "Swipe for volume", hint: "volume swipe right" },
  { page: "swipe", label: "Double-tap to seek", hint: "gestures double tap skip 10 seconds" },
  { page: "swipe", label: "Video brightness", hint: "dim screen brightness slider" },
  { page: "sponsorblock", label: "Skip SponsorBlock segments", hint: "sponsor skip segments master" },
  ...SPONSOR_CATEGORIES.map(([key, label]) => ({
    page: "sponsorblock", label, hint: `sponsorblock category skip ${key}`,
  })),
  { page: "dislike", label: "Show dislike count", hint: "return youtube dislike count ryd" },
];

/** Wires every data-rvx-* control under `root` to the RVX pref store.
 *  Changes save and apply live — no re-render needed. */
export function wireRvxPage(root) {
  if (!root?.querySelectorAll) return;
  root.querySelectorAll("[data-rvx-toggle]").forEach((el) => {
    el.addEventListener("change", () => {
      setRvx({ [el.dataset.rvxToggle]: !!el.checked });
      const state = el.closest?.(".stg-row")?.querySelector(".stg-state");
      if (state) state.textContent = el.checked ? "On" : "Off";
    });
  });
  root.querySelectorAll("[data-rvx-select]").forEach((el) => {
    el.addEventListener("change", () => {
      const key = el.dataset.rvxSelect;
      setRvx({ [key]: el.dataset.rvxType === "number" ? Number(el.value) : el.value });
      const value = el.closest?.(".stg-row")?.querySelector(".stg-select-value");
      if (value) value.textContent = el.selectedOptions?.[0]?.textContent || el.value;
    });
  });
  root.querySelectorAll("[data-rvx-step]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = root.querySelector(`[data-rvx-range="${btn.dataset.rvxStepFor}"]`);
      if (!input) return;
      const step = Number(input.step) || 1;
      input.value = String(Number(input.value) + Number(btn.dataset.rvxStep) * step);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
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
