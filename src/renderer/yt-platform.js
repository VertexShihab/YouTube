// Platform layer: decides whether the renderer paints the Android UI
// (styles-android.css, the bottom navigation, the RVX-style watch page)
// or the desktop UI. The Android APK answers `app_platform` with
// "android" (Rust `std::env::consts::OS`), which is the only reliable
// signal: tauri.conf.json pins a desktop Chrome User-Agent so Google's
// sign-in never sees a WebView UA.
//
// boot.js stamps a synchronous hint on <html> before the first frame
// (UA/platform sniff + the last confirmed value in localStorage), and
// yt-app.js awaits initPlatform() before the first route, so the APK
// never flashes the desktop shell while the IPC round-trip is in flight.

export const PLATFORM_EVENT = "yt:platform";
export const PLATFORM_STORE_KEY = "youtube.platform";

function docEl() {
  return typeof document !== "undefined" ? document.documentElement : null;
}

/** True when the Android UI layer is active (html.android). */
export function isAndroid() {
  const root = docEl();
  return !!root && !!root.classList && root.classList.contains("android");
}

/** First-screen eager-image budget: desktop keeps its wider
 *  first rows; Android is one column, so only the cards that can
 *  actually be on screen earn eager/high-priority thumbs and the
 *  rest stay lazy instead of competing with the first paint. */
export function eagerBudget(desktopCount, androidCount) {
  return isAndroid() ? androidCount : desktopCount;
}

/** The platform name stamped on <html> ("android", "windows", ...). */
export function platformName() {
  const root = docEl();
  return (root && root.dataset && root.dataset.platform) || "";
}

/** Synchronous best guess before the backend answers: an explicit
 *  Android UA/platform, else the previously confirmed value. */
export function platformHint(nav = typeof navigator !== "undefined" ? navigator : null) {
  try {
    const ua = String(nav?.userAgent || "");
    const plat = String(nav?.platform || "");
    if (/android/i.test(ua) || /android/i.test(plat)) return "android";
  } catch { /* ignore */ }
  try {
    return localStorage.getItem(PLATFORM_STORE_KEY) || "";
  } catch {
    return "";
  }
}

/** Stamp the platform on <html> (class `android` + data-platform) and
 *  remember the confirmed value. Returns the normalised name. */
export function setPlatform(os, { persist = true } = {}) {
  const name = String(os || "").trim().toLowerCase();
  const root = docEl();
  if (!root || !name) return name;
  if (name === "android") root.classList.add("android");
  else root.classList.remove("android");
  if (root.dataset) root.dataset.platform = name;
  if (persist) {
    try { localStorage.setItem(PLATFORM_STORE_KEY, name); } catch { /* ignore */ }
  }
  return name;
}

/** Apply the hint, then confirm with the native side. Resolves to
 *  whether the Android UI is active. Never throws; a bridge without
 *  appPlatform (plain browser / tests) keeps the hint. */
export async function initPlatform(bridge) {
  const hint = platformHint();
  if (hint) setPlatform(hint, { persist: false });
  let os = "";
  try {
    const b = bridge || (typeof window !== "undefined" ? window.desktop : null);
    if (b && typeof b.appPlatform === "function") os = await b.appPlatform();
  } catch { /* keep the hint */ }
  if (os && typeof os === "string") setPlatform(os);
  return isAndroid();
}
