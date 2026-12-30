// Settings sheet (round 2): AniFam sheet geometry — centred
// max 1020x760, 248px category column with search, centred content
// column min(760px, 100%-48px) — over the current page, Esc/Ctrl+W
// closes it as a layer. Pages: Appearance (theme auto/dark/light,
// 15 presets, accent modes, font gallery, reduce motion), General
// (collapse sidebar, start with Windows, close to tray, reset),
// Playback (quality cap, SponsorBlock), Account, My data (round 7:
// backup export/import, diagnostics export), Shortcuts, About
// (version + probe report; no updater UI — the repo is private and
// the update backend is unauthenticated GitHub, so it cannot see
// the releases; see the plan file).
//
// Existing keys are preserved and migrated, never reset: theme,
// font, accent, preset, sidebar, quality and SponsorBlock keep
// their stored values and are read by the same modules as before.

import {
  escapeHtml, isIncognito, setIncognito, state as ytState, setDeArrow,
  getQualityChoices, setQualityChoice,
  getProxySetting, setProxySetting, PROXY_TYPES,
  buildDataExport, parseDataImport, applyDataImport, getStartupMarks,
} from "./yt-state.js";
import { getTheme, setTheme, resolvedTheme } from "./theme.js";
import { FONTS, getFont, setFont, fontFamily, DEFAULT_FONT } from "./fonts.js";
import { getAccentMode, getCustomAccent, setAccentMode, applyDefaultTint } from "./accent.js";
import { THEME_PRESETS, getAppliedPresetId, applyThemePreset, clearThemePreset } from "./themes.js";
import {
  APP_NAMES, BRAND_ICONS, HEADER_ICON_IDS, SPLASH_SIZE_MIN, SPLASH_SIZE_MAX,
  getBranding, saveBranding, applyBranding, appName, iconLabel, appIconSrc, vertexIconSrc, syncNativeIcon, promptRestart,
} from "./branding.js";
import { playSplash } from "./splash.js";
import {
  renderRvxPlayerPage, renderRvxMiniPlayerPage, renderRvxShortsPage, renderRvxHidePage,
  renderRvxSwipePage, renderRvxSponsorPage, renderRvxDislikePage,
  wireRvxPage, RVX_SETTINGS_INDEX, subpageRow,
} from "./yt-rvx-settings.js";
import { getRvx } from "./rvx-prefs.js";
import {
  registerLayer,
  toast,
  confirmModal,
  matchSettings,
  getPref,
  setPref,
  PREF_KEYS,
  applyReduceMotion,
  resetSettings,
  manualCheckForUpdates,
} from "./yt-shell.js";
import { icon } from "./icons.js";
import { exportBackup, parseBackup, applyBackup, exportDiagnostics } from "./yt-data.js";
import { diagnosticsCounts } from "./diagnostics.js";
import { renderPlayerPrefsSection, wirePlayerPrefsSection } from "./yt-player-prefs.js";
import { normalizeQualityPref } from "./yt-auto-quality.js";
import { isAndroid } from "./yt-platform.js";
import {
  MEDIA_PREFS_EVENT, mediaKeysEnabled, keepScreenOnEnabled,
  setMediaKeysEnabled, setKeepScreenOnEnabled,
} from "./yt-media.js";

// Preferred quality: 0 = Auto (default — follows the network, up
// to 1080p); a number is a manual cap adaptive switching stays
// under. See yt-auto-quality.js.
export const QUALITY_CHOICES = [
  { value: 0, label: "Auto (default)" },
  { value: 2160, label: "2160p (4K)" },
  { value: 1440, label: "1440p" },
  { value: 1080, label: "1080p" },
  { value: 720, label: "720p" },
  { value: 480, label: "480p" },
  { value: 360, label: "360p" },
  { value: 144, label: "144p" },
];

const PAGES = [
  { key: "appearance", label: "Appearance", iconName: "droplet", hint: "Theme, presets, accent and font" },
  { key: "branding", label: "Theme settings", iconName: "sun", hint: "RVX app icon, name, header and splash" },
  { key: "hide", label: "Feed", iconName: "shield", hint: "Vertex Settings: feed, comments, navigation and action buttons", group: "Vertex Settings" },
  { key: "player", label: "Player", iconName: "playOutline", hint: "Vertex Settings: player buttons and seekbar", group: "Vertex Settings" },
  { key: "miniplayer", label: "Mini player", iconName: "pip", hint: "Vertex Settings: mini player style and controls", group: "Vertex Settings" },
  { key: "shorts", label: "Shorts", iconName: "bolt", hint: "Vertex Settings: Shorts player and feed", group: "Vertex Settings" },
  { key: "swipe", label: "Swipe controls", iconName: "bolt", hint: "Vertex Settings: brightness and volume swipe", group: "Vertex Settings" },
  { key: "dislike", label: "Return YouTube Dislike", iconName: "thumbDown", hint: "Vertex Settings: dislike count", group: "Vertex Settings" },
  { key: "sponsorblock", label: "SponsorBlock", iconName: "shield", hint: "Vertex Settings: skip categories", group: "Vertex Settings" },
  { key: "general", label: "General", iconName: "gear", hint: "Sidebar, startup and reset" },
  { key: "playback", label: "Playback", iconName: "playOutline", hint: "Quality and SponsorBlock" },
  { key: "account", label: "Account", iconName: "user", hint: "Google sign-in" },
  { key: "data", label: "My data", iconName: "download", hint: "Backup and diagnostics" },
  { key: "shortcuts", label: "Shortcuts", iconName: "keyboard", hint: "Keyboard shortcuts" },
  { key: "about", label: "About", iconName: "info", hint: "Version, updates and links" },
];

/** Page list for the open sheet. Android (the APK) follows the
 *  structure in the RVX video (8.mp4): the root screen is the
 *  normal YouTube settings list (Account / General / Video and
 *  audio preferences / Help and policy), with one dedicated
 *  "Vertex Settings" box (the renamed RVX entry) that opens its
 *  own screen holding Theme settings and the rest of this app's
 *  extra settings as category cards. Every entry opens a page
 *  this app really has; no dead rows. Desktop keeps its order. */
export function settingsPagesFor(android = isAndroid()) {
  if (!android) return PAGES;
  const entry = (key, level, group, label, variant = "") => ({
    ...PAGES.find((p) => p.key === key), key, level, group, label, variant,
    entry: `${level}:${key}`,
  });
  return [
    // YouTube normal settings (root screen). Each page holds only
    // its root items; the Vertex twin holds the rest, so nothing
    // is listed twice under two labels.
    entry("account", "youtube", "Account", "Account"),
    entry("general", "youtube", "Account", "General", "root"),
    entry("appearance", "youtube", "General", "Appearance"),
    entry("playback", "youtube", "Video and audio preferences", "Playback", "root"),
    entry("data", "youtube", "Video and audio preferences", "Background & downloads", "root"),
    entry("about", "youtube", "Help and policy", "About"),
    // Vertex Settings screen, RVX category order with our items:
    // General (Theme settings is its subpage), Feed, Player
    // (Miniplayer is its subpage), Shorts, Swipe controls, Video,
    // Return YouTube Dislike, SponsorBlock. Backup closes the
    // screen as a section with Export / Import action boxes.
    entry("general", "vertex", "Vertex Settings", "General", "vertex"),
    entry("hide", "vertex", "Vertex Settings", "Feed"),
    entry("player", "vertex", "Vertex Settings", "Player"),
    entry("shorts", "vertex", "Vertex Settings", "Shorts"),
    entry("swipe", "vertex", "Vertex Settings", "Swipe controls"),
    entry("playback", "vertex", "Vertex Settings", "Video", "vertex"),
    entry("dislike", "vertex", "Vertex Settings", "Return YouTube Dislike"),
    entry("sponsorblock", "vertex", "Vertex Settings", "SponsorBlock"),
  ];
}

/** Search index over every settings row. */
export const SETTINGS_INDEX = [
  { page: "appearance", label: "Appearance", hint: "theme auto dark light follow system" },
  { page: "appearance", label: "Theme presets", hint: THEME_PRESETS.map((p) => p.name.toLowerCase()).join(" ") },
  { page: "appearance", label: "Accent", hint: "accent colour poster red custom colour" },
  { page: "appearance", label: "Font", hint: FONTS.map((f) => f.name.toLowerCase()).join(" ") },
  { page: "appearance", label: "Reduce motion", hint: "animation transitions" },
  { page: "branding", label: "Theme settings", hint: "app icon name header splash colours", sub: "general" },
  { page: "branding", label: "App icon", hint: "launcher icon rvx branding splash " + BRAND_ICONS.map((i) => i.label.toLowerCase()).join(" "), sub: "general" },
  { page: "branding", label: "App name", hint: "youtube revanced extended rvx custom in-app name", sub: "general" },
  { page: "branding", label: "Show RVX header wordmark", hint: "header logo branding wordmark", sub: "general" },
  { page: "branding", label: "Use icon in Vertex settings", hint: "vertex settings entry icon", sub: "general" },
  { page: "branding", label: "Use as system splash", hint: "splash animation app open boot screen", sub: "general" },
  { page: "branding", label: "Splash animation size", hint: "splash size scale percent slider", sub: "general" },
  { page: "branding", label: "Preview splash", hint: "splash animation preview", sub: "general" },
  { page: "branding", label: "Dark theme color", hint: "custom dark background colour", sub: "general" },
  { page: "branding", label: "Light theme color", hint: "custom light background colour", sub: "general" },
  { page: "general", label: "Start page", hint: "home subscriptions shorts tab opens", variant: "vertex" },
  { page: "general", label: "Hide navigation labels", hint: "bottom navigation icons labels", variant: "vertex" },
  { page: "general", label: "Hide Create button", hint: "top bar create video button", variant: "vertex" },
  { page: "general", label: "Copy on long-press", hint: "hold title comment copy text", variant: "vertex" },
  { page: "general", label: "Collapse sidebar", hint: "rail icons" },
  { page: "general", label: "Start with Windows", hint: "autostart login" },
  { page: "general", label: "Close to tray", hint: "minimise background" },
  { page: "general", label: "Reset settings", hint: "defaults restore", variant: "vertex" },
  { page: "general", label: "Incognito", hint: "private history searches resume not recorded", variant: "root" },
  { page: "general", label: "Use a proxy", hint: "proxy http socks5 host port network", variant: "root" },
  { page: "playback", label: "Preferred quality", hint: "auto adaptive network maximum 1080p 720p resolution cap", variant: "root" },
  { page: "playback", label: "Quality on Wi-Fi", hint: "wifi preferred quality resolution", variant: "root" },
  { page: "playback", label: "Quality on mobile data", hint: "mobile data preferred quality resolution save data", variant: "root" },
  { page: "data", label: "Downloads folder", hint: "offline files path change move folder", variant: "root" },
  { page: "playback", label: "DeArrow titles and thumbnails", hint: "clickbait titles thumbnails sponsorblock dearrow", variant: "vertex" },
  { page: "playback", label: "Autoplay next video", hint: "auto next countdown", variant: "vertex" },
  { page: "playback", label: "Thumbnail preview", hint: "seekbar frame preview hover drag", variant: "vertex" },
  { page: "playback", label: "Picture-in-picture on minimize", hint: "auto pip minimise mini player window", variant: "vertex" },
  { page: "playback", label: "Playback diagnostics", hint: "resolution codec bitrate dropped frames truth line player menu", variant: "vertex" },
  { page: "playback", label: "Media keys and Windows overlay", hint: "media keys overlay smtc play pause next previous hardware", variant: "vertex" },
  { page: "playback", label: "Keep screen on while playing", hint: "screen awake sleep wake lock display", variant: "vertex" },
  { page: "playback", label: "Default playback speed", hint: "speed rate 1.5x faster slower custom", variant: "vertex" },
  { page: "playback", label: "Default aspect ratio", hint: "fit stretch crop 16:9 4:3 21:9", variant: "vertex" },
  { page: "playback", label: "Preferred audio language", hint: "always original dub hindi bengali english voice", variant: "vertex" },
  { page: "playback", label: "Subtitle size", hint: "captions subtitle size preview", variant: "vertex" },
  { page: "playback", label: "Subtitle colour", hint: "captions subtitle colour color preview", variant: "vertex" },
  { page: "playback", label: "Subtitle outline", hint: "captions subtitle outline shadow preview", variant: "vertex" },
  { page: "playback", label: "Subtitle backdrop", hint: "captions subtitle backdrop box preview", variant: "vertex" },
  { page: "playback", label: "Subtitle position", hint: "captions subtitle position preview", variant: "vertex" },
  { page: "account", label: "Sign in with Google", hint: "account channel" },
  { page: "account", label: "Sign out", hint: "account" },
  { page: "account", label: "Channel", hint: "switch channel account brand" },
  { page: "data", label: "Export backup", hint: "backup settings preferences json save export", backup: "export" },
  { page: "data", label: "Import backup", hint: "backup settings preferences json restore import", backup: "import" },
  { page: "data", label: "Export subscriptions and history", hint: "data json queue playlists export backup", variant: "backup" },
  { page: "data", label: "Import subscriptions and history", hint: "data json queue playlists import backup", variant: "backup" },
  { page: "data", label: "Export diagnostics log", hint: "log errors playback report diagnostics", variant: "backup" },
  { page: "data", label: "Storage", hint: "size downloads cache app data disk space", variant: "root" },
  { page: "data", label: "Clear cache", hint: "cache clear free space temporary", variant: "root" },
  { page: "shortcuts", label: "Keyboard shortcuts", hint: "ctrl keys" },
  { page: "about", label: "Check for updates", hint: "version github release whats new update" },
  { page: "about", label: "About", hint: "version github releases tauri rust" },
  { page: "about", label: "GitHub", hint: "source code issues github" },
  { page: "about", label: "Releases", hint: "download installer apk whats new releases" },
  ...RVX_SETTINGS_INDEX,
];

const row = (title, hint, control, cls = "") =>
  `<div class="stg-row ${cls}"><span class="pf-sw-text"><b>${escapeHtml(title)}</b>` +
  (hint ? `<em>${escapeHtml(hint)}</em>` : "") +
  `</span><span class="stg-ctl">${control}</span></div>`;

const toggleRow = (id, title, hint, on) =>
  `<label class="stg-row stg-row-toggle"><span class="pf-sw-text"><b>${escapeHtml(title)}</b>` +
  (hint ? `<em>${escapeHtml(hint)}</em>` : "") +
  `<em class="stg-state">${on ? "On" : "Off"}</em>` +
  `</span><span class="stg-ctl"><span class="pf-sw stg-sw"><input type="checkbox" id="${id}"${on ? " checked" : ""} /><span class="track"></span></span></span></label>`;

const section = (title, inner, note = "") =>
  `<section class="stg-section"><div class="stg-section-head"><h3>${escapeHtml(title)}</h3></div>` +
  `<div class="stg-card">${inner}</div>` +
  (note ? `<p class="stg-section-note">${escapeHtml(note)}</p>` : "") +
  `</section>`;

/** Human storage size: B / KB / MB / GB / TB, one decimal past KB. */
export function formatBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = n / 1024;
  let unit = units[0];
  for (let i = 1; i < units.length && value >= 1023.95; i++) {
    value /= 1024;
    unit = units[i];
  }
  const text = value >= 100 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, "");
  return `${text} ${unit}`;
}

/** The one toast for a library (subscriptions/history) import:
 *  the local counts and how the account half landed, together.
 *  Two separate toasts raced before — the account result replaced
 *  the local one before it could be read. Pure. */
export function libraryImportToast(counts, accountResult) {
  const base = `Imported ${counts?.subscriptions || 0} subscriptions, ${counts?.playlists || 0} playlists`;
  const r = accountResult || {};
  if (r.skipped) {
    if (r.skipped === "signed out" || r.skipped === "no channel ids") return base;
    return `${base} — subscriptions were not added to your account (${r.skipped})`;
  }
  const failed = Array.isArray(r.failedChannelIds) ? r.failedChannelIds.length : 0;
  return `${base} — subscribed on your account: ${r.subscribed || 0}${failed ? `, ${failed} failed` : ""}`;
}

/* ------------------------------ sections ---------------------------- */

/** The account section (Aeri system): name/handle, channel picker
 *  when the Google account has more than one channel, sign out. */
export function renderAccountSection(status, account) {
  const s = status || {};
  const a = account || {};
  if (s.signedIn) {
    const name = a.name || s.channel || "";
    const sub = [a.handle || "", a.email || ""].filter(Boolean).join(" · ");
    const channels = Array.isArray(a.channels) ? a.channels : [];
    const anySelected = channels.some((ch) => ch.selected);
    const picker =
      channels.length > 1
        ? `<div class="stg-divider"></div>` +
          row(
            "Channel",
            "Act as this channel for your feed, subscriptions and history.",
            `<select id="yt-setting-channel" class="yt-stg-select" aria-label="Channel">` +
              // No selected channel from the backend: a placeholder,
              // or the first channel shows as chosen and picking it
              // fires no change event, so it can never be switched to.
              (anySelected ? "" : `<option value="" selected disabled>Choose channel</option>`) +
              channels
                .map((ch, i) => {
                  const chName = ch.name || ch.handle || "Channel";
                  return `<option value="${i}"${ch.selected ? " selected" : ""}>${escapeHtml(ch.handle && ch.name ? `${ch.name} (${ch.handle})` : ch.hasChannel || ch.handle ? chName : `${chName} (no channel)`)}</option>`;
                })
                .join("") +
              `</select>`
          )
        : "";
    return section(
      "Account",
      row(
        name ? `Signed in as ${name}` : "Signed in",
        sub || "Your feed, subscriptions, likes and history come from this account.",
        `<button type="button" class="btn" id="yt-sign-out">Sign out</button>`
      ) + picker
    );
  }
  return section(
    "Account",
    row(
      "Not signed in",
      "Sign in with Google to get your feed, subscriptions, likes and history.",
      `<button type="button" class="btn primary" id="yt-sign-in">Sign in with Google</button>`
    )
  );
}

/** The playback section. Android splits it: the root Playback page
 *  holds quality only, Vertex Video holds the player toggles.
 *  Desktop shows both in one section. The SponsorBlock master lives
 *  only on the SponsorBlock page. */
export function renderPlaybackSection(maxHeight, sponsorBlock, extra = {}) {
  const pref = normalizeQualityPref(maxHeight);
  const choices = QUALITY_CHOICES.some((q) => q.value === pref)
    ? QUALITY_CHOICES
    : [...QUALITY_CHOICES, { value: pref, label: `${pref}p` }].sort((a, b) => b.value - a.value);
  const opts = choices.map(
    (q) => `<option value="${q.value}"${q.value === pref ? " selected" : ""}>${escapeHtml(q.label)}</option>`
  ).join("");
  const qualityOpts = (sel) =>
    `<option value="-1"${sel == null || Number(sel) < 0 ? " selected" : ""}>Same as preferred</option>` +
    QUALITY_CHOICES.map(
      (q) => `<option value="${q.value}"${Number(sel) === q.value ? " selected" : ""}>${escapeHtml(q.label)}</option>`
    ).join("");
  const qualityRows =
    row(
      "Preferred quality",
      "Auto follows your network and switches quality as it changes, up to 1080p. A set quality is a maximum: playback adapts under it and never goes above it. You can still change quality on the watch page.",
      `<select id="yt-setting-quality" class="yt-stg-select" aria-label="Preferred quality">${opts}</select>`
    ) +
    `<div class="stg-divider"></div>` +
    row(
      "Quality on Wi-Fi",
      "Preferred quality while on Wi-Fi. Same as preferred uses the choice above.",
      `<select id="yt-setting-quality-wifi" class="yt-stg-select" aria-label="Quality on Wi-Fi">${qualityOpts(extra.qualityWifi)}</select>`
    ) +
    `<div class="stg-divider"></div>` +
    row(
      "Quality on mobile data",
      "Preferred quality while on mobile data, to save data. Same as preferred uses the choice above.",
      `<select id="yt-setting-quality-mobile" class="yt-stg-select" aria-label="Quality on mobile data">${qualityOpts(extra.qualityMobile)}</select>`
    );
  const android = isAndroid();
  const toggleRows = [
    toggleRow(
      "yt-setting-dearrow",
      "DeArrow titles and thumbnails",
      "Replaces clickbait titles and thumbnails with community ones. Off by default. The video ID is sent to SponsorBlock (DeArrow) for each card shown.",
      !!extra.dearrow
    ),
    toggleRow(
      "yt-setting-autoplay-next",
      "Autoplay next video",
      "When a video ends, the next one in Up next starts after a short countdown you can cancel.",
      extra.autoplayNext !== false
    ),
    toggleRow(
      "yt-setting-preview",
      "Thumbnail preview",
      android
        ? "Show a frame preview while dragging the seekbar. On by default."
        : "Show a frame preview while hovering or dragging the seekbar. On by default.",
      extra.seekPreview !== false
    ),
    // Minimize-to-PiP and the Windows media overlay are desktop
    // window behaviours; on Android they would be dead toggles.
    ...(android ? [] : [
      toggleRow(
        "yt-setting-auto-pip",
        "Picture-in-picture on minimize",
        "Minimizing the window while a video plays pops it into the always-on-top mini player. Restoring the window brings it back.",
        extra.autoPip !== false
      ),
    ]),
    toggleRow(
      "yt-setting-playback-diagnostics",
      "Playback diagnostics",
      "Show the resolution, codec, bitrate and dropped frames line in the player settings. Off by default.",
      extra.playbackDiagnostics === true
    ),
    ...(android ? [] : [
      toggleRow(
        "yt-setting-media-keys",
        "Media keys and Windows overlay",
        "Keyboard media keys and the Windows volume overlay control playback and show the video title. On by default.",
        extra.mediaKeys !== false
      ),
    ]),
    toggleRow(
      "yt-setting-keep-screen-on",
      "Keep screen on while playing",
      "The display stays awake while a video is playing. Pausing, ending or closing the video lets it sleep again. On by default.",
      extra.keepScreenOn !== false
    ),
  ].join(`<div class="stg-divider"></div>`);
  if (extra.variant === "root") return section("Playback", qualityRows);
  if (extra.variant === "vertex") return section("Video", toggleRows);
  return section("Playback", qualityRows + `<div class="stg-divider"></div>` + toggleRows);
}

/** The downloads section (feature 5): where offline files are
 *  saved, with change / open / reset. Changing the folder moves
 *  the existing downloads to the new one. */
export function renderDownloadsSection(dataDir) {
  const d = dataDir || {};
  const custom = !!d.isCustomDownloadsDir;
  const unavailable = d.unavailableDownloadsDir || "";
  const hint = unavailable
    ? `Your chosen folder (${unavailable}) is not available right now, so downloads use the default folder. The choice is kept for when it comes back.`
    : custom
      ? "Custom folder. Changing it moves your existing downloads to the new folder."
      : "Default folder inside the app data. Changing it moves your existing downloads to the new folder.";
  return section(
    "Downloads",
    `<div class="stg-row stack"><span class="pf-sw-text"><b>Downloads folder</b>` +
      `<em class="yt-dl-path">${escapeHtml(d.downloadsDir || "")}</em>` +
      `<em>${escapeHtml(hint)}</em></span>` +
      `<span class="stg-ctl yt-dl-actions">` +
      `<button type="button" class="btn" id="yt-dl-folder-change">Change folder…</button>` +
      `<button type="button" class="btn" id="yt-dl-folder-open">Open folder</button>` +
      (custom
        ? `<button type="button" class="btn" id="yt-dl-folder-reset">Use default folder</button>`
        : "") +
      `</span></div>` +
      `<div class="stg-divider"></div>` +
      row("Session folder", "", `<code class="yt-path">${escapeHtml(d.sessionDir || "")}</code>`)
  );
}

/** The storage section (feature 8): downloads / cache / app-data
 *  sizes and clear cache. `storage` is null while sizes load. */
export function renderStorageSection(storage, failed = false) {
  const value = (bytes) =>
    storage
      ? `<span class="stg-value">${escapeHtml(formatBytes(bytes))}</span>`
      : `<span class="stg-value">${failed ? "Unavailable" : "Calculating…"}</span>`;
  const cacheBytes = storage ? (Number(storage.cacheBytes) || 0) + (Number(storage.localCacheBytes) || 0) : 0;
  const count = storage ? Number(storage.downloadsCount) || 0 : 0;
  return section(
    "Storage",
    row(
      "Downloads",
      storage ? `${count} downloaded video${count === 1 ? "" : "s"} in the downloads folder.` : "Downloaded videos in the downloads folder.",
      value(storage?.downloadsBytes)
    ) +
      `<div class="stg-divider"></div>` +
      row(
        "Cache",
        "Saved page copies and the prepared player files. Clearing it frees space; sign-in, settings, history and downloads stay.",
        value(cacheBytes) +
          `<button type="button" class="btn" id="yt-clear-cache">Clear cache</button>`
      ) +
      `<div class="stg-divider"></div>` +
      row(
        "App data",
        "Everything the app keeps in its own data folder: sign-in session, settings, logs and cache — and downloads while they use the default folder.",
        value(storage?.appDataBytes)
      )
  );
}

/** The About section: this app only — name, version, updates,
 *  what it does, tech, links, collapsed startup diagnostics. */
export function renderAboutSection(report, appVersion, extra = {}) {
  const android = extra.android ?? isAndroid();
  const features = [
    ["Home, Shorts, Subscriptions, Library", "Your signed-in feed, unlimited Shorts, playlists, history and downloads."],
    ["Player", "VP9 quality with H.264 fallback, SponsorBlock, subtitles and auto-captions, chapters, queue, mini player and picture-in-picture."],
    ["Account", "Google sign-in with channel switching, likes, comments and subscriptions."],
  ];
  const info = [
    ["Built with", "Tauri and Rust"],
    ["Platform", android ? "Android" : "Windows"],
    ["Updates", "GitHub releases, checked on launch"],
  ];
  const infoRows = info.map(([k, v]) => row(k, v, "")).join(`<div class="stg-divider"></div>`);
  return (
    `<section class="stg-section"><div class="stg-section-head"><h3>About</h3></div>` +
    `<div class="stg-card">` +
    `<div class="stg-row stg-about-brand"><img class="stg-about-mark" src="logo-dark.png" alt="" />` +
    `<span class="pf-sw-text"><b>${escapeHtml(appName())}</b><em>${appVersion ? `Version ${escapeHtml(appVersion)}` : android ? "Android client" : "Desktop client"}</em></span></div>` +
    `<div class="stg-divider"></div>` +
    row(
      android ? "A YouTube client for Android" : "A desktop YouTube client for Windows",
      android
        ? "Watch videos and Shorts in a native app shell with your own account, feed and history. Not affiliated with YouTube or Google."
        : "Watch videos and Shorts in a native app shell with your own account, feed and history. Not affiliated with YouTube or Google.",
      ""
    ) +
    `<div class="stg-divider"></div>` +
    row(
      "Check for updates",
      "Checks GitHub releases for a newer YouTube. Nothing is installed without you.",
      `<button type="button" class="btn" id="yt-check-update">Check for updates</button>`
    ) +
    `</div>` +
    `<div class="stg-card">` +
    features.map(([t, h], i) => (i ? `<div class="stg-divider"></div>` : "") + row(t, h, "")).join("") +
    `</div>` +
    `<div class="stg-card">` + infoRows +
    `<div class="stg-divider"></div>` +
    row("GitHub", "Source code and issues.", `<a class="btn" href="https://github.com/VertexShihab/YouTube" target="_blank" rel="noreferrer">Open GitHub</a>`) +
    `<div class="stg-divider"></div>` +
    row("Releases", android ? "Download the latest APK and read what's new." : "Download the latest installer and read what's new.", `<a class="btn" href="https://github.com/VertexShihab/YouTube/releases" target="_blank" rel="noreferrer">Open releases</a>`) +
    `</div>` +
    ((extra.startupMarks || []).length
      ? `<div class="stg-card yt-startup-marks"><details><summary class="stg-row"><span class="pf-sw-text"><b>Diagnostics</b><em>Startup timing, milliseconds from launch.</em></span></summary>` +
        extra.startupMarks.map((m) => row(m.name, `${m.ms} ms`, "")).join("") +
        `</details></div>`
      : "") +
    `</section>`
  );
}

/** Privacy section: incognito toggle. */
export function renderPrivacySection(incognito) {
  return section(
    "Privacy",
    toggleRow(
      "yt-setting-incognito",
      "Incognito",
      "While on, watch history, searches and resume positions are not recorded, and Continue watching is hidden.",
      !!incognito
    )
  );
}

/** Proxy section: host/port/type, saved for the backend worker.
 *  Stored at localStorage yt.proxy.v1 {enabled,type,host,port}. */
export function renderProxySection(proxy) {
  const p = proxy || { enabled: false, type: "http", host: "", port: null };
  const typeOpts = PROXY_TYPES.map(
    (t) => `<option value="${t}"${t === p.type ? " selected" : ""}>${t.toUpperCase()}</option>`
  ).join("");
  return section(
    "Proxy",
    toggleRow("yt-proxy-enabled", "Use a proxy", "Route YouTube traffic through a proxy server.", !!p.enabled) +
      `<div class="stg-divider"></div>` +
      `<div class="stg-row yt-proxy-row${p.enabled ? "" : " stg-dimmed"}"><span class="pf-sw-text"><b>Proxy server</b><em>Host, port and type. Saved on this device and applied by the app backend.</em></span>` +
      `<span class="stg-ctl yt-proxy-ctl">` +
      `<select id="yt-proxy-type" class="yt-stg-select" aria-label="Proxy type">${typeOpts}</select>` +
      `<input id="yt-proxy-host" class="yt-stg-input" type="text" placeholder="127.0.0.1" value="${escapeHtml(p.host || "")}" aria-label="Proxy host" autocomplete="off" spellcheck="false" />` +
      `<input id="yt-proxy-port" class="yt-stg-input yt-proxy-port" type="number" min="1" max="65535" placeholder="8080" value="${p.port ? escapeHtml(String(p.port)) : ""}" aria-label="Proxy port" />` +
      `<button type="button" class="btn" id="yt-proxy-save">Save</button>` +
      `</span></div>` +
      `<div class="stg-row yt-proxy-note-row" id="yt-proxy-note" hidden><span class="pf-sw-text"><em>Restart YouTube to apply the new proxy. The running app keeps the proxy it started with.</em></span></div>`
  );
}

/**
 * Parses the proxy fields into the stored shape, or an error the
 * user can act on. A pasted "http://host:port/path" is understood
 * (scheme/path dropped, the port taken when the port field is
 * empty) instead of being stored as a host that can never resolve.
 * Validation happens before anything is persisted: an enabled
 * proxy with no usable host/port is never written to storage.
 */
export function parseProxyInput({ enabled, type, host, port } = {}) {
  let h = String(host || "").trim();
  h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  h = h.split("/")[0];
  if (h.includes("@")) h = h.slice(h.lastIndexOf("@") + 1);
  let p = Number(port) || null;
  if (h.startsWith("[")) {
    const close = h.indexOf("]");
    if (close > 0) {
      const rest = h.slice(close + 1);
      if (!p && /^:\d+$/.test(rest)) p = Number(rest.slice(1));
      h = h.slice(1, close);
    }
  } else if ((h.match(/:/g) || []).length === 1) {
    const [onlyHost, onlyPort] = h.split(":");
    if (/^\d+$/.test(onlyPort)) {
      if (!p) p = Number(onlyPort);
      h = onlyHost;
    }
  }
  h = h.trim();
  const proxy = {
    enabled: !!enabled,
    type: PROXY_TYPES.includes(type) ? type : "http",
    host: h,
    port: Number.isInteger(p) && p >= 1 && p <= 65535 ? p : null,
  };
  if (proxy.enabled && (!proxy.host || /\s/.test(proxy.host) || !proxy.port)) {
    return { error: "Enter a proxy host and a port between 1 and 65535, or turn the proxy off" };
  }
  return { proxy };
}

export function renderAppearancePage() {
  const theme = getTheme();
  const seg = (value, label) =>
    `<button type="button" class="pf-seg-btn${theme === value ? " on" : ""}" data-theme-choice="${value}" aria-pressed="${theme === value}">${label}</button>`;
  const applied = getAppliedPresetId();
  const presetCards = THEME_PRESETS.map((p) => {
    const on = applied === p.id;
    return (
      // No role/tabindex on the card: the Apply button inside is
      // the keyboard control (a focusable card wrapping a button
      // is nested interactive). Card click still applies by mouse.
      // Preview colours come from the stylesheet per data-preset
      // (styles-settings.css --thm-* vars, kept in sync with
      // themes.js by yt-settings.test.mjs), not inline style
      // attributes: on the user's PC the inline backgrounds did
      // not paint and every card read pale/blank in light theme
      // (2026-12-27 screenshot), while the same markup painted
      // in headless Chromium.
      `<div class="thm-card${on ? " on" : ""}" data-preset="${p.id}">` +
      `<div class="thm-preview"><span class="thm-preview-bar"></span>` +
      `<span class="thm-preview-line wide"></span><span class="thm-preview-line"></span>` +
      `<span class="thm-preview-pill"></span>` +
      `<span class="thm-preview-light"><span></span></span></div>` +
      `<div class="thm-meta"><b>${escapeHtml(p.name)}</b><em>${escapeHtml(p.desc.replace("anime you're viewing", "video you're viewing"))}</em></div>` +
      `<div class="thm-foot"><span class="thm-swatches">${(p.swatches || [])
        .map(() => `<span class="thm-swatch"></span>`)
        .join("")}</span>` +
      `<button type="button" class="btn small thm-apply" data-preset-apply="${p.id}" aria-label="Apply ${escapeHtml(p.name)}"${on ? " disabled" : ""}>${on ? "Applied" : "Apply"}</button></div></div>`
    );
  }).join("");
  const mode = getAccentMode();
  const custom = getCustomAccent();
  const accentChip = (value, label, dot) =>
    `<button type="button" class="ac-chip${mode === value ? " on" : ""}" data-accent-mode="${value}" aria-pressed="${mode === value}">` +
    (dot ? `<span class="ac-dot" style="background:${dot}"></span>` : "") +
    `${label}</button>`;
  const currentFont = getFont();
  const fontCards = FONTS.map((f) => {
    const on = currentFont === f.id;
    return (
      `<div class="thm-card${on ? " on" : ""}" data-font="${f.id}">` +
      `<div class="fnt-preview" style="font-family:${escapeHtml(fontFamily(f.id))}"><span class="fnt-aa">Aa</span><span class="fnt-sample">Watch later</span></div>` +
      `<div class="thm-meta"><b>${escapeHtml(f.name)}</b><em>${escapeHtml(f.desc)}</em></div>` +
      `<div class="thm-foot"><span></span><button type="button" class="btn small thm-apply" data-font-apply="${f.id}" aria-label="Use ${escapeHtml(f.name)}"${on ? " disabled" : ""}>${on ? "Applied" : "Apply"}</button></div></div>`
    );
  }).join("");

  return (
    section(
      "Theme",
      row(
        "Appearance",
        `${isAndroid() ? "Auto follows your phone." : "Auto follows Windows."} Currently ${resolvedTheme()}.`,
        `<span class="pf-seg stg-seg">${seg("auto", "Auto")}${seg("dark", "Dark")}${seg("light", "Light")}</span>`
      ) +
        `<div class="stg-divider"></div>` +
        toggleRow("yt-setting-motion", "Reduce motion", "Turns off page transitions and hero rotation.", getPref(PREF_KEYS.reduceMotion))
    ) +
    `<section class="stg-section"><div class="stg-section-head"><h3>Theme presets</h3></div><div class="thm-grid">${presetCards}</div></section>` +
    section(
      "Accent colour",
      `<div class="stg-row stack stg-accent"><span class="pf-sw-text"><b>Accent</b><em>Poster follows the thumbnail of the video on screen. Picking a colour by hand clears the preset.</em></span>` +
        `<span class="stg-ctl"><span class="ac-modes">${accentChip("poster", "Poster", "")}${accentChip("red", "YouTube red", "#ff3048")}${accentChip("custom", "Custom", custom)}</span>` +
        `<span class="stg-color-ctl"><input type="color" class="brd-color" id="yt-accent-custom" value="${custom}" aria-label="Custom accent colour" /><em>${escapeHtml(custom)}</em></span></span></div>`
    ) +
    `<section class="stg-section"><div class="stg-section-head"><h3>Font</h3></div><div class="thm-grid">${fontCards}</div></section>`
  );
}

/** Settings > Theme settings (RVX branding): app icon picker, app name,
 *  header wordmark, splash screen and custom dark/light colours. */
export function renderBrandingPage() {
  const b = getBranding();
  const theme = resolvedTheme();
  const name = appName(b);
  const android = isAndroid();
  // RVX layout (8.mp4): App icon is one dedicated option box showing
  // the selected icon name; tapping it opens the icon list, one row
  // per icon with its name (not a bare grid). The Appearance
  // auto/dark/light segment lives only on the Appearance page.
  const iconRows = BRAND_ICONS.map((ic) => {
    const on = b.icon === ic.id;
    return (
      `<button type="button" class="brd-icon-row${on ? " on" : ""}" data-brand-icon-pick="${ic.id}" aria-pressed="${on}">` +
      `<img src="${appIconSrc(ic.id)}" alt="" loading="lazy" />` +
      `<span class="brd-icon-name">${escapeHtml(ic.label)}</span>` +
      (on ? `<span class="brd-icon-check" aria-hidden="true">✓</span>` : "") +
      `</button>`
    );
  }).join("");
  // App name: one dedicated box per name, green check on the pick.
  const nameRows = APP_NAMES.map((n) => {
    const on = b.nameId === n.id;
    return `<button type="button" class="brd-name-option${on ? " on" : ""}" data-brand-name="${n.id}" aria-pressed="${on}">` +
      `<span class="brd-icon-name">${escapeHtml(n.label)}</span>` +
      (on ? `<span class="brd-icon-check" aria-hidden="true">✓</span>` : "") + `</button>`;
  }).join("");
  const hasHeader = HEADER_ICON_IDS.includes(b.icon);
  const size = b.splashSize;
  const darkValue = b.darkBg || "#0f0f0f";
  const lightValue = b.lightBg || "#ffffff";
  const colorRow = (title, hint, id, value, resetId, hasCustom) =>
    `<div class="stg-row stg-color-row"><span class="pf-sw-text"><b>${title}</b>` +
    `<em class="stg-select-value">${escapeHtml(hasCustom ? value : "Theme default")}</em><em class="stg-hint">${hint}</em></span>` +
    `<span class="stg-ctl stg-color-ctl"><input type="color" class="brd-color" id="${id}" value="${value}" aria-label="${title} background color" />` +
    `<button type="button" class="btn small" id="${resetId}"${hasCustom ? "" : " disabled"}>Reset</button></span></div>`;
  return (
    `<section class="stg-section"><div class="stg-section-head"><h3>App Theme</h3></div>` +
    `<div class="stg-card">` +
    `<button type="button" class="brd-icon-box" id="yt-brand-icon-box" aria-expanded="false">` +
    `<img src="${appIconSrc(b.icon)}" alt="" />` +
    `<span class="pf-sw-text"><b>App icon</b><em>${escapeHtml(iconLabel(b.icon))}</em></span>` +
    `<span class="brd-icon-chev" aria-hidden="true">›</span></button>` +
    `<div class="brd-icon-list" id="yt-brand-icon-list" hidden>${iconRows}</div>` +
    `</div>` +
    `<p class="stg-section-note">RVX icon pack. The chosen icon is used in the top bar, the Vertex Settings entry and on Android as the launcher icon; its dedicated splash animation plays when the app opens.</p></section>` +
    section(
      "App name",
      nameRows +
        `<div class="stg-row brd-custom-row${b.nameId === "custom" ? "" : " stg-dimmed"}"><span class="pf-sw-text"><b>Custom app name</b>` +
        `<em>Shown as “${escapeHtml(name)}”.</em></span>` +
        `<span class="stg-ctl"><input type="text" id="yt-brand-custom-name" maxlength="24" placeholder="Custom app name" aria-label="Custom app name" value="${escapeHtml(b.customName)}"${b.nameId === "custom" ? "" : " disabled"} /></span></div>`
    ) +
    section(
      "Header",
      toggleRow(
        "yt-setting-brand-header",
        "Show RVX header wordmark",
        hasHeader
          ? android
            ? `Uses the ${iconLabel(b.icon)} wordmark (${theme} theme) in the top bar instead of the plain app name.`
            : `Uses the ${iconLabel(b.icon)} wordmark (${theme} theme) in the sidebar and the player bar instead of the plain app name.`
          : "The selected icon has no RVX wordmark — the app name is shown next to the icon.",
        b.header
      ) +
        `<div class="stg-divider"></div>` +
        toggleRow(
          "yt-setting-brand-icon-vertex",
          "Use icon in Vertex settings",
          "Use the selected app icon for the Vertex Settings entry and its app card.",
          b.iconInVertex
        )
    ) +
    section(
      "Splash screen",
      toggleRow(
        "yt-setting-system-splash",
        "Use as system splash",
        "On: the selected icon's dedicated animation plays when the app opens instead of the stock YouTube splash. Off: stock YouTube splash.",
        b.systemSplash
      ) +
        `<div class="stg-divider"></div>` +
        `<div class="stg-row stg-slider-row${b.systemSplash ? "" : " stg-dimmed"}"><span class="pf-sw-text"><b>Splash animation size</b>` +
        `<em>Scales the splash art (${SPLASH_SIZE_MIN}%–${SPLASH_SIZE_MAX}%).</em></span>` +
        `<output class="stg-slider-value" id="yt-splash-size-out">${size}%</output>` +
        `<span class="stg-slider-ctl">` +
        `<button type="button" class="stg-step-btn" data-splash-step="-1" aria-label="Decrease splash animation size">−</button>` +
        `<span class="stg-slider-min">${SPLASH_SIZE_MIN}%</span>` +
        `<input type="range" id="yt-setting-splash-size" min="${SPLASH_SIZE_MIN}" max="${SPLASH_SIZE_MAX}" step="5" value="${size}" aria-label="Splash animation size" />` +
        `<span class="stg-slider-max">${SPLASH_SIZE_MAX}%</span>` +
        `<button type="button" class="stg-step-btn" data-splash-step="1" aria-label="Increase splash animation size">+</button>` +
        `</span></div>` +
        `<div class="stg-divider"></div>` +
        `<div class="stg-row brd-preview-row"><span class="pf-sw-text"><b>Preview splash</b>` +
        `<em>Plays the selected icon's splash animation now.</em></span>` +
        `<span class="stg-ctl"><button type="button" class="btn small" id="yt-brand-preview-splash">Preview</button></span></div>`
    ) +
    section(
      "Theme colors",
      colorRow("Dark theme color", "Overrides the dark background colour. Reset to follow the theme preset again.",
        "yt-brand-dark-bg", darkValue, "yt-brand-dark-bg-reset", !!b.darkBg) +
        `<div class="stg-divider"></div>` +
        colorRow("Light theme color", "Overrides the light background colour. Reset to follow the theme preset again.",
          "yt-brand-light-bg", lightValue, "yt-brand-light-bg-reset", !!b.lightBg)
    )
  );
}

function renderGeneralPage(deps, variant = "") {
  const collapsed = document.documentElement.classList.contains("sidebar-collapsed");
  const desktopRows = isAndroid() ? "" :
    toggleRow("yt-setting-collapse", "Collapse sidebar", "Shows the 68px icon rail instead of labels.", collapsed) +
      `<div class="stg-divider"></div>` +
      toggleRow("yt-setting-autostart", "Start with Windows", "Opens YouTube when you sign in to Windows.", getPref(PREF_KEYS.autostart)) +
      `<div class="stg-divider"></div>` +
      toggleRow("yt-setting-tray", "Close to tray", "Closing the window keeps YouTube running in the tray.", getPref(PREF_KEYS.closeToTray)) +
      `<div class="stg-divider"></div>`;
  const rvx = getRvx();
  const rvxToggle = (key, title, hint) =>
    `<label class="stg-row stg-row-toggle"><span class="pf-sw-text"><b>${title}</b><em>${hint}</em><em class="stg-state">${rvx[key] ? "On" : "Off"}</em></span>` +
    `<span class="stg-ctl"><span class="pf-sw stg-sw"><input type="checkbox" data-rvx-toggle="${key}"${rvx[key] ? " checked" : ""} /><span class="track"></span></span></span></label>`;
  const themeLink = variant === "vertex"
    ? `<section class="stg-section"><div class="stg-card">` +
      subpageRow("branding", "general", "Theme settings", "App icon, app name, header, splash and theme colors.") +
      `</div></section>`
    : "";
  return themeLink + section(
    "General",
    row(
      "Start page",
      "The tab the app opens on. Applies on the next app open.",
      `<select class="yt-stg-select" data-rvx-select="startPage" aria-label="Start page">` +
        [["home", "Home"], ["subscriptions", "Subscriptions"], ["shorts", "Shorts"]]
          .map(([v, l]) => `<option value="${v}"${rvx.startPage === v ? " selected" : ""}>${l}</option>`).join("") +
        `</select>`
    ) +
      `<div class="stg-divider"></div>` +
      rvxToggle("hideNavLabels", "Hide navigation labels", "Shows only icons in the bottom navigation bar.") +
      `<div class="stg-divider"></div>` +
      rvxToggle("hideCreateBtn", "Hide Create button", "Hides the video (Create) button in the top bar.") +
      `<div class="stg-divider"></div>` +
      rvxToggle("copyLongPress", "Copy on long-press", "Hold a video title or a comment to copy its text.") +
      `<div class="stg-divider"></div>` +
    desktopRows +
      row(
        "Reset settings",
        "Appearance, playback and general preferences go back to defaults. Sign-in, downloads and watch history stay.",
        `<button type="button" class="btn" id="yt-setting-reset">Reset</button>`
      )
  );
}

export const SHORTCUTS = [
  ["Ctrl+1 … Ctrl+7", "Home, Shorts, Subscriptions, Library, History, Downloads, Profile"],
  ["Ctrl+K", "Search"],
  ["Ctrl+,", "Settings"],
  ["Ctrl+B", "Collapse or expand the sidebar"],
  ["Ctrl+D", "Switch dark / light theme"],
  ["Ctrl+R", "Reload the current page"],
  ["Ctrl+W", "Close the top layer (menu, settings, dialog)"],
  ["Esc", "Close the top layer, then search"],
  ["F11", "Whole-window fullscreen"],
];

/** Player keys, verified against yt-chrome.js onKey. */
export const PLAYER_SHORTCUTS = [
  ["Space / K", "Play or pause"],
  ["J / L or Left / Right", "Back or forward 10 seconds"],
  ["Up / Down", "Volume up or down"],
  ["M", "Mute or unmute"],
  ["C", "Captions on or off"],
  ["F", "Player fullscreen"],
  ["I", "Picture-in-picture"],
  ["A / Shift+A", "Cycle aspect ratio"],
  ["+ / -", "Playback speed up or down"],
  ["N / P", "Next or previous in queue"],
  ["G / H", "Subtitle delay -100 ms / +100 ms (Shift for 500 ms)"],
];

export function renderShortcutsPage() {
  const grid = (title, list) =>
    `<section class="stg-section"><div class="stg-section-head"><h3>${escapeHtml(title)}</h3></div>` +
    `<div class="stg-card stg-card-grid">` +
    list.map(
      ([keys, label]) =>
        `<div class="stg-row"><span class="pf-sw-text"><b>${escapeHtml(label)}</b></span><span class="stg-ctl"><kbd class="stg-kbd">${escapeHtml(keys)}</kbd></span></div>`
    ).join("") +
    `</div></section>`;
  return grid("Keyboard shortcuts", SHORTCUTS) + grid("Player", PLAYER_SHORTCUTS);
}

/** The My data section: storage + clear cache, backup
 *  export/import, diagnostics export. */
export function renderMyDataSection(counts = { errors: 0, attempts: 0 }, storage = null, storageFailed = false, variant = "") {
  if (variant === "root") return renderStorageSection(storage, storageFailed);
  const backupSection = variant === "backup" ? "" : section(
      "Backup",
      row(
        "Export backup",
        "Settings and preferences as one JSON file. Sign-in and downloads are not included.",
        `<button type="button" class="btn" id="yt-data-export">Export</button>`
      ) +
        `<div class="stg-divider"></div>` +
        row(
          "Import backup",
          "Restores settings and preferences from a backup file. Sign-in and downloads stay as they are.",
          `<button type="button" class="btn" id="yt-data-import">Import</button>` +
            `<input type="file" id="yt-data-file" accept="application/json,.json" hidden />`
        )
    );
  return (
    (variant === "backup" ? "" : renderStorageSection(storage, storageFailed)) +
    backupSection +
    section(
      "Subscriptions and history",
      row(
        "Export subscriptions and history",
        "Subscriptions, local watch history, queue and playlists as one JSON file.",
        `<button type="button" class="btn" id="yt-data-export-library">Export</button>`
      ) +
        `<div class="stg-divider"></div>` +
        row(
          "Import subscriptions and history",
          "Restores subscriptions, local history, queue and playlists from an export file. When signed in, the subscriptions are also added to your YouTube account; playlists stay local.",
          `<button type="button" class="btn" id="yt-data-import-library">Import</button>` +
            `<input type="file" id="yt-data-library-file" accept="application/json,.json" hidden />`
        )
    ) +
    section(
      "Diagnostics",
      row(
        "Export diagnostics log",
        `App version, settings and recent playback/error notes (${counts.errors} errors, ${counts.attempts} playback attempts), sanitised — no cookies or tokens.`,
        `<button type="button" class="btn" id="yt-data-diagnostics">Export log</button>`
      )
    )
  );
}

/* ------------------------------- sheet ------------------------------ */

let openSheetClose = null;
let openSheetShow = null;
let openingPromise = null;

export function isSettingsOpen() {
  return !!openSheetClose || !!openingPromise;
}

export function closeSettings() {
  // While the sheet is still loading (status/account fetches) a
  // second gear click / Ctrl+, is a double-click, not a close:
  // the sheet opens once and can be closed once it is visible.
  if (openingPromise) return;
  openSheetClose?.();
}

/** Keeps the html class boot.js paints in step with the body class
 *  applyReduceMotion owns, so toggling off really turns it off. */
function syncReduceMotionClass() {
  const on = getPref(PREF_KEYS.reduceMotion);
  document.body?.classList.toggle("reduce-motion", on);
  document.documentElement?.classList.toggle("reduce-motion", on);
}

/** A backend error as a sentence, never a raw TypeError. */
function friendlyError(err, fallback) {
  const msg = err?.message || "";
  return msg && !/is not a function|undefined/.test(msg) ? msg : fallback;
}

/**
 * Opens the settings sheet over the current page.
 * deps: { youtube, state, appVersion(), onSignIn(status),
 * onSignOut(), setMaxHeight(h), setSponsorBlock(on),
 * onSidebarToggle(collapsed), onReset() }
 */
export async function openSettings(deps = {}, startPage = null) {
  if (openSheetClose) {
    // Already open: go to the asked page instead of closing under
    // the caller (the gear / Ctrl+, toggle is the app's job).
    if (startPage) openSheetShow?.(startPage);
    return openSheetClose;
  }
  if (openingPromise) return openingPromise;
  openingPromise = openSettingsInner(deps, startPage || "");
  try {
    return await openingPromise;
  } finally {
    openingPromise = null;
  }
}

async function openSettingsInner(deps, startPage) {
  const api = deps.youtube || window.youtube;
  const state = deps.state || {};
  let status = { signedIn: false };
  let dataDir = {};
  let appVersion = "";
  let storage = null;
  let storageFailed = false;
  let storageLoading = false;
  const returnFocus = document.activeElement;
  // Paint first, fill in behind: the sheet used to await status,
  // account, dataDir and appVersion serially before anything
  // showed. The root/Vertex screens need none of them, so paint
  // from the shell's known state now and let the four reads run
  // in parallel; when they land, the nav/current page repaint
  // only if they actually use the late values.
  status = { signedIn: !!state.signedIn, channel: state.channel || "" };
  let account = state.account || null;
  const lateReads = Promise.allSettled([
    Promise.resolve().then(() => api.status()),
    state.signedIn && api.account
      ? Promise.resolve().then(() => api.account())
      : Promise.resolve(null),
    Promise.resolve().then(() => api.dataDir()),
    deps.appVersion
      ? Promise.resolve().then(() => deps.appVersion())
      : Promise.resolve(""),
  ]);

  // Android (APK): single-column settings — the list is the root screen
  // (Vertex Settings on top, YouTube settings below) and a category
  // opens as its own page with a back arrow.
  const mobile = isAndroid();
  const pages = settingsPagesFor(mobile);
  const overlay = document.createElement("div");
  overlay.className = "stg-overlay" + (mobile ? " stg-mobile" : "");
  overlay.innerHTML =
    `<div class="stg-scrim"></div>` +
    `<div class="stg stg-sheet" role="dialog" aria-modal="true" aria-label="Settings" tabindex="-1">` +
    `<div class="stg-nav">` +
    `<label class="stg-search"><span class="stg-search-ico">${icon("search", 15)}</span>` +
    `<input class="stg-search-input" type="search" placeholder="Search settings" aria-label="Search settings" />` +
    `<button type="button" class="stg-search-clear" aria-label="Clear search" hidden>${icon("close", 13)}</button></label>` +
    `<div class="stg-nav-scroll"></div></div>` +
    `<div class="stg-head"><button type="button" class="stg-head-back" data-settings-back aria-label="Back" hidden>${icon("chevronLeft", 18)}</button>` +
    `<span class="stg-crumb-root">Settings</span>` +
    `<span class="stg-crumb-chev">${icon("chevronRight", 14)}</span>` +
    `<span class="stg-crumb-page"></span><span class="stg-head-flex"></span>` +
    `<button type="button" class="stg-head-btn" data-settings-close aria-label="Close settings">${icon("close", 16)}</button></div>` +
    `<div class="stg-body"><div class="stg-column"></div></div>` +
    `</div>`;
  document.body.append(overlay);
  document.body.classList.add("settings-open");
  requestAnimationFrame(() => overlay.classList.add("open"));
  document.getElementById("settings-btn")?.classList.add("stg-open");

  const column = overlay.querySelector(".stg-column");
  const body = overlay.querySelector(".stg-body");
  const crumb = overlay.querySelector(".stg-crumb-page");
  const backBtn = overlay.querySelector("[data-settings-back]");
  let currentPage = pages.some((p) => p.key === startPage) ? startPage : (mobile ? null : "appearance");
  // Android hierarchy: "root" (YouTube normal settings + the
  // Vertex Settings box) -> "vertex" (category cards) -> page.
  let mobileLevel = "root";
  let pageFromVertex = false;
  let currentVariant = "";
  let subpageReturn = null;
  const navScroll = overlay.querySelector(".stg-nav-scroll");
  // An imported backup applies now, not at the next launch: every
  // key the file carried is pushed through the same live paths its
  // own control uses. Keys the file did not carry keep their values.
  const applyImportedSettings = async (settings) => {
    const has = (key) => Object.prototype.hasOwnProperty.call(settings, key);
    if (has("youtube.theme") && ["auto", "dark", "light"].includes(settings["youtube.theme"])) {
      setTheme(settings["youtube.theme"]);
    }
    if (has("youtube.font")) setFont(settings["youtube.font"]);
    if (has("youtube.accent-mode") || has("youtube.accent-custom") || has("youtube.theme-preset")) {
      setAccentMode(getAccentMode(), getCustomAccent());
      const presetId = settings["youtube.theme-preset"];
      if (presetId && getAppliedPresetId() === presetId) applyThemePreset(presetId);
      else if (!presetId) clearThemePreset();
    }
    if (has("youtube.sidebar-state")) {
      deps.onSidebarToggle?.(settings["youtube.sidebar-state"] === "collapsed");
    }
    if (has("yt.max-height")) deps.setMaxHeight?.(normalizeQualityPref(settings["yt.max-height"]));
    if (has("yt.sponsorblock")) deps.setSponsorBlock?.(settings["yt.sponsorblock"] !== "off");
    if (has("yt.dearrow")) {
      setDeArrow(settings["yt.dearrow"] === "on");
      deps.onDeArrowToggle?.(settings["yt.dearrow"] === "on");
    }
    if (has(PREF_KEYS.reduceMotion)) {
      applyReduceMotion();
      syncReduceMotionClass();
    }
    if (has(PREF_KEYS.autostart)) {
      try { await window.desktop?.setAutostart?.(getPref(PREF_KEYS.autostart)); } catch { /* boot re-applies */ }
    }
    if (has(PREF_KEYS.closeToTray)) {
      try { await window.desktop?.setCloseToTray?.(getPref(PREF_KEYS.closeToTray)); } catch { /* boot re-applies */ }
    }
    if (has("yt.proxy.v1")) {
      try { await api.setProxy?.(getProxySetting()); } catch { /* restart applies */ }
    }
    window.dispatchEvent(new CustomEvent(MEDIA_PREFS_EVENT));
    window.dispatchEvent(new CustomEvent("yt:player-prefs"));
  };
  const doExportBackup = () => {
    try {
      exportBackup();
      toast("Backup exported");
    } catch {
      toast("Could not export the backup");
    }
  };
  const doImportBackupFile = async (file) => {
    if (!file) return false;
    let parsed;
    try {
      parsed = parseBackup(JSON.parse(await file.text()));
    } catch (e) {
      toast(e instanceof SyntaxError ? "That file is not a YouTube backup." : e?.message || "That file is not a YouTube backup.");
      return false;
    }
    const ok = await confirmModal({
      title: "Import backup?",
      body: "Settings and preferences from the backup replace the current ones. Sign-in and downloads stay as they are.",
      confirmLabel: "Import",
    });
    if (!ok) return false;
    const count = applyBackup(parsed);
    await applyImportedSettings(parsed.settings);
    deps.onBackupImported?.();
    toast(
      `Backup imported (${count} settings)` +
        (getProxySetting().enabled && parsed.settings["yt.proxy.v1"] ? " — restart YouTube to apply the proxy" : "")
    );
    return true;
  };
  const navRow = (p) =>
    `<button type="button" class="stg-nav-row${p.level === "youtube" ? " stg-yt-row" : ""}" data-settings-page="${p.key}" data-settings-entry="${p.entry || p.key}" data-settings-variant="${p.variant || ""}">` +
    `<span class="stg-nav-ico">${icon(p.iconName, 20)}</span><span class="stg-nav-label">${p.label}</span>` +
    (p.level === "vertex" ? `<span class="stg-nav-chev">${icon("chevronRight", 16)}</span>` : "") +
    `</button>`;
  const renderNav = () => {
    if (!mobile) {
      navScroll.innerHTML = pages.map((p) =>
        `<button type="button" class="stg-nav-row" data-settings-page="${p.key}">` +
        `<span class="stg-nav-ico">${icon(p.iconName, 17)}</span><span class="stg-nav-label">${p.label}</span></button>`
      ).join("");
    } else if (mobileLevel === "vertex") {
      const vertex = pages.filter((p) => p.level === "vertex");
      navScroll.innerHTML =
        `<div class="stg-app-card stg-vertex-card"><img class="stg-app-mark" src="${vertexIconSrc()}" alt="" />` +
        `<b>Vertex Settings</b>` +
        `<em>${appVersion ? `Version ${escapeHtml(appVersion)}` : "Theme, player and feed settings"}</em></div>` +
        vertex.map(navRow).join("") +
        `<div class="stg-nav-group">Backup</div>` +
        `<button type="button" class="stg-nav-row stg-backup-row" data-backup-action="export">` +
        `<span class="pf-sw-text"><b>Export backup</b><em>Settings and preferences as one JSON file. Sign-in and downloads are not included.</em></span></button>` +
        `<button type="button" class="stg-nav-row stg-backup-row" data-backup-action="import">` +
        `<span class="pf-sw-text"><b>Import backup</b><em>Restores settings and preferences from a backup file. Sign-in and downloads stay as they are.</em></span></button>` +
        `<input type="file" id="yt-vertex-backup-file" accept="application/json,.json" hidden />` +
        `<button type="button" class="stg-nav-row stg-backup-row" data-backup-page>` +
        `<span class="pf-sw-text"><b>Subscriptions, history and diagnostics</b><em>Export or import subscriptions and history, or save a diagnostics log.</em></span>` +
        `<span class="stg-nav-chev">${icon("chevronRight", 16)}</span></button>`;
    } else {
      const root = pages.filter((p) => p.level === "youtube");
      navScroll.innerHTML =
        `<button type="button" class="stg-vertex-box" data-settings-vertex>` +
        `<img class="stg-app-mark" src="${vertexIconSrc()}" alt="" />` +
        `<span class="stg-app-text"><b>Vertex Settings</b></span>` +
        `<span class="stg-nav-chev">${icon("chevronRight", 18)}</span></button>` +
        root.map((p, i) => {
          const prev = root[i - 1];
          const group = p.group !== prev?.group
            ? `<div class="stg-nav-group stg-yt-group">${escapeHtml(p.group)}</div>` : "";
          return group + navRow(p);
        }).join("");
    }
    navScroll.querySelectorAll("[data-settings-page]").forEach((btn) =>
      btn.addEventListener("click", () => showPage(btn.dataset.settingsPage, {
        entry: btn.dataset.settingsEntry, variant: btn.dataset.settingsVariant || "",
      }))
    );
    navScroll.querySelector("[data-settings-vertex]")?.addEventListener("click", showVertex);
    navScroll.querySelector('[data-backup-action="export"]')?.addEventListener("click", doExportBackup);
    const vertexFile = navScroll.querySelector("#yt-vertex-backup-file");
    navScroll.querySelector('[data-backup-action="import"]')?.addEventListener("click", () => vertexFile?.click());
    vertexFile?.addEventListener("change", async () => {
      const file = vertexFile.files?.[0];
      vertexFile.value = "";
      await doImportBackupFile(file);
    });
    navScroll.querySelector("[data-backup-page]")?.addEventListener("click", () =>
      showPage("data", { entry: "vertex:data", variant: "backup", label: "Backup" }));
  };

  let unregister = () => {};
  let closeTimer = null;
  const close = () => {
    unregister();
    overlay.classList.remove("open");
    document.getElementById("settings-btn")?.classList.remove("stg-open");
    clearTimeout(closeTimer);
    // settings-open (title-bar dim strip) drops with the scrim
    // fade, not before it; a sheet reopened inside the fade keeps
    // the class.
    closeTimer = setTimeout(() => {
      overlay.remove();
      if (!document.querySelector(".stg-overlay.open")) {
        document.body.classList.remove("settings-open");
      }
    }, 170);
    if (openSheetClose === close) openSheetClose = null;
    if (openSheetShow === showPage) openSheetShow = null;
    // Focus goes back where it came from (the gear, usually);
    // <body> means nothing had focus, so the gear takes it.
    const back =
      returnFocus?.isConnected && returnFocus !== document.body
        ? returnFocus
        : document.getElementById("settings-btn");
    back?.focus?.({ preventScroll: true });
  };
  // Sign-in/out deps re-route the page under the sheet, and routing
  // closes every layer — including this sheet. The account page is
  // meant to stay up showing the new state, so re-attach instead
  // of rendering into a detached overlay.
  const ensureOpen = () => {
    if (overlay.isConnected && openSheetClose === close) return;
    clearTimeout(closeTimer);
    if (!overlay.isConnected) document.body.append(overlay);
    document.body.classList.add("settings-open");
    overlay.classList.add("open");
    document.getElementById("settings-btn")?.classList.add("stg-open");
    unregister = registerLayer(close);
    openSheetClose = close;
    openSheetShow = showPage;
  };
  unregister = registerLayer(close);
  openSheetClose = close;
  overlay.querySelector(".stg-scrim").addEventListener("mousedown", close);
  overlay.querySelector("[data-settings-close]").addEventListener("click", close);
  // aria-modal means Tab stays in the sheet.
  overlay.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const focusables = [...overlay.querySelectorAll(
      'button:not([disabled]), input:not([disabled]):not([type="file"]), select:not([disabled]), a[href]'
    )].filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && (document.activeElement === first || !overlay.contains(document.activeElement))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });

  const pageHtml = (key, variant = "") => {
    switch (key) {
      case "appearance":
        return renderAppearancePage();
      case "branding":
        return renderBrandingPage();
      case "player":
        return renderRvxPlayerPage();
      case "miniplayer":
        return renderRvxMiniPlayerPage();
      case "shorts":
        return renderRvxShortsPage();
      case "hide":
        return renderRvxHidePage();
      case "swipe":
        return renderRvxSwipePage();
      case "dislike":
        return renderRvxDislikePage();
      case "sponsorblock": {
        let muted = [];
        try { muted = JSON.parse(localStorage.getItem("youtube.player.prefs") || "{}").sbMuted || []; } catch { /* ignore */ }
        return renderRvxSponsorPage(ytState.sponsorBlock !== false, Array.isArray(muted) ? muted : []);
      }
      case "general":
        if (variant === "root") return renderPrivacySection(isIncognito()) + renderProxySection(getProxySetting());
        if (variant === "vertex") return renderGeneralPage(deps, "vertex");
        return renderGeneralPage(deps) + renderPrivacySection(isIncognito()) + renderProxySection(getProxySetting());
      case "playback":
        let playerPrefs = {};
        try { playerPrefs = JSON.parse(localStorage.getItem("youtube.player.prefs") || "{}"); } catch { /* ignore */ }
        let autoplayNext = true;
        try { autoplayNext = !["off", "0"].includes(localStorage.getItem("yt.autoplay-next")); } catch { /* ignore */ }
        return renderPlaybackSection(state.maxHeight ?? 0, state.sponsorBlock !== false, {
          variant,
          autoplayNext,
          seekPreview: playerPrefs.seekPreview,
          autoPip: playerPrefs.autoPip,
          playbackDiagnostics: playerPrefs.playbackDiagnostics === true,
          mediaKeys: mediaKeysEnabled(localStorage),
          keepScreenOn: keepScreenOnEnabled(localStorage),
          dearrow: ytState.dearrow,
          qualityWifi: getQualityChoices().wifi,
          qualityMobile: getQualityChoices().mobile,
        }) + (variant === "root" ? "" : renderPlayerPrefsSection()) +
          (variant ? "" : renderDownloadsSection(dataDir));
      case "account":
        return renderAccountSection(status, account);
      case "data":
        return (variant === "root" ? renderDownloadsSection(dataDir) : "") +
          renderMyDataSection(diagnosticsCounts(), storage, storageFailed, variant);
      case "shortcuts":
        return renderShortcutsPage();
      case "about":
        return renderAboutSection(null, appVersion, { startupMarks: getStartupMarks() });
      default:
        return "";
    }
  };

  const crumbRoot = overlay.querySelector(".stg-crumb-root");
  // Android root screen: YouTube normal settings + Vertex box.
  const showRoot = () => {
    currentPage = null;
    mobileLevel = "root";
    pageFromVertex = false;
    currentVariant = "";
    subpageReturn = null;
    crumb.textContent = "";
    if (crumbRoot) crumbRoot.textContent = "Settings";
    overlay.classList.add("stg-mobile-root");
    overlay.classList.remove("stg-mobile-page", "stg-mobile-vertex");
    if (backBtn) backBtn.hidden = true;
    renderNav();
    column.innerHTML = "";
  };

  // Vertex Settings screen: search pill, app card, category cards.
  const showVertex = () => {
    currentPage = null;
    mobileLevel = "vertex";
    currentVariant = "";
    subpageReturn = null;
    crumb.textContent = "";
    if (crumbRoot) crumbRoot.textContent = "Vertex Settings";
    overlay.classList.add("stg-mobile-root", "stg-mobile-vertex");
    overlay.classList.remove("stg-mobile-page");
    if (backBtn) backBtn.hidden = false;
    renderNav();
    column.innerHTML = "";
  };

  const showPage = (key, opts = {}) => {
    const prevKey = currentPage;
    currentPage = key;
    if (opts.variant !== undefined) currentVariant = opts.variant;
    else if (key !== prevKey) currentVariant = "";
    if (opts.subpageReturn !== undefined) subpageReturn = opts.subpageReturn;
    else if (key !== prevKey) subpageReturn = null;
    const page = pages.find((p) => (p.entry || p.key) === opts.entry) ||
      pages.find((p) => p.key === key) || PAGES.find((p) => p.key === key);
    if (mobile && opts.entry) pageFromVertex = String(opts.entry).startsWith("vertex:");
    crumb.textContent = opts.label || (page ? page.label : "");
    if (crumbRoot) crumbRoot.textContent = pageFromVertex && mobile ? "Vertex Settings" : "Settings";
    if (mobile) {
      overlay.classList.remove("stg-mobile-root");
      overlay.classList.add("stg-mobile-page");
      if (backBtn) backBtn.hidden = false;
    }
    overlay.querySelectorAll("[data-settings-page]").forEach((btn) =>
      btn.classList.toggle("on", btn.dataset.settingsPage === key)
    );
    // Re-rendering the column drops keyboard focus to <body>;
    // remember which control had it and put it back on its twin.
    const active = document.activeElement;
    let focusKey = null;
    if (active && column.contains(active)) {
      focusKey = active.id
        ? `#${active.id}`
        : active.dataset.themeChoice
          ? `[data-theme-choice="${active.dataset.themeChoice}"]`
          : active.dataset.accentMode
            ? `[data-accent-mode="${active.dataset.accentMode}"]`
            : active.dataset.presetApply
              ? `[data-preset-apply="${active.dataset.presetApply}"]`
              : active.dataset.fontApply
                ? `[data-font-apply="${active.dataset.fontApply}"]`
                : null;
    }
    column.innerHTML =
      `<div class="stg-page-head"><span class="stg-page-ico">${icon(page?.iconName || "gear", 20)}</span>` +
      `<span class="stg-page-text"><h2>${escapeHtml(opts.label || page?.label || "")}</h2><p>${escapeHtml(page?.hint || "")}</p></span></div>` +
      pageHtml(key, currentVariant);
    body.scrollTop = opts.keepScroll ? (opts.scrollTop ?? body.scrollTop) : 0;
    wirePage();
    if (focusKey) {
      const twin = column.querySelector(focusKey);
      if (twin && !twin.disabled) twin.focus({ preventScroll: true });
      else overlay.querySelector(".stg-sheet")?.focus({ preventScroll: true });
    }
    if (opts.highlight) highlightRow(opts.highlight);
  };
  openSheetShow = showPage;

  // Search jump: land on the row, not just its page.
  const highlightRow = (label) => {
    const wanted = {
      Theme: "Appearance",
      "Accent colour": "Accent",
      "Sign in with Google": "Not signed in",
      "Subtitle style": "Subtitle size",
      Proxy: "Use a proxy",
    }[label] || label;
    const candidates = column.querySelectorAll(".stg-row, .stg-section-head, .stg-link-row, .brd-name-option, .brd-icon-box");
    const hit = [...candidates].find((el) => {
      const title = el.querySelector("b, h3")?.textContent?.trim() || "";
      return title === wanted || title.startsWith(wanted);
    });
    if (!hit) return;
    const bodyRect = body.getBoundingClientRect();
    const rect = hit.getBoundingClientRect();
    body.scrollTop += rect.top - bodyRect.top - body.clientHeight / 2 + rect.height / 2;
    hit.classList.add("stg-flash");
    setTimeout(() => hit.classList.remove("stg-flash"), 1700);
  };

  const loadStorage = async () => {
    // A failed load stays failed until clear-cache / a folder
    // change resets it: retrying on every re-render looped
    // load -> fail -> re-render -> load forever.
    if (storage || storageLoading || storageFailed) return;
    storageLoading = true;
    try {
      const [info, localCacheBytes] = await Promise.all([
        api.storageInfo ? api.storageInfo() : Promise.resolve(null),
        api.localCacheBytes ? api.localCacheBytes().catch(() => 0) : Promise.resolve(0),
      ]);
      if (info) storage = { ...info, localCacheBytes: Number(localCacheBytes) || 0 };
      else storageFailed = true;
    } catch {
      storageFailed = true;
    }
    storageLoading = false;
    if (currentPage === "data" && overlay.isConnected) {
      showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
    }
  };

  // RVX select dialog (Android): tapping a select row opens an
  // option list with a green check on the current value + Cancel.
  // The native select stays in the DOM as the value store, so every
  // existing change handler keeps working unchanged.
  const openSelectDialog = (select, title) => {
    overlay.querySelector(".stg-select-backdrop")?.remove();
    const backdrop = document.createElement("div");
    backdrop.className = "stg-select-backdrop";
    const options = [...select.options].filter((o) => !o.disabled);
    backdrop.innerHTML =
      `<div class="stg-select-dialog" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">` +
      `<h3>${escapeHtml(title)}</h3><div class="stg-select-options">` +
      options.map((o) =>
        `<button type="button" class="stg-select-option${o.value === select.value ? " on" : ""}" data-select-value="${escapeHtml(o.value)}">` +
        `<span>${escapeHtml(o.textContent)}</span>` +
        (o.value === select.value ? `<span class="stg-select-check" aria-hidden="true">✓</span>` : "") +
        `</button>`).join("") +
      `</div><button type="button" class="stg-select-cancel">Cancel</button></div>`;
    overlay.append(backdrop);
    const closeDialog = () => backdrop.remove();
    backdrop.addEventListener("click", (e) => { if (e.target === backdrop) closeDialog(); });
    backdrop.querySelector(".stg-select-cancel")?.addEventListener("click", closeDialog);
    backdrop.querySelectorAll("[data-select-value]").forEach((btn) =>
      btn.addEventListener("click", () => {
        select.value = btn.dataset.selectValue;
        select.dispatchEvent(new Event("change", { bubbles: true }));
        closeDialog();
      })
    );
    backdrop.querySelector(".stg-select-option.on, .stg-select-option")?.focus();
  };
  const enhanceAndroidRows = () => {
    if (!mobile) return;
    // Toggle subtitle states the current value.
    column.querySelectorAll(".stg-row-toggle input[type='checkbox']").forEach((el) =>
      el.addEventListener("change", () => {
        const state = el.closest?.(".stg-row")?.querySelector(".stg-state");
        if (state) state.textContent = el.checked ? "On" : "Off";
      })
    );
    column.querySelectorAll("select.yt-stg-select").forEach((select) => {
      const rowEl = select.closest(".stg-row");
      if (!rowEl || rowEl.dataset.selectEnhanced) return;
      // Rows with extra controls (custom speed, proxy) keep the
      // native select; a dialog would fight their inputs.
      if (rowEl.querySelector("input, button")) return;
      rowEl.dataset.selectEnhanced = "1";
      rowEl.classList.add("stg-select-row");
      const title = rowEl.querySelector("b")?.textContent?.trim() || select.getAttribute("aria-label") || "Select";
      let value = rowEl.querySelector(".stg-select-value");
      if (!value) {
        value = document.createElement("em");
        value.className = "stg-select-value";
        rowEl.querySelector("b")?.after(value);
      }
      const paint = () => { value.textContent = select.selectedOptions?.[0]?.textContent || select.value; };
      paint();
      select.addEventListener("change", paint);
      select.classList.add("stg-select-native-hidden");
      const chev = document.createElement("span");
      chev.className = "stg-select-chev";
      chev.setAttribute("aria-hidden", "true");
      chev.textContent = "›";
      select.after(chev);
      rowEl.addEventListener("click", () => { if (!select.disabled) openSelectDialog(select, title); });
    });
  };

  const wirePage = () => {
    // Subpage links (Theme settings in General, Miniplayer in Player).
    column.querySelectorAll("[data-settings-subpage]").forEach((btn) =>
      btn.addEventListener("click", () => showPage(btn.dataset.settingsSubpage, {
        entry: `vertex:${btn.dataset.settingsSubpage}`,
        subpageReturn: btn.dataset.subpageReturn || null,
        variant: "",
      }))
    );
    // Appearance
    column.querySelectorAll("[data-theme-choice]").forEach((btn) =>
      btn.addEventListener("click", () => {
        if (btn.classList.contains("on")) return;
        setTheme(btn.dataset.themeChoice);
        showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
      })
    );
    column.querySelector("#yt-setting-motion")?.addEventListener("change", (e) => {
      setPref(PREF_KEYS.reduceMotion, e.target.checked);
      applyReduceMotion();
      syncReduceMotionClass();
    });
    column.querySelectorAll("[data-preset]").forEach((card) => {
      card.addEventListener("click", () => {
        if (card.classList.contains("on")) return;
        applyThemePreset(card.dataset.preset);
        applyBranding(); // keep a custom dark/light background on top of the preset
        toast(`${THEME_PRESETS.find((p) => p.id === card.dataset.preset)?.name || "Preset"} applied`);
        showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
      });
    });
    column.querySelectorAll("[data-accent-mode]").forEach((chip) =>
      chip.addEventListener("click", () => {
        // Clicking the active chip must not clear an applied
        // preset whose accent happens to be that chip's colour.
        if (chip.classList.contains("on")) return;
        clearThemePreset();
        setAccentMode(chip.dataset.accentMode, chip.dataset.accentMode === "custom" ? getCustomAccent() : undefined);
        applyBranding();
        showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
      })
    );
    column.querySelector("#yt-accent-custom")?.addEventListener("input", (e) => {
      clearThemePreset();
      setAccentMode("custom", e.target.value);
      // The chip row answers during the pick, not only after it.
      column.querySelectorAll("[data-accent-mode]").forEach((chip) => {
        const on = chip.dataset.accentMode === "custom";
        chip.classList.toggle("on", on);
        chip.setAttribute("aria-pressed", String(on));
      });
    });
    column.querySelector("#yt-accent-custom")?.addEventListener("change", () =>
      showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop })
    );
    column.querySelectorAll(".thm-card[data-font]").forEach((card) => {
      card.addEventListener("click", () => {
        if (card.classList.contains("on")) return;
        setFont(card.dataset.font);
        showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
      });
    });

    // Vertex Settings (Player / Mini player / Shorts / Hide): every
    // data-rvx-* control saves to youtube.rvx and applies live.
    wireRvxPage(column);
    enhanceAndroidRows();
    // Parent toggles dim their children: re-render so the dimmed
    // state matches (registered after wireRvxPage, so the save
    // lands before the re-render reads it back).
    for (const key of ["speedOverlay", "swipeControls", "hideShorts"]) {
      column.querySelector(`[data-rvx-toggle="${key}"]`)?.addEventListener("change", () =>
        showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop }));
    }

    // Theme settings (RVX branding). Icon / name / header changes apply
    // immediately and raise the restart prompt; skipping it keeps the
    // change stored so the next app open applies everything on its own.
    const rerenderBranding = () => showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
    column.querySelector("#yt-brand-icon-box")?.addEventListener("click", (e) => {
      const list = column.querySelector("#yt-brand-icon-list");
      if (!list) return;
      list.hidden = !list.hidden;
      e.currentTarget.setAttribute("aria-expanded", String(!list.hidden));
      e.currentTarget.classList.toggle("open", !list.hidden);
    });
    column.querySelectorAll("[data-brand-icon-pick]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (btn.classList.contains("on")) return;
        const icon = btn.dataset.brandIconPick;
        saveBranding({ icon });
        syncNativeIcon();
        rerenderBranding();
        await promptRestart(`App icon set to “${iconLabel(icon)}”.`);
      })
    );
    column.querySelectorAll("[data-brand-name]").forEach((chip) =>
      chip.addEventListener("click", async () => {
        if (chip.classList.contains("on")) return;
        const id = chip.dataset.brandName;
        const input = column.querySelector("#yt-brand-custom-name");
        const customName = input ? input.value.trim().slice(0, 24) : getBranding().customName;
        saveBranding({ nameId: id, customName: id === "custom" ? customName : getBranding().customName });
        rerenderBranding();
        if (id === "custom" && !customName) {
          column.querySelector("#yt-brand-custom-name")?.focus();
          return;
        }
        await promptRestart(`App name set to “${appName()}”.`);
      })
    );
    const customNameInput = column.querySelector("#yt-brand-custom-name");
    customNameInput?.addEventListener("input", (e) => {
      // Live preview in the sidebar / player bar while typing.
      saveBranding({ nameId: "custom", customName: String(e.target.value || "").slice(0, 24) });
    });
    customNameInput?.addEventListener("change", async (e) => {
      saveBranding({ nameId: "custom", customName: String(e.target.value || "").trim().slice(0, 24) });
      rerenderBranding();
      await promptRestart(`App name set to “${appName()}”.`);
    });
    column.querySelector("#yt-setting-brand-header")?.addEventListener("change", async (e) => {
      saveBranding({ header: e.target.checked });
      rerenderBranding();
      await promptRestart(e.target.checked ? "Header wordmark turned on." : "Header wordmark turned off.");
    });
    column.querySelector("#yt-setting-brand-icon-vertex")?.addEventListener("change", (e) => {
      saveBranding({ iconInVertex: e.target.checked });
      toast(e.target.checked ? "Vertex Settings uses the selected app icon" : "Vertex Settings uses the stock logo");
    });
    column.querySelector("#yt-setting-system-splash")?.addEventListener("change", (e) => {
      saveBranding({ systemSplash: e.target.checked });
      rerenderBranding();
      toast(
        e.target.checked
          ? "The selected icon's splash plays when the app opens"
          : "Stock YouTube splash plays when the app opens"
      );
    });
    column.querySelector("#yt-setting-splash-size")?.addEventListener("input", (e) => {
      const next = saveBranding({ splashSize: Number(e.target.value) });
      const out = column.querySelector("#yt-splash-size-out");
      if (out) out.textContent = `${next.splashSize}%`;
    });
    column.querySelectorAll("[data-splash-step]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const input = column.querySelector("#yt-setting-splash-size");
        if (!input) return;
        input.value = String(Number(input.value) + Number(btn.dataset.splashStep) * 5);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      })
    );
    column.querySelector("#yt-brand-preview-splash")?.addEventListener("click", () => {
      playSplash({ mode: "preview" });
    });
    column.querySelector("#yt-brand-dark-bg")?.addEventListener("input", (e) => {
      saveBranding({ darkBg: e.target.value });
    });
    column.querySelector("#yt-brand-dark-bg")?.addEventListener("change", () => rerenderBranding());
    column.querySelector("#yt-brand-light-bg")?.addEventListener("input", (e) => {
      saveBranding({ lightBg: e.target.value });
    });
    column.querySelector("#yt-brand-light-bg")?.addEventListener("change", () => rerenderBranding());
    column.querySelector("#yt-brand-dark-bg-reset")?.addEventListener("click", () => {
      saveBranding({ darkBg: "" });
      rerenderBranding();
    });
    column.querySelector("#yt-brand-light-bg-reset")?.addEventListener("click", () => {
      saveBranding({ lightBg: "" });
      rerenderBranding();
    });

    // General
    column.querySelector("#yt-setting-collapse")?.addEventListener("change", (e) => {
      deps.onSidebarToggle?.(e.target.checked);
    });
    column.querySelector("#yt-setting-autostart")?.addEventListener("change", async (e) => {
      const on = e.target.checked;
      try {
        if (!window.desktop?.setAutostart) throw new Error("unavailable");
        await window.desktop.setAutostart(on);
        setPref(PREF_KEYS.autostart, on);
        toast(on ? "YouTube will start with Windows" : "Start with Windows off");
      } catch {
        e.target.checked = !on;
        toast("Could not change the startup setting");
      }
    });
    column.querySelector("#yt-setting-tray")?.addEventListener("change", async (e) => {
      const on = e.target.checked;
      try {
        if (!window.desktop?.setCloseToTray) throw new Error("unavailable");
        await window.desktop.setCloseToTray(on);
        setPref(PREF_KEYS.closeToTray, on);
        toast(on ? "Closing will keep YouTube in the tray" : "Close to tray off");
      } catch {
        e.target.checked = !on;
        toast("Could not change the tray setting");
      }
    });
    column.querySelector("#yt-setting-reset")?.addEventListener("click", async () => {
      const ok = await confirmModal({
        title: "Reset settings?",
        body: "Appearance, playback and general preferences go back to defaults. Sign-in, downloads and watch history stay.",
        confirmLabel: "Reset",
        danger: true,
      });
      if (!ok) return;
      const hadProxy = getProxySetting().enabled;
      resetSettings();
      deps.onReset?.();
      try { setFont(DEFAULT_FONT); } catch { /* ignore */ }
      clearThemePreset();
      setAccentMode("poster");
      setDeArrow(false);
      deps.onDeArrowToggle?.(false);
      setIncognito(false);
      deps.onIncognitoToggle?.(false);
      applyReduceMotion();
      syncReduceMotionClass();
      // The player on screen and the quality cap hear about it
      // now, not at the next launch.
      deps.setMaxHeight?.(0);
      deps.setSponsorBlock?.(true);
      window.dispatchEvent(new CustomEvent(MEDIA_PREFS_EVENT));
      window.dispatchEvent(new CustomEvent("yt:player-prefs"));
      if (hadProxy) {
        try { await api.setProxy?.({ enabled: false, type: "http", host: "", port: null }); } catch { /* restart drops it */ }
      }
      toast(hadProxy ? "Settings reset — restart YouTube to drop the proxy" : "Settings reset");
      showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
    });

    // Playback
    wirePlayerPrefsSection(column);
    column.querySelector("#yt-setting-quality")?.addEventListener("change", (e) => {
      // 0 is Auto, a real choice — not a missing value.
      setQualityChoice("pref", normalizeQualityPref(e.target.value));
    });
    column.querySelector("#yt-setting-quality-wifi")?.addEventListener("change", (e) => {
      setQualityChoice("wifi", Number(e.target.value));
    });
    column.querySelector("#yt-setting-quality-mobile")?.addEventListener("change", (e) => {
      setQualityChoice("mobile", Number(e.target.value));
    });
    // SponsorBlock category page: master + categories share the
    // player menu store so both places agree.
    column.querySelector("[data-sb-master]")?.addEventListener("change", (e) => {
      deps.setSponsorBlock?.(e.target.checked);
      showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
    });
    column.querySelectorAll("[data-sb-category]").forEach((el) =>
      el.addEventListener("change", () => {
        let prefs = {};
        try { prefs = JSON.parse(localStorage.getItem("youtube.player.prefs") || "{}"); } catch { /* ignore */ }
        const muted = new Set(Array.isArray(prefs.sbMuted) ? prefs.sbMuted : []);
        if (el.checked) muted.delete(el.dataset.sbCategory);
        else muted.add(el.dataset.sbCategory);
        prefs.sbMuted = [...muted];
        try { localStorage.setItem("youtube.player.prefs", JSON.stringify(prefs)); } catch { /* ignore */ }
        const state = el.closest?.(".stg-row")?.querySelector(".stg-state");
        if (state) state.textContent = el.checked ? "On" : "Off";
        window.dispatchEvent(new CustomEvent("yt:player-prefs"));
      })
    );
    column.querySelector("#yt-setting-dearrow")?.addEventListener("change", (e) => {
      setDeArrow(e.target.checked);
      toast(e.target.checked ? "DeArrow on — titles and thumbnails will be replaced" : "DeArrow off");
      deps.onDeArrowToggle?.(e.target.checked);
    });
    column.querySelector("#yt-setting-incognito")?.addEventListener("change", (e) => {
      const on = setIncognito(e.target.checked);
      toast(on ? "Incognito on — nothing will be recorded" : "Incognito off");
      deps.onIncognitoToggle?.(on);
    });
    const saveProxy = async () => {
      const parsed = parseProxyInput({
        enabled: !!column.querySelector("#yt-proxy-enabled")?.checked,
        type: column.querySelector("#yt-proxy-type")?.value,
        host: column.querySelector("#yt-proxy-host")?.value,
        port: column.querySelector("#yt-proxy-port")?.value,
      });
      if (parsed.error) {
        // Nothing is persisted until the fields are usable.
        toast(parsed.error);
        column.querySelector("#yt-proxy-host")?.focus();
        return false;
      }
      const proxy = setProxySetting(parsed.proxy);
      // Show the understood host/port back (scheme/path dropped).
      const hostInput = column.querySelector("#yt-proxy-host");
      const portInput = column.querySelector("#yt-proxy-port");
      if (hostInput) hostInput.value = proxy.host;
      if (portInput) portInput.value = proxy.port ? String(proxy.port) : "";
      let restartRequired = true; // backend clients are built at launch
      try {
        const res = await api.setProxy?.(proxy);
        if (res && typeof res === "object") {
          restartRequired = !!(res.restart_required ?? res.restartRequired ?? true);
        }
      } catch { /* saved locally; backend applies it on next start */ }
      const note = column.querySelector("#yt-proxy-note");
      if (note) note.hidden = !restartRequired;
      toast(
        (proxy.enabled ? `Proxy saved (${proxy.type}://${proxy.host}:${proxy.port})` : "Proxy off") +
          (restartRequired ? " — restart YouTube to apply it" : "")
      );
      return true;
    };
    column.querySelector("#yt-proxy-save")?.addEventListener("click", saveProxy);
    // The toggle is a control, not a draft flag: flipping it saves
    // (turning on with empty fields asks for them instead).
    column.querySelector("#yt-proxy-enabled")?.addEventListener("change", saveProxy);
    for (const id of ["#yt-proxy-host", "#yt-proxy-port"]) {
      column.querySelector(id)?.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          saveProxy();
        }
      });
    }
    column.querySelector("#yt-check-update")?.addEventListener("click", (e) => {
      manualCheckForUpdates(e.currentTarget);
    });
    column.querySelector("#yt-setting-autoplay-next")?.addEventListener("change", (e) => {
      try { localStorage.setItem("yt.autoplay-next", e.target.checked ? "on" : "off"); } catch { /* private mode */ }
    });
    // Media keys / keep screen on (yt-media.js): youtube.media-keys
    // and youtube.keep-screen-on, both default on. The dispatch
    // makes the live session re-evaluate without a restart.
    column.querySelector("#yt-setting-media-keys")?.addEventListener("change", (e) => {
      setMediaKeysEnabled(localStorage, e.target.checked);
      window.dispatchEvent(new CustomEvent(MEDIA_PREFS_EVENT));
    });
    column.querySelector("#yt-setting-keep-screen-on")?.addEventListener("change", (e) => {
      setKeepScreenOnEnabled(localStorage, e.target.checked);
      window.dispatchEvent(new CustomEvent(MEDIA_PREFS_EVENT));
    });
    for (const [id, key] of [["#yt-setting-preview", "seekPreview"], ["#yt-setting-auto-pip", "autoPip"], ["#yt-setting-playback-diagnostics", "playbackDiagnostics"]]) {
      column.querySelector(id)?.addEventListener("change", (e) => {
        try {
          const prefs = JSON.parse(localStorage.getItem("youtube.player.prefs") || "{}");
          prefs[key] = e.target.checked;
          localStorage.setItem("youtube.player.prefs", JSON.stringify(prefs));
          window.dispatchEvent(new CustomEvent("yt:player-prefs"));
        } catch { /* private mode */ }
      });
    }

    // Downloads folder (feature 5) + storage / clear cache (8)
    const applyFolderResult = (result) => {
      if (!result || result.cancelled || !result.changed) return;
      dataDir = { ...dataDir, ...result };
      storage = null;
      storageFailed = false;
      const moved = Number(result.movedFiles) || 0;
      const left = Number(result.leftFiles) || 0;
      toast(
        `Downloads folder changed${moved ? ` — ${moved} file${moved === 1 ? "" : "s"} moved` : ""}` +
          (left ? `. ${left} file${left === 1 ? "" : "s"} stayed in the old folder (already there or could not move)` : "")
      );
      showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
    };
    column.querySelector("#yt-dl-folder-change")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        if (!api.downloadsFolderChange) throw new Error("Changing the downloads folder is not available in this build");
        applyFolderResult(await api.downloadsFolderChange());
      } catch (err) {
        toast(friendlyError(err, "Could not change the downloads folder"));
      }
      btn.disabled = false;
    });
    column.querySelector("#yt-dl-folder-open")?.addEventListener("click", async () => {
      try {
        if (!api.downloadReveal) throw new Error("unavailable");
        await api.downloadReveal();
      } catch { toast("Could not open the downloads folder"); }
    });
    column.querySelector("#yt-dl-folder-reset")?.addEventListener("click", async () => {
      const ok = await confirmModal({
        title: "Use the default downloads folder?",
        body: "Your downloads move back to the default folder inside the app data.",
        confirmLabel: "Use default",
      });
      if (!ok) return;
      try {
        if (!api.downloadsFolderReset) throw new Error("Changing the downloads folder is not available in this build");
        applyFolderResult(await api.downloadsFolderReset());
      } catch (err) {
        toast(friendlyError(err, "Could not change the downloads folder"));
      }
    });
    if (column.querySelector("#yt-clear-cache") && !storage) loadStorage();
    column.querySelector("#yt-clear-cache")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "Clearing…";
      try {
        if (!api.clearCache) throw new Error("Clearing the cache is not available in this build");
        const result = await api.clearCache();
        const freed = Number(result?.clearedBytes) || 0;
        storage = null;
        storageFailed = false;
        toast(freed ? `Cache cleared — ${formatBytes(freed)} freed` : "Cache cleared");
        showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
      } catch (err) {
        toast(friendlyError(err, "Could not clear the cache"));
        btn.disabled = false;
        btn.textContent = "Clear cache";
      }
    });

    // My data (desktop Backup section; Android uses the Vertex
    // screen action boxes, same helpers).
    column.querySelector("#yt-data-export")?.addEventListener("click", doExportBackup);
    const fileInput = column.querySelector("#yt-data-file");
    column.querySelector("#yt-data-import")?.addEventListener("click", () => fileInput?.click());
    fileInput?.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (await doImportBackupFile(file)) {
        showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
      }
    });
    column.querySelector("#yt-data-diagnostics")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await exportDiagnostics({ api, desktop: window.desktop });
        toast(res.path ? `Diagnostics log saved to ${res.path}` : "Diagnostics log exported");
      } catch {
        toast("Could not export the diagnostics log");
      }
      btn.disabled = false;
    });

    column.querySelector("#yt-data-export-library")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        // Refresh local copies from the account when reachable;
        // offline, the last saved copies are exported instead.
        let subscriptions = null;
        let playlists = null;
        try {
          const exported = await api.subscriptionsExport?.();
          const channels = exported?.channels || exported?.subscriptions;
          if (Array.isArray(channels) && channels.length) subscriptions = channels;
        } catch { /* fall through to the feed-derived list */ }
        try {
          if (subscriptions) throw new Error("have backend list");
          const videos = await api.subscriptions();
          const channels = new Map();
          for (const v of Array.isArray(videos) ? videos : []) {
            if (v?.channelId && !channels.has(v.channelId)) {
              channels.set(v.channelId, { id: v.channelId, title: v.channelName || "", thumbnails: v.channelThumbnails });
            }
          }
          if (channels.size) subscriptions = [...channels.values()];
        } catch { /* local copy */ }
        try {
          // Full video lists, not library summaries: subscriptionsExport
          // already refreshed them, this reads them back directly so
          // the export does not depend on the local stash merging.
          const full = await api.playlistsExport?.();
          if (Array.isArray(full) && full.length) playlists = full;
        } catch { /* fall through to summaries */ }
        if (!playlists) {
          try {
            const lib = await api.library();
            if (Array.isArray(lib?.playlists)) playlists = lib.playlists;
          } catch { /* local copy */ }
        }
        const data = buildDataExport({ subscriptions, playlists });
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "youtube-subscriptions-history.json";
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        toast(`Exported ${data.subscriptions.length} subscriptions, ${data.playlists.length} playlists`);
      } catch {
        toast("Could not export subscriptions and history");
      }
      btn.disabled = false;
    });
    const libraryFile = column.querySelector("#yt-data-library-file");
    column.querySelector("#yt-data-import-library")?.addEventListener("click", () => libraryFile?.click());
    libraryFile?.addEventListener("change", async () => {
      const file = libraryFile.files?.[0];
      libraryFile.value = "";
      if (!file) return;
      let parsed;
      try {
        parsed = parseDataImport(JSON.parse(await file.text()));
      } catch (err) {
        toast(err instanceof SyntaxError ? "That file is not a YouTube data export." : err?.message || "That file is not a YouTube data export.");
        return;
      }
      const ok = await confirmModal({
        title: "Import subscriptions and history?",
        body: `${parsed.subscriptions.length} subscriptions, ${parsed.playlists.length} playlists, ${Object.keys(parsed.history.positions).length} history entries and a queue of ${parsed.queue.items.length} replace the local copies. When signed in, the subscriptions are also added to your YouTube account; playlists stay local.`,
        confirmLabel: "Import",
      });
      if (!ok) return;
      const counts = applyDataImport(parsed);
      deps.onDataImported?.(counts);
      // One toast, after the account half lands: toasting the
      // local counts now and the account result on its event
      // overwrote the first message before it could be read.
      if (status.signedIn && counts.subscriptions) {
        toast("Importing subscriptions to your account…");
      }
      const accountResult = await counts.accountImport.catch(() => null);
      toast(libraryImportToast(counts, accountResult));
    });

    // Account
    column.querySelector("#yt-sign-in")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "Opening Google sign-in…";
      try {
        if (!api.loginStart) throw new Error("Sign-in is not available in this build");
        await api.loginStart();
        status = await api.status();
        account = status.signedIn && api.account ? await api.account().catch(() => null) : null;
        if (state) state.account = account;
        await deps.onSignIn?.(status);
        ensureOpen();
        toast(status.signedIn ? "Signed in" : "Sign-in was not completed");
      } catch (err) {
        ensureOpen();
        toast(friendlyError(err, "Sign-in failed"));
      }
      showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
    });
    column.querySelector("#yt-setting-channel")?.addEventListener("change", async (e) => {
      const ch = (account?.channels || [])[Number(e.currentTarget.value)];
      if (!ch || ch.selected) return;
      e.currentTarget.disabled = true;
      try {
        if (!api.switchChannel) throw new Error("Channel switching is not available in this build");
        account = await api.switchChannel(ch.pageId ?? null);
        if (state) state.account = account;
        toast(`Switched to ${ch.name || ch.handle || "channel"}`);
        deps.onSwitchChannel?.(account);
      } catch (err) {
        toast(friendlyError(err, "Could not switch channel"));
      }
      showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
    });
    column.querySelector("#yt-sign-out")?.addEventListener("click", async () => {
      const ok = await confirmModal({
        title: "Sign out?",
        body: "Your feed, subscriptions and history will need sign-in again. Downloads stay on this device.",
        confirmLabel: "Sign out",
      });
      if (!ok) return;
      try {
        if (!api.logout) throw new Error("Sign-out is not available in this build");
        status = await api.logout();
      } catch (err) {
        // A failed logout is not a sign-out: stay signed in here
        // rather than claiming the session is gone.
        toast(friendlyError(err, "Could not sign out"));
        showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
        return;
      }
      account = null;
      if (state) state.account = null;
      deps.onSignOut?.();
      ensureOpen();
      toast("Signed out");
      showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
    });
  };

  backBtn?.addEventListener("click", () => {
    overlay.querySelector(".stg-search-input").value = "";
    overlay.querySelector(".stg-search-clear").hidden = true;
    if (subpageReturn && currentPage !== null) {
      const ret = subpageReturn;
      showPage(ret, {
        entry: `vertex:${ret}`,
        variant: ret === "general" || ret === "playback" ? "vertex" : "",
        subpageReturn: null,
      });
    }
    else if (mobileLevel === "vertex" && currentPage === null) showRoot();
    else if (pageFromVertex) showVertex();
    else showRoot();
  });

  // Settings search over every setting item (not just categories):
  // result rows are dedicated boxes; tapping one opens its page and
  // highlights the row itself.
  const searchInput = overlay.querySelector(".stg-search-input");
  const searchClear = overlay.querySelector(".stg-search-clear");
  let searchReturnScroll = null;
  const DESKTOP_ONLY_LABELS = new Set([
    "Collapse sidebar", "Start with Windows", "Close to tray",
    "Media keys and Windows overlay", "Picture-in-picture on minimize",
    "Hide download button", "Hide Library in navigation",
    "Hide History in navigation", "Hide Downloads in navigation",
  ]);
  const resultCategory = (r) => {
    if (r.backup) return "Vertex Settings · Backup";
    if (r.sub === "general") return "Vertex Settings · General · Theme settings";
    if (r.sub === "player") return "Vertex Settings · Player · Miniplayer";
    const entry = pages.find((p) => p.key === r.page && (p.variant || "") === (r.variant || "")) ||
      pages.find((p) => p.key === r.page);
    if (entry?.level === "vertex") return `Vertex Settings · ${entry.label}`;
    if (entry) return `Settings · ${entry.label}`;
    return PAGES.find((p) => p.key === r.page)?.label || r.page;
  };
  const jumpToResult = (r) => {
    searchInput.value = "";
    searchClear.hidden = true;
    searchReturnScroll = null;
    if (!mobile) {
      showPage(r.page, { highlight: r.label, variant: "", subpageReturn: null });
      return;
    }
    if (r.backup) {
      showVertex();
      const hit = navScroll.querySelector(`[data-backup-action="${r.backup}"]`);
      if (hit) {
        hit.scrollIntoView({ block: "center" });
        hit.classList.add("stg-flash");
        setTimeout(() => hit.classList.remove("stg-flash"), 1700);
      }
      return;
    }
    const entry = pages.find((p) => p.key === r.page && (p.variant || "") === (r.variant || "")) ||
      pages.find((p) => p.key === r.page);
    showPage(r.page, {
      entry: r.sub ? `vertex:${r.page}` : entry?.entry || `vertex:${r.page}`,
      variant: r.variant || "",
      subpageReturn: r.sub || null,
      label: r.page === "data" && r.variant === "backup" ? "Backup" : undefined,
      highlight: r.label,
    });
  };
  const clearSearch = () => {
    searchInput.value = "";
    searchClear.hidden = true;
    if (mobile) {
      renderNav();
      return;
    }
    const scrollTop = searchReturnScroll ?? body.scrollTop;
    searchReturnScroll = null;
    showPage(currentPage, { keepScroll: true, scrollTop });
  };
  searchInput.addEventListener("keydown", (e) => {
    // Esc clears the search first; only an empty search lets the
    // shell close the sheet.
    if (e.key === "Escape" && searchInput.value) {
      e.preventDefault();
      e.stopPropagation();
      clearSearch();
    }
  });
  searchInput.addEventListener("input", () => {
    const q = searchInput.value.trim();
    searchClear.hidden = !q;
    if (!q) {
      clearSearch();
      return;
    }
    const seen = new Set();
    const results = matchSettings(SETTINGS_INDEX, q).filter((r) => {
      if (mobile && (r.page === "shortcuts" || DESKTOP_ONLY_LABELS.has(r.label))) return false;
      const id = `${r.page}:${r.label}`;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (mobile) {
      navScroll.innerHTML =
        `<div class="stg-search-count">${results.length} result${results.length === 1 ? "" : "s"} for “${escapeHtml(q)}”</div>` +
        (results.length
          ? results.map((r, i) =>
              `<button type="button" class="stg-search-result" data-search-result="${i}">` +
              `<span class="pf-sw-text"><b>${escapeHtml(r.label)}</b><em>${escapeHtml(resultCategory(r))}</em></span>` +
              `<span class="stg-nav-chev">${icon("chevronRight", 16)}</span></button>`).join("")
          : `<div class="stg-empty"><span class="stg-empty-ico">${icon("search", 24)}</span><p>No settings match “${escapeHtml(q)}”.</p><p class="stg-empty-hint">Try “theme”, “quality” or “sponsor”.</p></div>`);
      navScroll.querySelectorAll("[data-search-result]").forEach((btn) =>
        btn.addEventListener("click", () => jumpToResult(results[Number(btn.dataset.searchResult)]))
      );
      return;
    }
    if (searchReturnScroll === null) searchReturnScroll = body.scrollTop;
    crumb.textContent = "Search";
    overlay.querySelectorAll("[data-settings-page]").forEach((btn) => btn.classList.remove("on"));
    column.innerHTML =
      `<div class="stg-search-count">${results.length} result${results.length === 1 ? "" : "s"} for “${escapeHtml(q)}”</div>` +
      (results.length
        ? `<div class="stg-card">${results
            .map(
              (r, i) =>
                `${i ? `<div class="stg-divider"></div>` : ""}` +
                `<button type="button" class="stg-link-row" data-search-result="${i}">` +
                `<span class="pf-sw-text"><b>${escapeHtml(r.label)}</b><em>${escapeHtml(PAGES.find((p) => p.key === r.page)?.label || r.page)}</em></span>` +
                `<span class="stg-link-chev">${icon("chevronRight", 15)}</span></button>`
            )
            .join("")}</div>`
        : `<div class="stg-empty"><span class="stg-empty-ico">${icon("search", 24)}</span><p>No settings match “${escapeHtml(q)}”.</p><p class="stg-empty-hint">Try “theme”, “quality” or “tray”.</p></div>`);
    column.querySelectorAll("[data-search-result]").forEach((btn) =>
      btn.addEventListener("click", () => jumpToResult(results[Number(btn.dataset.searchResult)]))
    );
  });
  searchClear.addEventListener("click", () => {
    clearSearch();
    searchInput.focus();
  });

  renderNav();
  if (currentPage === null) showRoot();
  else showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
  overlay.querySelector(".stg-sheet").focus();
  // Late reads land behind the painted sheet: refresh the values
  // and repaint only the surfaces that show them (Vertex card
  // version, account/downloads/about pages), never the whole
  // sheet under the user's finger.
  lateReads.then(async ([statusRes, accountRes, dataDirRes, versionRes]) => {
    if (statusRes.status === "fulfilled" && statusRes.value) status = statusRes.value;
    if (accountRes.status === "fulfilled" && accountRes.value) account = accountRes.value;
    else if (status.signedIn && api.account && !account) {
      try { account = await api.account(); } catch { /* name falls back */ }
    }
    if (dataDirRes.status === "fulfilled" && dataDirRes.value) dataDir = dataDirRes.value;
    if (versionRes.status === "fulfilled" && versionRes.value) appVersion = versionRes.value;
    if (!overlay.isConnected || openSheetClose !== close) return;
    if (mobileLevel === "vertex" && currentPage === null) renderNav();
    if (["account", "playback", "data", "about"].includes(currentPage)) {
      showPage(currentPage, { keepScroll: true, scrollTop: body.scrollTop });
    }
  }).catch(() => {});
  return close;
}

/** Back-compat route mount: opens the sheet (the router uses this). */
export async function mountSettings(root, deps = {}) {
  await openSettings(deps);
}
