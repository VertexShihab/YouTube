// RVX-style Theme settings (Settings > Theme settings): app icon, app
// name, header wordmark, splash screen and the custom dark/light
// background colours. Assets and splash animations are generated from
// the RVX APK by work/rvx-branding/build-branding.cjs and
// build-splash.cjs.
//
// Loaded in <head> before the app modules so the sidebar/player brand
// paints the chosen look on the first frame. The preference lives in
// localStorage under youtube.branding; DEFAULT_BRANDING is the RVX
// "Revancify Red" icon (and its animated splash) so an untouched
// install opens with the ReVanced red look.
//
// Icon / name / header changes apply in the UI immediately and show the
// restart prompt (promptRestart): "Restart now" reloads the app so the
// boot splash and the Android launcher alias are re-applied, "Later"
// keeps the change stored and the next app open picks it up on its own.

import { onThemeChange, resolvedTheme } from "./theme.js";
import { repaintThemePreset } from "./themes.js";
import { isAndroid, platformHint } from "./yt-platform.js";

export const BRANDING_KEY = "youtube.branding";

// RVX app name presets (resources.arsc revanced_custom_branding_names).
export const APP_NAMES = [
  { id: "youtube", label: "YouTube" },
  { id: "revanced_extended", label: "ReVanced Extended" },
  { id: "rvx", label: "RVX" },
  { id: "youtube_rvx", label: "YouTube RVX" },
  { id: "custom", label: "Custom" },
];

// RVX app icon list (resources.arsc revanced_custom_branding_icons),
// same order as the RVX picker. "original" is the stock YouTube icon,
// "youtube" is the stock launcher icon with the YouTube animated splash.
export const BRAND_ICONS = [
  { id: "original", label: "Stock" },
  { id: "afn_blue", label: "AFN Blue" },
  { id: "afn_red", label: "AFN Red" },
  { id: "mmt", label: "MMT" },
  { id: "mmt_blue", label: "MMT Blue" },
  { id: "mmt_green", label: "MMT Green" },
  { id: "mmt_orange", label: "MMT Orange" },
  { id: "mmt_pink", label: "MMT Pink" },
  { id: "mmt_turquoise", label: "MMT Turquoise" },
  { id: "mmt_yellow", label: "MMT Yellow" },
  { id: "revancify_blue", label: "Revancify Blue" },
  { id: "revancify_red", label: "Revancify Red" },
  { id: "squid_game", label: "Squid Game" },
  { id: "vanced_black", label: "Vanced Black" },
  { id: "vanced_light", label: "Vanced Light" },
  { id: "xisr_aurora", label: "Xisr Aurora" },
  { id: "xisr_evergreen", label: "Xisr Evergreen" },
  { id: "xisr_special", label: "Xisr Special" },
  { id: "xisr_white", label: "Xisr White" },
  { id: "xisr_winter", label: "Xisr Winter" },
  { id: "xisr_yellow", label: "Xisr Yellow" },
  { id: "youtube", label: "YouTube" },
  { id: "youtube_black", label: "YouTube Black" },
];

export const BRAND_ICON_IDS = BRAND_ICONS.map((i) => i.id);

// Icons that ship the RVX header wordmark (icon + "YouTube" text,
// dark = white text on dark theme, light = dark text on light theme).
export const HEADER_ICON_IDS = [
  "afn_blue", "afn_red", "mmt", "mmt_blue", "mmt_green", "mmt_orange", "mmt_pink",
  "mmt_turquoise", "mmt_yellow", "revancify_blue", "revancify_red", "squid_game",
  "vanced_black", "vanced_light", "xisr_aurora", "xisr_evergreen", "xisr_special",
  "xisr_white", "xisr_winter", "xisr_yellow", "youtube_black",
];

// Icons whose splash is an AnimatedVectorDrawable in splash-data.js
// (see work/rvx-branding/build-splash.cjs).
export const AVD_SPLASH_ICONS = [
  "afn_blue", "afn_red", "mmt", "mmt_blue", "mmt_green", "mmt_orange", "mmt_pink",
  "mmt_turquoise", "mmt_yellow", "revancify_blue", "revancify_red", "squid_game",
  "xisr_yellow", "youtube",
];

// Icons whose splash is a static PNG (assets/branding/splash/<id>.png).
export const STATIC_SPLASH_ICONS = [
  "vanced_black", "vanced_light", "xisr_aurora", "xisr_evergreen", "xisr_special",
  "xisr_white", "xisr_winter", "youtube_black",
];

export const SPLASH_SIZE_MIN = 25;
export const SPLASH_SIZE_MAX = 200;

export const DEFAULT_BRANDING = {
  nameId: "youtube",
  customName: "",
  // ReVanced red default (RVX icon pack "Revancify Red", AVD splash).
  icon: "revancify_red",
  header: true,
  // RVX "Use icon in RVX settings" (default on): the Vertex Settings
  // box/card shows the selected app icon instead of the stock logo.
  iconInVertex: true,
  systemSplash: true,
  splashSize: 100,
  darkBg: "",
  lightBg: "",
};

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

const clampSize = (n) => {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return DEFAULT_BRANDING.splashSize;
  return Math.min(SPLASH_SIZE_MAX, Math.max(SPLASH_SIZE_MIN, v));
};

const cleanName = (s) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 24);

/** Merge a stored/partial branding object over the defaults and drop
 *  anything invalid, so a hand-edited or stale localStorage value can
 *  never paint a broken icon or an unreadable app name. Pure. */
export function sanitizeBranding(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const nameId = APP_NAMES.some((n) => n.id === r.nameId) ? r.nameId : DEFAULT_BRANDING.nameId;
  const customName = cleanName(r.customName);
  return {
    nameId,
    customName,
    icon: BRAND_ICON_IDS.includes(r.icon) ? r.icon : DEFAULT_BRANDING.icon,
    header: r.header !== false,
    iconInVertex: r.iconInVertex !== false,
    systemSplash: r.systemSplash !== false,
    splashSize: r.splashSize === undefined ? DEFAULT_BRANDING.splashSize : clampSize(r.splashSize),
    darkBg: HEX_COLOR.test(r.darkBg || "") ? r.darkBg.toLowerCase() : "",
    lightBg: HEX_COLOR.test(r.lightBg || "") ? r.lightBg.toLowerCase() : "",
  };
}

export function getBranding() {
  try {
    const raw = localStorage.getItem(BRANDING_KEY);
    if (!raw) return { ...DEFAULT_BRANDING };
    return sanitizeBranding(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_BRANDING };
  }
}

/** The name shown in the sidebar, player bar and window title. Pure. */
export function appName(b = getBranding()) {
  const state = b || DEFAULT_BRANDING;
  if (state.nameId === "custom") return cleanName(state.customName) || "YouTube";
  return APP_NAMES.find((n) => n.id === state.nameId)?.label || "YouTube";
}

export function iconLabel(id) {
  return BRAND_ICONS.find((i) => i.id === id)?.label || "Stock";
}

export function appIconSrc(icon) {
  const id = BRAND_ICON_IDS.includes(icon) ? icon : "original";
  return `assets/branding/icons/${id}.png`;
}

/** Logo for the Vertex Settings box/card: the selected app icon
 *  while "Use icon in Vertex settings" is on, else the stock logo. */
export function vertexIconSrc(b = getBranding()) {
  return b.iconInVertex ? appIconSrc(b.icon) : "logo-dark.png";
}

/** Header wordmark image for an icon in a theme, or "" when the icon
 *  has none (stock / YouTube). Pure. */
export function appHeaderSrc(icon, theme = rightTheme()) {
  if (!HEADER_ICON_IDS.includes(icon)) return "";
  return `assets/branding/headers/${icon}-${theme === "light" ? "light" : "dark"}.png`;
}

function rightTheme() {
  try {
    return resolvedTheme();
  } catch {
    return "dark";
  }
}

function hasDom() {
  return (
    typeof document !== "undefined" &&
    !!document.documentElement &&
    typeof document.querySelectorAll === "function"
  );
}

let paintedBg = false;

/** Paint the stored branding onto the document. Safe to call any time. */
export function applyBranding() {
  if (!hasDom()) return;
  try {
    const b = getBranding();
    const root = document.documentElement;
    const theme = rightTheme();
    const name = appName(b);
    const stockIcon = b.icon === "original";
    const themeLogo = theme === "light" ? "logo-light.png" : "logo-dark.png";
    const markSrc = stockIcon ? themeLogo : appIconSrc(b.icon);

    // The stylesheet swaps the sidebar/About mark to var(--brand-icon-url)
    // while html[data-brand-active] is set (it disables the old
    // light-theme logo swap so a chosen RVX icon shows in both themes).
    root.dataset.brandActive = "1";
    root.style.setProperty("--brand-icon-url", `url("${markSrc}")`);

    // Custom dark/light background (RVX "Custom dark/light theme color").
    // Themes presets also write --bg inline; our theme listener runs after
    // themes.js, so the custom colour wins while it is set.
    const bg = theme === "light" ? b.lightBg : b.darkBg;
    if (bg) {
      root.style.setProperty("--bg", bg);
      paintedBg = true;
    } else if (paintedBg) {
      paintedBg = false;
      root.style.removeProperty("--bg");
      try {
        repaintThemePreset();
      } catch {
        /* ignore */
      }
    }

    const headerSrc = b.header ? appHeaderSrc(b.icon, theme) : "";
    root.dataset.brandHeader = headerSrc ? "1" : "0";

    document.querySelectorAll(".brand-word, .p-tb-word").forEach((el) => {
      el.textContent = name;
    });
    document.querySelectorAll(".p-tb-mark").forEach((el) => {
      el.src = markSrc;
    });
    // Android top bar: selected app icon + name, so picking an icon
    // in Theme settings changes the app logo here too (stock icon
    // keeps the theme logo art).
    document.querySelectorAll(".android-brand .mark").forEach((el) => {
      el.src = markSrc;
    });
    // Vertex Settings box/card + About mark follow the selected icon.
    document.querySelectorAll(".stg-vertex-box .stg-app-mark, .stg-vertex-card .stg-app-mark").forEach((el) => {
      el.src = vertexIconSrc(b);
    });
    document.querySelectorAll(".stg-about-mark").forEach((el) => {
      el.src = markSrc;
    });
    document.querySelectorAll(".brand-wordmark, .p-tb-wordmark").forEach((el) => {
      if (headerSrc) {
        el.src = headerSrc;
        el.hidden = false;
        el.alt = name;
      } else {
        el.hidden = true;
        el.alt = "";
      }
    });
    document.querySelectorAll(".side-brand").forEach((el) => {
      el.title = `${name} — Home`;
    });
    document.querySelectorAll(".p-tb-brand").forEach((el) => {
      el.setAttribute("aria-label", name);
    });
    const fav = document.querySelector('link[rel="icon"]');
    if (fav) fav.setAttribute("href", stockIcon ? "logo-dark.png" : appIconSrc(b.icon));
    if (!document.title || document.title === "YouTube") document.title = name;
  } catch {
    /* never let branding take the app down */
  }
}

/** Persist a patch and apply it. Returns the stored branding. */
export function saveBranding(patch = {}) {
  const next = sanitizeBranding({ ...getBranding(), ...patch });
  try {
    localStorage.setItem(BRANDING_KEY, JSON.stringify(next));
  } catch {
    /* private mode: the change still applies for this session */
  }
  applyBranding();
  return next;
}

/** Drop the custom background colours (back to theme presets). */
export function resetBrandingColors() {
  return saveBranding({ darkBg: "", lightBg: "" });
}

// Android launcher icon: one <activity-alias> per RVX icon is generated
// into the manifest at CI time (scripts/android-postinit.cjs); the
// native command flips which alias is enabled. Re-sent at every boot so
// a stored icon re-applies after an app update or a skipped restart.
let nativeIconSent = null;
export function syncNativeIcon(b = getBranding()) {
  try {
    // The APK's User-Agent is the desktop Chrome one (tauri.conf.json),
    // so the platform class / confirmed hint decides, with the UA as a
    // fallback for plain-web previews.
    const android = isAndroid() || platformHint() === "android" ||
      (typeof navigator !== "undefined" && /android/i.test(navigator.userAgent || ""));
    if (!android) return;
    if (nativeIconSent === b.icon) return;
    nativeIconSent = b.icon;
    const call = window.desktop?.brandingSetIcon;
    if (typeof call === "function") Promise.resolve(call(b.icon)).catch(() => {});
  } catch {
    /* ignore */
  }
}

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ESC[c]);

/** Restart prompt shown after icon / name / header changes. Resolves
 *  "restart" or "later". "Restart now" reloads the WebView (the boot
 *  module re-applies the branding, splash and launcher alias). */
export function promptRestart(purpose = "") {
  if (!hasDom() || !document.body) return Promise.resolve("later");
  return new Promise((resolve) => {
    document.getElementById("brand-restart-modal")?.remove();
    const wrap = document.createElement("div");
    wrap.id = "brand-restart-modal";
    wrap.className = "brd-restart-overlay";
    wrap.innerHTML =
      '<div class="brd-restart-card" role="alertdialog" aria-modal="true" aria-labelledby="brd-restart-title">' +
      '<h3 id="brd-restart-title">Restart to apply changes?</h3>' +
      `<p>${purpose ? esc(purpose) + " " : ""}It is saved and shown inside the app already. Restart now to refresh the splash screen and app icon, or choose Later and it will apply automatically next time YouTube opens.</p>` +
      '<div class="brd-restart-actions">' +
      '<button type="button" class="btn" data-brd-later>Later</button>' +
      '<button type="button" class="btn primary" data-brd-restart>Restart now</button>' +
      "</div></div>";
    let settled = false;
    const finish = (choice) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("keydown", onKey, true);
      wrap.remove();
      resolve(choice);
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish("later");
      }
    };
    window.addEventListener("keydown", onKey, true);
    wrap.querySelector("[data-brd-later]")?.addEventListener("click", () => finish("later"));
    wrap.querySelector("[data-brd-restart]")?.addEventListener("click", () => {
      finish("restart");
      syncNativeIcon();
      try {
        location.reload();
      } catch {
        /* ignore */
      }
    });
    document.body.append(wrap);
    wrap.querySelector("[data-brd-restart]")?.focus?.({ preventScroll: true });
  });
}

// Boot: paint now (module scripts in <head> run right after parsing) and
// repaint on every theme flip (dark/light wordmark + custom colours).
if (hasDom() && document.body) {
  applyBranding();
  onThemeChange(() => applyBranding());
  syncNativeIcon();
}
