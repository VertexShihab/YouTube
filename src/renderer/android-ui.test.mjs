// Node tests for the Android UI layer: platform detection (yt-platform.js),
// the Android home feed (no hero, 2x2 Shorts grid, shorter rhythm) and the
// Android-only player behaviour (fullscreen rotates the phone, no cinema).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
};
const classes = new Set();
const dataset = {};
globalThis.document = {
  documentElement: {
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    dataset,
    style: { setProperty: () => {}, removeProperty: () => {} },
    setAttribute: () => {},
    removeAttribute: () => {},
  },
  body: { classList: { toggle: () => {}, contains: () => false, add: () => {}, remove: () => {} } },
};
globalThis.window = { matchMedia: () => ({ matches: false, addEventListener: () => {} }) };
const platform = await import("./yt-platform.js");
const home = await import("./yt-home.js");
const shell = await import("./yt-shell.js");
const settings = await import("./yt-settings.js");

test("platform: hint sniffs Android UA, else the stored value", () => {
  store.clear();
  assert.equal(platform.platformHint(null), "");
  assert.equal(platform.platformHint({ userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9)", platform: "Linux armv8l" }), "android");
  assert.equal(platform.platformHint({ userAgent: "Mozilla/5.0 (Windows NT 10.0)", platform: "Win32" }), "");
  store.set(platform.PLATFORM_STORE_KEY, "android");
  assert.equal(platform.platformHint({ userAgent: "Mozilla/5.0 (Windows NT 10.0)", platform: "Win32" }), "android");
  store.clear();
});

test("platform: setPlatform stamps html.android + data-platform and isAndroid reads it", () => {
  platform.setPlatform("android");
  assert.equal(platform.isAndroid(), true);
  assert.equal(platform.platformName(), "android");
  assert.equal(store.get(platform.PLATFORM_STORE_KEY), "android");
  platform.setPlatform("windows");
  assert.equal(platform.isAndroid(), false);
  assert.equal(platform.platformName(), "windows");
  store.clear();
});

test("platform: initPlatform confirms the hint with the native appPlatform", async () => {
  let asked = 0;
  const bridge = { appPlatform: async () => { asked++; return "android"; } };
  assert.equal(await platform.initPlatform(bridge), true);
  assert.equal(asked, 1);
  assert.equal(platform.platformName(), "android");
  // A failing bridge keeps whatever the hint stamped.
  platform.setPlatform("windows");
  const bad = { appPlatform: async () => { throw new Error("no bridge"); } };
  await platform.initPlatform(bad);
  assert.equal(platform.platformName(), "windows");
});

const video = (id, extra = {}) => ({
  id, title: `Video ${id}`, channelId: "UC1", channelName: "Test Channel",
  thumbnails: [{ url: `https://i/${id}.jpg`, width: 360, height: 202 }],
  durationSecs: 125, viewCount: 1200, publishedTime: "2 days ago", isShort: false, ...extra,
});
const thumbed = (id) => video(id, { thumbnails: [{ url: `https://i/${id}.jpg`, width: 360, height: 640 }] });

test("Android home: no hero card at all, desktop keeps it", () => {
  const page = { shelves: [{ kind: "videos", videos: [video("a"), video("b")] }] };
  platform.setPlatform("windows");
  assert.ok(shell.heroSlides(page).length > 0);
  platform.setPlatform("android");
  assert.deepEqual(shell.heroSlides(page), []);
});

test("Android home: Shorts shelf is a 2x2 grid of 4 cards (desktop 7)", () => {
  assert.equal(home.ANDROID_SHORTS_ROW_MAX, 4);
  const shorts = Array.from({ length: 12 }, (_, i) => thumbed(`s${i}`));
  platform.setPlatform("windows");
  const desktop = home.renderShelf({ title: "Shorts", kind: "shorts", videos: shorts });
  assert.equal((desktop.match(/yt-short-card/g) || []).length, 7);
  platform.setPlatform("android");
  const android = home.renderShelf({ title: "Shorts", kind: "shorts", videos: shorts });
  assert.equal((android.match(/yt-short-card/g) || []).length, 4);
});

test("Android home rhythm: 8-card normal runs and 4-card Shorts rows", () => {
  platform.setPlatform("android");
  const rhythm = home.createFeedRhythm();
  const page1 = home.planFeedBlocks([
    { title: "", videos: Array.from({ length: 24 }, (_, i) => video(`a${i}`)) },
    { title: "Shorts", kind: "shorts", videos: Array.from({ length: 12 }, (_, i) => thumbed(`s${i}`)) },
    { title: "", videos: Array.from({ length: 16 }, (_, i) => video(`b${i}`)) },
  ], rhythm);
  const shape = page1.map((b) => `${b.kind}:${b.videos.length}`);
  assert.deepEqual(shape.slice(0, 4), ["videos:8", "shorts:4", "videos:12", "shorts:4"]);
  assert.ok(page1.every((b) => b.kind !== "shorts" || b.videos.length <= 4));
  assert.ok(page1.every((b) => b.kind !== "videos" || b.videos.length <= 12));
  // Desktop rhythm still uses its own 12/16 blocks and 7-card Shorts row.
  platform.setPlatform("windows");
  const desktopRhythm = home.createFeedRhythm();
  const desktop = home.planFeedBlocks([
    { title: "", videos: Array.from({ length: 20 }, (_, i) => video(`c${i}`)) },
    { title: "Shorts", kind: "shorts", videos: Array.from({ length: 12 }, (_, i) => thumbed(`t${i}`)) },
    { title: "", videos: Array.from({ length: 20 }, (_, i) => video(`d${i}`)) },
  ], desktopRhythm);
  assert.equal(desktop[0].videos.length, 12);
  assert.equal(desktop[1].kind, "shorts");
  assert.equal(desktop[1].videos.length, 7);
});

test("Android player: fullscreen rotates the phone via setOrientation", () => {
  const chromeJs = readFileSync(new URL("./yt-chrome.js", import.meta.url), "utf8");
  assert.match(chromeJs, /import \{ isAndroid \} from "\.\/yt-platform\.js"/);
  assert.match(chromeJs, /function syncOrientation\(fullscreen\) \{[\s\S]*?if \(!isAndroid\(\)\) return;[\s\S]*?const want = fullscreen \? "landscape" : "portrait";/);
  assert.match(chromeJs, /window\.desktop\?\.setOrientation\?\.\(want\)/);
  assert.match(chromeJs, /screen\.orientation\?\.lock\?\.\("landscape"\)/);
  assert.match(chromeJs, /screen\.orientation\?\.unlock\?\.\(\)/);
  // Fired on every fullscreen change (enter → landscape, exit → portrait).
  assert.match(chromeJs, /document\.addEventListener\("fullscreenchange", \(\) => \{\r?\n\s+syncOrientation\(!!document\.fullscreenElement\);/);
  const bridgeJs = readFileSync(new URL("./tauri-bridge.js", import.meta.url), "utf8");
  assert.match(bridgeJs, /invoke\('set_orientation', \{ orientation: String\(orientation \|\| 'auto'\) \}\)/);
  assert.match(bridgeJs, /setOrientation: function \(\) \{ return Promise\.resolve\(\{ supported: false \}\); \}/);
  const libRs = readFileSync(new URL("../../src-tauri/src/lib.rs", import.meta.url), "utf8");
  assert.match(libRs, /mod orientation;/);
  assert.match(libRs, /\.plugin\(orientation::plugin\(\)\)/);
  assert.match(libRs, /orientation::set_orientation,/);
  const orientationRs = readFileSync(new URL("../../src-tauri/src/orientation.rs", import.meta.url), "utf8");
  assert.match(orientationRs, /register_android_plugin\("net\.youtube\.desktop", "OrientationPlugin"\)/);
  assert.match(orientationRs, /run_mobile_plugin\(\s*"setOrientation"/);
  const postinit = readFileSync(new URL("../../scripts/android-postinit.cjs", import.meta.url), "utf8");
  assert.match(postinit, /class OrientationPlugin\(private val activity: Activity\) : Plugin\(activity\)/);
  assert.match(postinit, /"landscape" -> ActivityInfo\.SCREEN_ORIENTATION_SENSOR_LANDSCAPE/);
  assert.match(postinit, /"portrait" -> ActivityInfo\.SCREEN_ORIENTATION_PORTRAIT/);
  assert.match(postinit, /activity\.runOnUiThread \{/);
});

test("Android settings: YouTube normal root, Vertex Settings box inside", () => {
  const android = settings.settingsPagesFor(true);
  const root = android.filter((p) => p.level === "youtube");
  const vertex = android.filter((p) => p.level === "vertex");
  // Root screen: normal YouTube settings sections, in video order.
  assert.deepEqual([...new Set(root.map((p) => p.group))],
    ["Account", "General", "Video and audio preferences", "Help and policy"]);
  assert.deepEqual(root.map((p) => p.key),
    ["account", "general", "appearance", "playback", "data", "about"]);
  // Vertex Settings screen: RVX category order. Theme settings is a
  // subpage of General, Miniplayer a subpage of Player, and Backup
  // closes the screen as a section (not categories).
  assert.deepEqual(vertex.map((p) => p.key),
    ["general", "hide", "player", "shorts", "swipe", "playback", "dislike", "sponsorblock"]);
  assert.deepEqual(vertex.map((p) => p.label),
    ["General", "Feed", "Player", "Shorts", "Swipe controls", "Video", "Return YouTube Dislike", "SponsorBlock"]);
  // Root/Vertex twins split by variant: no duplicated page content.
  assert.equal(root.find((p) => p.key === "general").variant, "root");
  assert.equal(vertex.find((p) => p.key === "general").variant, "vertex");
  assert.equal(root.find((p) => p.key === "playback").variant, "root");
  assert.equal(vertex.find((p) => p.key === "playback").variant, "vertex");
  assert.equal(root.find((p) => p.key === "data").variant, "root");
  assert.ok(!vertex.some((p) => p.key === "data"));
  assert.ok(!android.some((p) => p.key === "shortcuts"), "no keyboard shortcuts page on a phone");
  const desktop = settings.settingsPagesFor(false);
  assert.equal(desktop[0].key, "appearance");
  assert.ok(desktop.some((p) => p.key === "shortcuts"));
  const settingsJs = readFileSync(new URL("./yt-settings.js", import.meta.url), "utf8");
  assert.match(settingsJs, /data-settings-vertex/);
  assert.match(settingsJs, /stg-mobile-vertex/);
  assert.doesNotMatch(settingsJs, /filterMobileNav/);
  assert.match(settingsJs, /stg-search-result/);
  assert.match(settingsJs, /data-backup-action="export"/);
  assert.match(settingsJs, /data-settings-subpage/);
  assert.match(settingsJs, /stg-select-dialog/);
  const css = readFileSync(new URL("./styles-android.css", import.meta.url), "utf8");
  assert.match(css, /html\.android \.stg-mobile-root \.stg-nav \{ display: flex; \}/);
  assert.match(css, /html\.android \.stg-vertex-box \{/);
});

test("Android player: RVX/YouTube layout — centre transport, times bottom-left, fullscreen bottom-right", () => {
  const css = readFileSync(new URL("./styles-android.css", import.meta.url), "utf8");
  // Centre transport (RVX screenshot): prev · play · next only.
  assert.match(css, /html\.android #player-root #p-play \{ left: 50%; width: 68px; height: 68px; \}/);
  assert.match(css, /html\.android #player-root #p-back10,\r?\nhtml\.android #player-root #p-fwd10,/);
  assert.match(css, /html\.android #player-root #p-prev \{ left: calc\(50% - 104px\); \}/);
  assert.match(css, /html\.android #player-root #p-next \{ left: calc\(50% \+ 104px\); \}/);
  // Edge-to-edge seekbar at the very bottom, time row above it,
  // fullscreen above the bar at the right.
  assert.match(css, /html\.android #player-root \.seek-row \{[^}]*left: 0;[^}]*right: 0;[^}]*bottom: 0;/);
  assert.match(css, /html\.android #player-root #p-dur::before \{ content: " \/ "; white-space: pre; \}/);
  assert.match(css, /html\.android #player-root #p-full \{[^}]*right: 8px;[^}]*bottom: 12px;/);
  // Fullscreen: title shows, seekbar a little above the bottom edge
  // with nothing below it, exit fullscreen just above the seekbar
  // at the right on the time row (not up with CC/settings).
  assert.match(css, /html\.android #player-root\.is-fullscreen \.player-sub \.player-title \{/);
  assert.match(css, /html\.android #player-root\.is-fullscreen \.seek-row \{[^}]*bottom: calc\(18px \+ env\(safe-area-inset-bottom, 0px\)\);/);
  assert.match(css, /html\.android #player-root\.is-fullscreen #p-full \{[^}]*top: auto;[^}]*bottom: calc\(30px \+ env\(safe-area-inset-bottom, 0px\)\);/);
  assert.doesNotMatch(css, /p-fs-actions/);
  assert.match(css, /html\.android #player-root #p-aspect,\r?\n/);
  // Desktop aspect button: Android fullscreen only, immediately
  // left of exit fullscreen; portrait and the gear sheet have none.
  assert.match(css, /html\.android #player-root\.is-fullscreen #p-aspect \{[^}]*right: calc\(52px \+ env\(safe-area-inset-right, 0px\)\);[^}]*bottom: calc\(30px \+ env\(safe-area-inset-bottom, 0px\)\);/);
  const chromeJs = readFileSync(new URL("./yt-chrome.js", import.meta.url), "utf8");
  assert.match(chromeJs, /\$\("p-full"\)\.before\(p\.aspectBtn\)/);
  assert.match(chromeJs, /cycleAspect\(1, isAndroid\(\) \? \["fit", "stretch", "crop"\] : null\)/);
  assert.doesNotMatch(chromeJs, /field\("Aspect ratio"/);
  assert.doesNotMatch(chromeJs, /"Thumbnail preview"/);
  assert.doesNotMatch(chromeJs, /data-group": "sponsorblock"/);
  assert.match(chromeJs, /group\("play", null, speedField, qualityField,/);
  assert.match(chromeJs, /isAndroid\(\) \? null : group\("keys", null, keysToggle\(\), P\.keysOpen \? keysGuide\(\) : null\)/);
});

test("default app icon is Revancify Red (splash + Windows icon files)", async () => {
  const branding = await import("./branding.js");
  assert.equal(branding.DEFAULT_BRANDING.icon, "revancify_red");
  assert.ok(branding.AVD_SPLASH_ICONS.includes("revancify_red"));
  const data = await import("./splash-data.js");
  assert.ok(data.SPLASH.icons.revancify_red, "Revancify Red AVD splash data");
  const iconPng = readFileSync(new URL("../../src-tauri/icons/icon.png", import.meta.url));
  assert.equal(iconPng.readUInt32BE(16), 512);
  assert.equal(iconPng.readUInt32BE(20), 512);
  const brandPng = readFileSync(new URL("./assets/branding/icons/revancify_red.png", import.meta.url));
  // Windows icon.png was generated from the Revancify Red art (non-empty, 512x512).
  assert.ok(brandPng.readUInt32BE(16) === 192);
  const postinit = readFileSync(new URL("../../scripts/android-postinit.cjs", import.meta.url), "utf8");
  assert.match(postinit, /const defaultIcon = brandIds\.includes\('revancify_red'\) \? 'revancify_red' : null;/);
  assert.match(postinit, /alias\('BrandAlias_' \+ defaultIcon, 'true', `@mipmap\/branding_\$\{defaultIcon\}`\)/);
});

test("Android UI CSS layer is scoped to html.android and has the app shell", () => {
  const css = readFileSync(new URL("./styles-android.css", import.meta.url), "utf8");
  assert.match(css, /html\.android #android-nav/);
  assert.match(css, /html\.android \.hero[^}]*display: none/);
  assert.match(css, /html\.android \.yt-shorts-grid/);
  assert.match(css, /html\.android #topbar/);
  const indexHtml = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  assert.match(indexHtml, /href="styles-android\.css"/);
  assert.match(indexHtml, /id="android-nav"/);
  assert.match(indexHtml, /class="android-brand"/);
});

test("beta.8: nav hide selectors need the rvx class on Android too", () => {
  const css = readFileSync(new URL("./styles-rvx.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /, html\.android #android-nav/);
  assert.match(css, /html\.android\.rvx-hide-nav-shorts #android-nav/);
  const android = readFileSync(new URL("./styles-android.css", import.meta.url), "utf8");
  assert.match(android, /html\.android \*::-webkit-scrollbar/);
});

test("Android eager budget: first screen only, desktop unchanged", async () => {
  const videos = Array.from({ length: 10 }, (_, i) => video("e" + i, {
    thumbnails: [
      { url: `https://i/e${i}-360.jpg`, width: 360, height: 202 },
      { url: `https://i/e${i}-720.jpg`, width: 720, height: 404 },
    ],
    channelThumbnails: [{ url: "https://yt3/a=s88", width: 88, height: 88 }],
  }));
  const count = (html, re) => (html.match(re) || []).length;
  try {
    platform.setPlatform("android");
    const shelf = home.renderShelf({ title: "S", videos }, 0, { eagerFirstRow: true });
    // 2 thumbs + 2 avatars eager, only the first thumb high priority.
    assert.equal(count(shelf, /loading="eager"/g), 4);
    assert.equal(count(shelf, /fetchpriority="high"/g), 1);
    // Android sizes under-declare so DPR does not pull 1280w thumbs.
    assert.ok(shelf.includes('sizes="(max-width: 820px) 58vw'), "android card sizes");
    const search = await import("./yt-search.js");
    const page = search.renderSearchPage({ videos, channels: [], playlists: [] }, "q");
    assert.equal(count(page, /fetchpriority="high"/g), 1, "search: one high priority");
    const subs = await import("./yt-subscriptions.js");
    const subsPage = subs.renderSubscriptionsPage({ channels: [], videos });
    assert.equal(count(subsPage, /fetchpriority="high"/g), 1, "subs: one high priority");
    assert.equal(count(subsPage, /loading="eager"/g), 4, "subs: 2 thumbs + 2 avatars");
  } finally {
    platform.setPlatform("windows");
  }
  const shelf = home.renderShelf({ title: "S", videos }, 0, { eagerFirstRow: true });
  assert.equal(count(shelf, /loading="eager"/g), 16, "desktop first two rows eager");
  assert.equal(count(shelf, /fetchpriority="high"/g), 4, "desktop first row priority");
  assert.ok(shelf.includes('sizes="(max-width: 820px) 92vw'), "desktop sizes unchanged");
});
