// Node simulation tests for the mobile shell logic that broke
// on the phone (video 4): Premium header migration, preview/mock
// detection, and the sign-in cookie handover outcomes.
// Run: node --test src/renderer/mobile/app.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(join(here, f), "utf8");

function fakeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    map,
  };
}

function element() {
  const classes = new Set();
  return {
    innerHTML: "", textContent: "", style: {}, dataset: {},
    scrollTop: 0, value: "",
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
    },
    addEventListener() {}, removeEventListener() {},
    querySelector: () => element(),
    querySelectorAll: () => [],
    insertAdjacentHTML() {}, appendChild() {}, remove() {},
    focus() {}, click() {}, setAttribute() {}, scrollTo() {},
  };
}

// Loads settings/icons/mock/app with DOM stubs. `api` becomes
// window.youtube; readyState "loading" keeps init() deferred so
// only top-level wiring (migration, sign-in handlers) runs.
function loadShell({ storage, api, android = true, tauri = true, search = "" } = {}) {
  const elements = new Map();
  const document = {
    readyState: "loading",
    title: "",
    documentElement: element(),
    body: element(),
    addEventListener() {},
    dispatchEvent() { return true; },
    querySelector: (s) => {
      if (!elements.has(s)) elements.set(s, element());
      return elements.get(s);
    },
    querySelectorAll: () => [],
    createElement: () => element(),
  };
  document.documentElement.style = { setProperty() {}, removeProperty() {} };
  const window = {
    __YOUTUBE_ANDROID__: android || undefined,
    __TAURI__: tauri ? { core: { invoke: async () => ({}) } } : undefined,
    youtube: api || {},
    addEventListener() {},
    scrollTo() {},
  };
  const sandbox = {
    window, document, console,
    localStorage: storage,
    location: { search },
    navigator: {},
    URLSearchParams,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    matchMedia: () => ({ matches: false }),
    setTimeout, clearTimeout,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const f of ["icons.js", "settings.js", "mock.js", "app.js"]) {
    vm.runInContext(read(f), sandbox, { filename: f });
  }
  return { window, document, elements, storage };
}

const tick = () => new Promise((r) => setTimeout(r, 10));

test("preview is mock only in a plain browser, never in the app", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const { isPreview } = window.VX.mobileLogic;
  const core = { core: { invoke() {} } };
  // In-app with bridge: real feed.
  assert.equal(isPreview({ __TAURI__: core, __YOUTUBE_ANDROID__: true }, ""), false);
  // In-app, bridge missing: error state, NOT mock.
  assert.equal(isPreview({ __YOUTUBE_ANDROID__: true }, ""), false);
  // Native interface attached before page scripts, flag script
  // raced: still in-app, never mock/preview note.
  assert.equal(isPreview({ VertexNativeNative: {} }, ""), false);
  assert.equal(isPreview({ __vertexNative: {} }, ""), false);
  // Plain browser: mock preview.
  assert.equal(isPreview({}, ""), true);
  // Core present but invoke missing counts as no bridge.
  assert.equal(isPreview({ __TAURI__: { core: {} } }, ""), true);
  // Explicit ?preview=1 forces mock for screenshots.
  assert.equal(isPreview({ __TAURI__: core }, "?preview=1"), true);
});

test("stored Premium header migrates to Regular once, then user choice sticks", () => {
  const storage = fakeStorage({
    "vertex.settings.v1": JSON.stringify({ headerLogo: "Premium" }),
  });
  let shell = loadShell({ storage });
  assert.equal(shell.window.VX.settings.get("headerLogo"), "Regular");
  // User re-picks Premium after the migration: it must stick.
  shell.window.VX.settings.set("headerLogo", "Premium");
  shell = loadShell({ storage });
  assert.equal(shell.window.VX.settings.get("headerLogo"), "Premium");
});

test("fresh install defaults to the Regular YouTube header", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  assert.equal(window.VX.settings.get("headerLogo"), "Regular");
});

test("cookie facts report names only, never values", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const facts = window.VX.mobileLogic.cookieFacts(
    "SID=secret1; SAPISID=secret2; LOGIN_INFO=secret3; __Secure-3PAPISID=secret4");
  assert.deepEqual(
    { count: facts.count, loginInfo: facts.loginInfo, sapisid: facts.sapisid, secure3p: facts.secure3p },
    { count: 4, loginInfo: true, sapisid: true, secure3p: true });
  const summary = window.VX.mobileLogic.diagSummary(
    { at: Date.now(), stage: "failed", message: "nope", cookies: facts });
  assert.ok(!summary.includes("secret"), summary);
  assert.ok(summary.includes("LOGIN_INFO yes"), summary);
});

test("identity requires an actual account, not just a saved session", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const { hasIdentity } = window.VX.mobileLogic;
  assert.equal(hasIdentity({ signedIn: true }), false);
  assert.equal(hasIdentity({ signedIn: true, channels: [] }), false);
  assert.equal(hasIdentity({ signedIn: false }), false);
  assert.equal(hasIdentity(null), false);
  assert.equal(hasIdentity({ name: "Shihab" }), true);
  assert.equal(hasIdentity({ channels: [{ name: "Vertex" }] }), true);
});

function fakeApi(overrides = {}) {
  return Object.assign({
    loginCookie: async () => ({ signedIn: true }),
    account: async () => ({ signedIn: true, name: "Shihab", handle: "@vertexshihab", channels: [] }),
    status: async () => ({ signedIn: true }),
    home: async () => ({ shelves: [{ title: "", videos: [{ id: "v1", title: "Real video", channelName: "Chan", durationSecs: 61 }] }], chips: [], continuation: null }),
    history: async () => [],
    library: async () => null,
    downloadList: async () => [],
  }, overrides);
}

test("sign-in handover success: verified identity, diag says signed in", async () => {
  const storage = fakeStorage();
  const { window } = loadShell({ storage, api: fakeApi() });
  window.__vertexSignInCookie("SID=a; SAPISID=b; LOGIN_INFO=c");
  await tick();
  const diag = JSON.parse(storage.getItem("vertex.signin-diag.v1"));
  assert.equal(diag.stage, "signed in");
  assert.ok(diag.message.includes("Shihab"), diag.message);
  assert.equal(diag.cookies.loginInfo, true);
  assert.ok(!JSON.stringify(diag).includes("SAPISID=b"));
});

test("sign-in handover rejection: dialog + persisted reason, no cookie values", async () => {
  const storage = fakeStorage();
  const api = fakeApi({
    loginCookie: async () => {
      throw new Error("sign_in_required: Google sign-in finished but YouTube returned no account for the session (cookies received: SID, SAPISID; LOGIN_INFO missing)");
    },
  });
  const { window, elements } = loadShell({ storage, api });
  window.__vertexSignInCookie("SID=secretA; SAPISID=secretB");
  await tick();
  const diag = JSON.parse(storage.getItem("vertex.signin-diag.v1"));
  assert.equal(diag.stage, "failed");
  assert.ok(diag.message.includes("LOGIN_INFO missing"), diag.message);
  assert.ok(!JSON.stringify(diag).includes("secret"), JSON.stringify(diag));
  // Failure dialog is up with the reason, not just a toast.
  assert.equal(elements.get("#dialog-wrap").classList.contains("on"), true);
  assert.ok(elements.get("#dialog-body").innerHTML.includes("Sign-in failed"));
});

test("saved session with no identity is reported, not claimed as signed in", async () => {
  const storage = fakeStorage();
  const api = fakeApi({
    account: async () => ({ signedIn: true, name: null, handle: null, channels: [] }),
  });
  const { window, elements } = loadShell({ storage, api });
  window.__vertexSignInCookie("SID=a; SAPISID=b");
  await tick();
  const diag = JSON.parse(storage.getItem("vertex.signin-diag.v1"));
  assert.equal(diag.stage, "failed");
  assert.ok(diag.message.includes("no account"), diag.message);
  assert.ok(elements.get("#dialog-body").innerHTML.includes("did not complete"));
});

test("cancelled sign-in records the stage", async () => {
  const storage = fakeStorage();
  const { window } = loadShell({ storage, api: fakeApi() });
  window.__vertexSignInCookie(null);
  await tick();
  const diag = JSON.parse(storage.getItem("vertex.signin-diag.v1"));
  assert.equal(diag.stage, "cancelled");
});

test("native sign-in error surfaces with its reason", async () => {
  const storage = fakeStorage();
  const { window, elements } = loadShell({ storage, api: fakeApi() });
  window.__vertexSignInError("Sign-in timed out after 5 minutes on consent.google.com.");
  await tick();
  const diag = JSON.parse(storage.getItem("vertex.signin-diag.v1"));
  assert.equal(diag.stage, "failed");
  assert.ok(diag.message.includes("timed out"), diag.message);
  assert.equal(elements.get("#dialog-wrap").classList.contains("on"), true);
});

test("in-app update: only a confirmed newer APK opens the popup", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const { updateDecision, updateFilename } = window.VX.mobileLogic;
  assert.equal(updateDecision({ update_available: true, download_url: "https://github.com/VertexShihab/YouTube/releases/download/v1.3.23/YouTube_1.3.23_arm64.apk", latest: "1.3.23" }), "show");
  assert.equal(updateDecision({ update_available: false, latest: "1.3.22" }), "current");
  assert.equal(updateDecision({ error: "offline", update_available: true, download_url: "x.apk" }), "silent");
  assert.equal(updateDecision(null), "silent");
  assert.equal(updateFilename({ download_url: "https://x/YouTube_1.3.23_arm64.apk", latest: "1.3.23" }), "YouTube_1.3.23_arm64.apk");
  assert.equal(updateFilename({ download_url: "https://x/setup.exe", latest: "1.3.23" }), "YouTube_1.3.23_arm64.apk");
});

test("in-app update installer: Tauri app-data path is accepted and staged", () => {
  // Regression (v1.3.23 phone report): download completed, then
  // "could not be opened (missing)" and no install popup.
  // Tauri Android app_data_dir is dataDir/<identifier>/updates,
  // outside filesDir/cacheDir, so the Kotlin allowlist must
  // include dataDir and stage the APK into cacheDir (the
  // FileProvider cache-path root) before opening the installer.
  const root = join(here, "..", "..", "..");
  const kt = readFileSync(join(root,
    "src-tauri/gen/android/app/src/main/java/net/youtube/desktop/MainActivity.kt"), "utf8");
  assert.match(kt, /dataDir, filesDir, cacheDir/);
  assert.match(kt, /File\(cacheDir, "update-install"\)/);
  assert.match(kt, /"missing-file"/);
  assert.doesNotMatch(kt, /return "missing"/);
  const paths = readFileSync(join(root,
    "src-tauri/gen/android/app/src/main/res/xml/file_paths.xml"), "utf8");
  assert.match(paths, /<cache-path /);
  // JS: rejected file clears the path before re-render, so the
  // button reads "Update now", not "Install again".
  const app = read("app.js");
  const clearAt = app.indexOf('state.updatePath = "";\n      showUpdateDialog(state.update,\n        "The downloaded update could not be opened');
  assert.ok(clearAt > 0, "updatePath cleared before dialog re-render");
});

test("profile photo: header, selected channel fallback, format preserved", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const { profilePhotoUrl, accountPhoto } = window.VX.mobileLogic;
  const served = "https://yt3.googleusercontent.com/ytc/abc=s176-c-k-c0x00ffffff-no-rj";
  // GIF/PNG flattening tokens go, size/crop stay (desktop rule).
  assert.equal(profilePhotoUrl(served), "https://yt3.googleusercontent.com/ytc/abc=s176-c-no");
  assert.equal(profilePhotoUrl("https://example.com/me.gif"), "https://example.com/me.gif");
  // Header photo wins.
  assert.equal(accountPhoto({ photo: served, channels: [{ selected: true, photo: "https://yt3/chan.jpg" }] }),
    "https://yt3.googleusercontent.com/ytc/abc=s176-c-no");
  // No header photo: selected channel's pic fills You + top bar.
  assert.equal(accountPhoto({ photo: null, channels: [
    { selected: false, photo: "https://yt3/other.jpg" },
    { selected: true, photo: "https://yt3/chan.jpg" },
  ] }), "https://yt3/chan.jpg");
  assert.equal(accountPhoto({ photo: null, channels: [] }), "");
  assert.equal(accountPhoto(null), "");
});

test("splash toggles default ON and migrate once, then user choice sticks", () => {
  // Fresh install: both ON, Revancify Red icon.
  let shell = loadShell({ storage: fakeStorage() });
  assert.equal(shell.window.VX.settings.get("useAsSystemSplash"), true);
  assert.equal(shell.window.VX.settings.get("disableSystemSplash"), true);
  assert.equal(shell.window.VX.settings.get("launcherIcon"), "revancify-red");
  // Existing install with stored false/false: migrated ON once.
  const storage = fakeStorage({
    "vertex.settings.v1": JSON.stringify({
      useAsSystemSplash: false, disableSystemSplash: false,
    }),
  });
  shell = loadShell({ storage });
  assert.equal(shell.window.VX.settings.get("useAsSystemSplash"), true);
  assert.equal(shell.window.VX.settings.get("disableSystemSplash"), true);
  // User turns one off after the migration: it must stick.
  shell.window.VX.settings.set("useAsSystemSplash", false);
  shell = loadShell({ storage });
  assert.equal(shell.window.VX.settings.get("useAsSystemSplash"), false);
  assert.equal(shell.window.VX.settings.get("disableSystemSplash"), true);
});

test("MUST logic: DeArrow clean-up, casual mode, SponsorBlock, codec, ads", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const L = window.VX.mobileLogic;
  assert.equal(L.cleanTitle("YOU WON'T BELIEVE THIS!!! 🔥🔥"), "You won't believe this!");
  assert.equal(L.cleanTitle("Normal Title Here"), "Normal Title Here");
  const branding = { title: "Honest title", titles: [
    { title: "Honest title", original: false, votes: 5 },
    { title: "CLICKBAIT", original: true, votes: 9 },
  ] };
  assert.equal(L.dearrowPickTitle(branding, "CLICKBAIT", false), "Honest title");
  assert.equal(L.dearrowPickTitle(branding, "CLICKBAIT", true), "");
  const get = (k) => ({ sb_sponsor: "Skip automatically once",
    sb_sponsor_color: "#00d400", sb_highlight: "Show a skip button" })[k];
  assert.equal(L.sbActionFor("sponsor", get), "Skip automatically once");
  assert.equal(L.sbActionFor("highlight", get), "Show a skip button");
  assert.equal(L.sbActionFor("nope", get), "Disable");
  assert.equal(L.sbColorFor("sponsor", get), "#00d400");
  assert.equal(L.codecFamily('video/webm; codecs="vp9"'), "vp9");
  assert.equal(L.codecFamily('video/mp4; codecs="av01.0.05M.08"'), "av1");
  assert.equal(L.codecFamily('audio/webm; codecs="opus"'), "opus");
  assert.equal(L.adHideKey({ isAd: true }), "revanced_hide_general_ads");
  assert.equal(L.adHideKey({ title: "Try YouTube Premium free" }), "hidePremiumPromotion");
  assert.equal(L.adHideKey({ title: "Regular video", channelName: "Chan" }), "");
});

test("TOP logic: keyword, rates, redirect, comments, nav, downloads", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const L = window.VX.mobileLogic;
  const get = (k) => ({
    revanced_hide_keyword_content_home: true,
    revanced_hide_keyword_content_phrases: "spoiler\n@BadChan",
    revanced_hide_comments_carousel: true,
    revanced_hide_comments_carousel_filter_strings: "Funny\nSpam",
    revanced_hide_comments_carousel_filter_type: true,
    revanced_offline_min_height: 144,
    revanced_offline_max_height: 1080,
    revanced_offline_audio_opus: true,
    revanced_offline_audio_aac: true,
    downloadAudioBitrate: "Best",
  })[k];
  assert.equal(L.keywordHidden({ title: "Big SPOILER here", channelName: "Chan" },
    "revanced_hide_keyword_content_home", get), true);
  assert.equal(L.keywordHidden({ title: "Clean", channelName: "BadChan" },
    "revanced_hide_keyword_content_home", get), true);
  assert.equal(L.keywordHidden({ title: "Clean", channelName: "Chan" },
    "revanced_hide_keyword_content_home", get), false);
  assert.deepEqual([...L.parseRateList("0.25 0.5 bad 9 1.0")], [0.25, 0.5, 1]);
  assert.equal(L.bypassRedirect("https://www.youtube.com/redirect?q=https%3A%2F%2Fexample.com%2Fx", true),
    "https://example.com/x");
  assert.equal(L.commentSearchMatch("A hello world", "WORLD"), true);
  assert.equal(L.commentSearchMatch("A hello", "bye"), false);
  assert.equal(L.carouselHidden("Funny moments", get), true);
  assert.equal(L.carouselHidden("Serious", get), false);
  assert.deepEqual([...L.navOrderList("you home bogus")].slice(0, 3), ["you", "home", "shorts"]);
  assert.equal(L.clampDownloadHeight(2160, get), 1080);
  assert.equal(L.clampDownloadHeight(100, get), 144);
  const audio = [
    { itag: 251, bitrate: 136000, mime: 'audio/webm; codecs="opus"' },
    { itag: 140, bitrate: 131000, mime: 'audio/mp4; codecs="mp4a.40.2"' },
    { itag: 249, bitrate: 50000, mime: 'audio/webm; codecs="opus"' },
  ];
  assert.equal(L.pickAudioItag(audio, get), 251);
  const low = (k) => k === "downloadAudioBitrate" ? "64" : get(k);
  assert.equal(L.pickAudioItag(audio, low), 249);
  const noOpus = (k) => k === "revanced_offline_audio_opus" ? false : get(k);
  assert.equal(L.pickAudioItag(audio, noOpus), 140);
});

test("MODERATE/LOW logic: keyword AND/whole-word, view counts, casual votes", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const L = window.VX.mobileLogic;
  const get = (k) => ({
    revanced_hide_keyword_content_home: true,
    revanced_hide_keyword_content_phrases: 'ai & news\n"cat"',
    revanced_hide_keyword_content_use_and_operator: true,
    revanced_hide_video_by_view_counts_home: true,
    revanced_hide_video_view_counts_less_than: 1000,
    revanced_hide_video_view_counts_greater_than: 1000000,
  })[k];
  assert.equal(L.keywordHidden({ title: "AI news today", channelName: "C" },
    "revanced_hide_keyword_content_home", get), true);
  assert.equal(L.keywordHidden({ title: "AI only", channelName: "C" },
    "revanced_hide_keyword_content_home", get), false);
  assert.equal(L.keywordHidden({ title: "my cat video", channelName: "C" },
    "revanced_hide_keyword_content_home", get), true);
  assert.equal(L.keywordHidden({ title: "education", channelName: "C" },
    "revanced_hide_keyword_content_home", get), false);
  assert.equal(L.viewCountHidden({ viewCount: 500 }, "home", get), true);
  assert.equal(L.viewCountHidden({ viewCount: 5000 }, "home", get), false);
  assert.equal(L.viewCountHidden({ viewCount: 2000000 }, "home", get), true);
  assert.equal(L.viewCountHidden({ viewCount: 10, isLive: true }, "home", get), false);
  assert.equal(L.viewCountHidden({ viewCount: 10 }, "search", get), false);
  const branding = { title: "Honest", titles: [{ title: "ORIG", original: true, votes: 1 }] };
  assert.equal(L.dearrowPickTitle(branding, "ORIG", true, "2"), "Honest");
  assert.equal(L.dearrowPickTitle(branding, "ORIG", true, "1"), "");
});

test("schema: no dead setting keys left unaccounted", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const app = read("app.js");
  const settings = read("settings.js");
  // Accounted without a literal app.js read: SponsorBlock segment
  // rows are read dynamically (sb_<cat> / sb_<cat>_color), patch
  // information rows are note rows rendered by settingRowHtml,
  // external-downloader dialogs match a settingAction regex, and
  // the two settings-UI keys are read inside settings.js enhance().
  const accounted = (cat, key, item) =>
    item.apkType === "note" ||
    /^sb_[a-z_]+(_color)?$/.test(key) ||
    /external_downloader_package_name_(video|playlist)_dialog/.test(key) ||
    settings.includes('"' + key + '"') && app.includes(key) === false &&
      (key === "revanced_settings_new_indicator_days" ||
       key === "revanced_settings_show_slider_summaries");
  const dead = [];
  window.VX.categories.forEach((c) => c.items.forEach((i) => {
    if (!i.key || i.key.startsWith("page:")) return;
    if (!app.includes(i.key) && !accounted(c.id, i.key, i)) dead.push(c.id + ":" + i.key);
  }));
  assert.deepEqual(dead, []);
  assert.equal(window.VX.settingCounts.items, 106); // must-only; doubleTapSeek removed (tap toggles clean)
});

test("native player: JS hook + Kotlin Media3 shell wired", () => {
  const app = read("app.js");
  assert.match(app, /function openNativePlayer\(stream, resumeAt\)/);
  assert.match(app, /openNativePlayer\(stream, resumeAt\)\.then/); // proxy URLs first
  assert.match(app, /__vertexNativePlayerState/);
  const kt = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/java/net/youtube/desktop/NativePlayerActivity.kt",
    import.meta.url), "utf8");
  // dash_pair audio merged on one timeline (no-audio fix),
  // tap never pauses, PiP + fullscreen + SponsorBlock present.
  assert.match(kt, /MergingMediaSource/);
  assert.match(kt, /single tap anywhere on/);
  assert.match(kt, /enterPictureInPictureMode/);
  assert.match(kt, /SCREEN_ORIENTATION_SENSOR_LANDSCAPE/);
  assert.match(kt, /sponsorSkip/);
  const gradle = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/build.gradle.kts",
    import.meta.url), "utf8");
  assert.match(gradle, /media3-exoplayer/);
  const manifest = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/AndroidManifest.xml",
    import.meta.url), "utf8");
  assert.match(manifest, /NativePlayerActivity/);
  // Splash: per-icon branding themes in values-v31 too.
  const v31 = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/res/values-v31/branding_themes.xml",
    import.meta.url), "utf8");
  assert.match(v31, /Theme\.Branding\.System\.RevancifyRed/);
  assert.match(v31, /splash_anim_revancify_red/);
  assert.match(v31, /windowSplashScreenAnimationDuration">1500/);
  // Root cause: android:theme on activity-alias is silently
  // ignored, so the splash theme must be registered at
  // runtime with setSplashScreenTheme (boot + branding change).
  const main = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/java/net/youtube/desktop/MainActivity.kt",
    import.meta.url), "utf8");
  assert.match(main, /splashScreen\.setSplashScreenTheme\(theme\)/);
  assert.match(main, /applyStoredSplashTheme\(\)/);
  assert.match(main, /applySplashTheme\(icon, mode\)/);
  const branding = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/java/net/youtube/desktop/Branding.kt",
    import.meta.url), "utf8");
  assert.match(branding,
    /"revancify-red:systemsplash" to R\.style\.Theme_Branding_System_RevancifyRed/);
  assert.equal((branding.match(/R\.style\.Theme_Branding/g) || []).length, 78);
});

test("native phase2-3: shorts/settings/scroll/login wired", () => {
  const app = read("app.js");
  assert.match(app, /launchNativeShorts/);
  assert.match(app, /openVertexSettings/);
  assert.match(app, /__vertexNativeSettingsPick/);
  assert.match(app, /activeScroller/);
  assert.doesNotMatch(app, /window\.scrollY/);
  assert.match(app, /renderYou\(acc\); \/\/ instant paint/);
  assert.match(app, /openNativePlayer\(JSON\.stringify\(payload\)\)/);
  const base = "../../../src-tauri/gen/android/app/src/main/java/net/youtube/desktop/";
  const shorts = readFileSync(new URL(base + "NativeShortsActivity.kt", import.meta.url), "utf8");
  assert.match(shorts, /MergingMediaSource/);
  assert.match(shorts, /PagerSnapHelper/);
  const settings = readFileSync(new URL(base + "NativeSettingsActivity.kt", import.meta.url), "utf8");
  assert.match(settings, /EXTRA_CATEGORIES/);
  const css = read("mobile.css");
  assert.match(css, /overscroll-behavior:\s*none/);
  const manifest = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/AndroidManifest.xml",
    import.meta.url), "utf8");
  assert.match(manifest, /NativeShortsActivity/);
  assert.match(manifest, /NativeSettingsActivity/);
});

test("native watch body payload: real fields only, no fake counts", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const L = window.VX.mobileLogic;
  const body = L.nativeWatchBody({
    channelId: "UC1", channelName: "Chan", subscriberCount: "1.2M subscribers",
    isSubscribed: true, isLiked: true, likeCount: 12345,
    viewCount: 987654, publishedTime: "2 days ago",
    description: "hello\nworld",
    channelThumbnails: [{ url: "https://yt3/chan.jpg" }],
  }, {
    comments: [{ id: "c1", author: "@a", publishedTime: "1h", text: "nice",
      likeCount: "42", authorThumbnails: [{ url: "https://yt3/a.jpg" }] }],
    commentsTitle: "Comments 7", commentsState: "loaded",
    related: [{ id: "v2", title: "Next", channelName: "Chan2",
      viewCount: 1000, publishedTime: "1 day ago", durationSecs: 61 }],
    dislikeCountText: "3",
    get: (k) => k === "hideDownloadButton",
  });
  assert.equal(body.subscribed, true);
  assert.equal(body.liked, true);
  assert.equal(body.likeCountText, "12.3K");
  assert.equal(body.dislikeCountText, "3");
  assert.equal(body.metaText, "987.7K views · 2 days ago");
  assert.equal(body.channelAvatar, "https://yt3/chan.jpg");
  assert.equal(body.commentsState, "loaded");
  assert.deepEqual({ ...body.comments[0] }, { id: "c1", author: "@a",
    publishedTime: "1h", text: "nice", likeCountText: "42",
    avatarUrl: "https://yt3/a.jpg" });
  assert.equal(body.related[0].durationText, "1:01");
  assert.equal(body.related[0].metaText, "1K views · 1 day ago");
  assert.equal(body.showActions.download, false);
  assert.equal(body.showActions.like, true);
  // Missing data stays empty, never invented.
  const bare = L.nativeWatchBody({}, { get: () => undefined });
  assert.equal(bare.likeCountText, "");
  assert.equal(bare.commentsState, "off");
  assert.deepEqual([...bare.comments], []);
  assert.equal(bare.description, "");
});

test("native settings payload: child pages flattened with items", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const L = window.VX.mobileLogic;
  const cats = L.nativeSettingsCategories(window.VX.categories,
    (k) => window.VX.settings.get(k));
  assert.equal(cats.length, 11);
  const top = cats.filter((c) => !c.hideInList);
  const child = cats.filter((c) => c.hideInList);
  assert.equal(top.length, 8);
  assert.equal(child.length, 3);
  assert.ok(child.every((c) => c.parent));
  const mini = cats.find((c) => c.id === "player-captions");
  assert.equal(mini.parent, "player");
  assert.ok(mini.items.length > 0);
  const all = cats.flatMap((c) => c.items);
  for (const i of all) {
    assert.deepEqual(Object.keys(i).sort(),
      ["action", "enabled", "key", "label", "max", "min", "optionValues",
       "options", "restart", "step", "sub", "type", "unit", "value"].sort());
  }
  const range = all.find((i) => i.key === "doubleBackExitMs");
  assert.deepEqual([range.type, range.min, range.max, range.unit],
    ["range", 500, 5000, " ms"]);
  const select = all.find((i) => i.key === "qualityWifi");
  assert.equal(select.type, "select");
  const page = all.find((i) => i.key === "page:player-captions");
  assert.equal(page.action, "page:player-captions");
  // enabledBy: child toggle disabled while its parent is off.
  const gated = all.find((i) => i.key === "revanced_dearrow_casual_mode");
  assert.equal(gated.enabled,
    !!window.VX.settings.get("revanced_dearrow_titles"));
});

test("native settings pick: changes validated, actions + old category", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const L = window.VX.mobileLogic;
  const itemFor = (key) => {
    let found = null;
    window.VX.categories.forEach((c) => c.items.forEach((i) => {
      if (i.key === key) found = i;
    }));
    return found;
  };
  const set = {}, changed = [], actions = [], opened = [];
  const hooks = { itemFor, set: (k, v) => { set[k] = v; },
    onChanged: (k) => changed.push(k),
    action: (k) => actions.push(k),
    openCategory: (id) => opened.push(id) };
  const out = L.applyNativeSettingsPick({
    changes: { hideShortsShelf: 1, doubleBackExitMs: 99999,
      qualityWifi: "Bogus", nope_key: true, themeSettings: true },
    actions: ["openDownloads", { key: "page:player-captions" }],
    categoryId: "ads",
  }, hooks);
  assert.equal(set.hideShortsShelf, true);
  assert.equal(set.doubleBackExitMs, 5000); // clamped to schema max
  assert.deepEqual([...out.skipped].sort(),
    ["qualityWifi", "nope_key", "themeSettings"].sort());
  assert.deepEqual(changed.sort(),
    ["doubleBackExitMs", "hideShortsShelf"].sort());
  assert.deepEqual(actions, ["openDownloads"]);
  assert.deepEqual(opened, ["player-captions", "ads"]);
  // Old contract alone still works.
  const old = L.applyNativeSettingsPick({ categoryId: "ads" }, hooks);
  assert.equal(old.categoryId, "ads");
  assert.deepEqual([...old.applied], []);
});

test("native nav + action keys: visible unless watch, one-shot dedupe", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const L = window.VX.mobileLogic;
  assert.deepEqual({ ...L.nativeNavState("subs", "none", true) },
    { tab: "subs", visible: true, dark: true });
  assert.equal(L.nativeNavState("home", "watch", false).visible, false);
  assert.equal(L.nativeNavState("home", "mini", false).visible, true);
  const a = { kind: "like", at: 123 };
  assert.equal(L.nativeActionKey(a, "v1"), "v1:like:123");
  assert.notEqual(L.nativeActionKey(a, "v1"),
    L.nativeActionKey({ kind: "like", at: 124 }, "v1"));
  assert.equal(L.nativeActionKey(null, "v1"), "");
});

test("native contracts wired in JS: nav bridge, settings pick applies", () => {
  const shell = loadShell({ storage: fakeStorage() });
  const { window, document } = shell;
  const calls = [];
  window.__vertexNative = { setNativeNav: (tab, visible, dark, cfg) =>
    calls.push([tab, visible, dark, cfg]) };
  assert.equal(window.__vertexNativeNav("bogus"), false);
  assert.equal(window.__vertexNativeNav("home"), true);
  const last = calls[calls.length - 1];
  assert.deepEqual(last.slice(0, 3), ["home", true, true]);
  assert.deepEqual(JSON.parse(last[3]).items.map((i) => i.id),
    ["home", "shorts", "subs", "notifications", "you"]);
  assert.equal(document.body.classList.contains("native-nav"), true);
  // Settings return applies through S.set + onSettingChanged.
  window.__vertexNativeSettingsPick(JSON.stringify(
    { changes: { doubleBackExitMs: 99999 } }));
  assert.equal(window.VX.settings.get("doubleBackExitMs"), 5000);
});

test("native watch body + miniplayer wired in Kotlin and JS payload", () => {
  const app = read("app.js");
  assert.match(app, /commentsState: commentsState/);
  assert.match(app, /mini: \{ enabled:/);
  assert.match(app, /runNativeWatchAction/);
  assert.match(app, /st\.mini && st\.closed/);
  assert.match(app, /__vertexNativeNav/);
  assert.match(app, /setNativeNav\(st\.tab, st\.visible, st\.dark, cfg\)/);
  // Native settings activity disabled (exited to launcher);
  // Vertex Settings opens the web list, overlay-first.
  assert.doesNotMatch(app, /openNativeSettings/);
  const kt = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/java/net/youtube/desktop/NativePlayerActivity.kt",
    import.meta.url), "utf8");
  assert.match(kt, /buildWatchBody/);
  assert.match(kt, /Loading comments…/);
  assert.match(kt, /Comments are turned off or unavailable/);
  assert.match(kt, /recordAction\("subscribe"/);
  assert.match(kt, /fun enterMini\(\)/);
  assert.match(kt, /fun miniTouch/);
  assert.match(kt, /put\("mini", miniMode\)/);
  assert.match(kt, /put\("action", pendingAction/);
});

test("nav customization + You avatar + mini over Home wired", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const L = window.VX.mobileLogic;
  const vals = {
    revanced_navigation_bar_order: "you home shorts subs notifications search create watchlater",
    revanced_switch_create_with_notifications_button: false,
    revanced_show_search_button: true,
    revanced_show_watch_later_button: true,
    hideShortsButton: true,
    navLabels: false,
    revanced_navigation_bar_glass: true,
    revanced_navigation_bar_glass_opacity: 35,
    revanced_navigation_bar_style: "Translucent",
  };
  const cfg = L.nativeNavConfig((k) => vals[k], {
    signedIn: true, name: "VertexShihab",
    photo: "https://yt3.ggpht.com/abc=s176-c-k-c0x00ffffff-no-rj",
    channels: [{ name: "VertexShihab", selected: true, photo: "" }],
  });
  // Order kept, Shorts hidden, Create back (swap off),
  // Notifications gone with swap off, custom items present.
  assert.deepEqual([...cfg.items].map((i) => i.id),
    ["you", "home", "subs", "search", "create", "watchlater"]);
  assert.equal(cfg.labels, false);
  assert.equal(cfg.glass, true);
  assert.equal(cfg.glassOpacity, 35);
  assert.equal(cfg.avatarLetter, "V");
  assert.match(cfg.avatarUrl, /ggpht\.com\/abc/);
  assert.doesNotMatch(cfg.avatarUrl, /-rj/);
  const signedOut = L.nativeNavConfig((k) => vals[k], null);
  assert.equal(signedOut.avatarUrl, "");
  assert.equal(signedOut.avatarLetter, "");
  assert.equal(L.nativeNavState("home", "none", true,
    { hideBar: true }).visible, false);
  assert.equal(L.nativeNavState("home", "none", true,
    { autoHidden: true }).visible, false);
  const app = read("app.js");
  assert.match(app, /miniOverHome/);
  assert.match(app, /__vertexNativeMiniExpand/);
  assert.match(app, /body\.classList\.toggle\("native-mini"/);
  const main = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/java/net/youtube/desktop/MainActivity.kt",
    import.meta.url), "utf8");
  assert.match(main, /fun showNativeMini/);
  assert.match(main, /fun expandNativeMini/);
  assert.match(main, /fun rebuildNativeNavCells/);
  assert.match(main, /loadNativeNavAvatar/);
  assert.match(main, /miniHandoff/);
  const player = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/java/net/youtube/desktop/NativePlayerActivity.kt",
    import.meta.url), "utf8");
  assert.match(player, /miniHandoff = handoff\.toString\(\)/);
  assert.match(player, /put\("miniOverHome"/);
});

test("RVX player: exact icons, mini/PiP no name, prev/next track", () => {
  const app = read("app.js");
  const settings = read("settings.js");
  const html = readFileSync(new URL("../mobile.html", import.meta.url), "utf8");
  const main = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/java/net/youtube/desktop/MainActivity.kt",
    import.meta.url), "utf8");
  const player = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/java/net/youtube/desktop/NativePlayerActivity.kt",
    import.meta.url), "utf8");
  // Name off by default + one-time migration + payload + web class.
  assert.match(settings, /revanced_miniplayer_hide_title: true/); // internal default
  assert.match(app, /miniHideTitle/);
  assert.match(app, /hideTitle: S\.get\("revanced_miniplayer_hide_title"\) !== false/);
  assert.match(app, /mini-hide-title/);
  assert.match(html, /#player\.mini\.mini-hide-title #mini-copy\{display:none!important\}/);
  // Native mini reads hideTitle; video-only overlay, no bar.
  assert.match(main, /optBoolean\("hideTitle", true\)/);
  assert.match(main, /native-mini-titles/);
  assert.match(player, /optBoolean\("hideTitle", true\)/);
  // RVX APK icons, no glyph controls.
  for (const icon of ["player_collapse", "player_settings",
    "player_prev", "player_play", "player_pause", "player_next",
    "player_fullscreen", "player_fullscreen_exit",
    "player_mini_play", "player_mini_close", "player_mini_expand"]) {
    assert.match(player + main, new RegExp("R\\.drawable\\." + icon), icon);
  }
  assert.doesNotMatch(player, /textBtn\("[⌄▣⚙⏮❚⏭⛶]/);
  // Prev/next = track change; PiP video-only transition.
  assert.match(app, /prevVideoId:/);
  assert.match(app, /nextVideoId: state\.queue\.length/);
  assert.match(player, /RVX prev = previous video/);
  assert.match(player, /RVX next = queue/);
  assert.match(player, /setSourceRectHint/);
});

test("must-have bottom nav: Home Shorts Subs Notifications You", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const d = window.VX.settingDefaults;
  assert.equal(d.hideCreateButton, true);
  assert.equal(d.revanced_hide_navigation_notifications_button, false);
  assert.equal(d.revanced_switch_create_with_notifications_button, true);
  const cfg = window.VX.mobileLogic.nativeNavConfig((k) => d[k], null);
  assert.deepEqual([...cfg.items].map((i) => i.id),
    ["home", "shorts", "subs", "notifications", "you"]);
  const html = readFileSync(new URL("../mobile.html", import.meta.url), "utf8");
  assert.match(html, /id="screen-notifications"/);
  for (const tab of ["home", "shorts", "subs", "notifications", "you"])
    assert.match(html, new RegExp('data-tab="' + tab + '"'), tab);
  // Signed-out You page keeps its Sign in button.
  assert.match(read("app.js"), /data-act="signin">Sign in<\/button>/);
});

test("player: no PiP/mini button, back/collapse mini, minimize PiP", () => {
  const app = read("app.js");
  const html = readFileSync(new URL("../mobile.html", import.meta.url), "utf8");
  const main = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/java/net/youtube/desktop/MainActivity.kt",
    import.meta.url), "utf8");
  const player = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/java/net/youtube/desktop/NativePlayerActivity.kt",
    import.meta.url), "utf8");
  // No PiP button/option in either player (web + native),
  // portrait or fullscreen: no top button, no bottom overlay
  // button, no settings-sheet row.
  assert.doesNotMatch(html, /id="p-pip"/);
  assert.doesNotMatch(app, /enterPip|p-pip|revanced_pip_button_overlay/);
  assert.doesNotMatch(app, /\["pip", "Picture in picture"/);
  assert.doesNotMatch(player, /player_pip|pipBtn|enterPipOrFinish/);
  // Back / collapse chevron -> mini over the previous page.
  assert.match(app, /\$\("#p-back"\)\.onclick = function \(\) \{ minimizePlayer\(\); \}/);
  assert.match(app, /if \(state\.playerMode === "watch"\) \{ minimizePlayer\(\); return true; \}/);
  assert.match(app, /setPlayerMode\("mini"\); paintMini\(\); saveMiniResume\(\);/);
  assert.doesNotMatch(app, /minimizedPlayback.*closePlayer|type === "Disabled"\) closePlayer/);
  assert.match(player, /setOnClickListener \{ enterMini\(\) \}/);
  assert.match(player, /else -> enterMini\(\)/);
  assert.match(app, /mini: \{ enabled: true,/);
  // App minimized while playing -> PiP auto-enter only.
  assert.match(app, /setPipState\(!!S\.get\("pipEnabled"\) && playing, playing/);
  assert.match(player, /setAutoEnterEnabled\(player\.isPlaying && !miniMode\)/);
  assert.match(player, /onUserLeaveHint/);
  assert.match(main, /fun syncMiniPipState/);
  assert.match(main, /setAutoEnterEnabled\(pipActive && pipAutoEnter\)/);
  assert.match(main, /pipFromMini/);
});

test("player: fullscreen settings popup is compact, portrait unchanged", () => {
  const app = read("app.js");
  const css = read("mobile.css");
  // Fullscreen state is mirrored on <body> so the sheet (which
  // lives outside #player) can shrink only in fullscreen.
  assert.match(app, /document\.body\.classList\.toggle\("player-fullscreen", !!on\)/);
  assert.match(app, /\$\("#sheet-wrap"\)\.dataset\.kind = kind;/);
  assert.match(css, /body\.player-fullscreen #sheet-wrap\[data-kind\^="player-"\] \.sheet\{[^}]*max-width:400px/);
  assert.match(css, /body\.player-fullscreen #sheet-wrap\[data-kind\^="player-"\] \.flyout-row\{[^}]*padding:10px 14px/);
  // Portrait sheet keeps the full-width bottom-sheet geometry.
  assert.match(css, /\.sheet\{position:absolute;left:50%;transform:translateX\(-50%\);bottom:0;width:100%;max-width:560px;/);
});

test("player: no captions button, aspect button fullscreen only", () => {
  const app = read("app.js");
  const settings = read("settings.js");
  const player = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/java/net/youtube/desktop/NativePlayerActivity.kt",
    import.meta.url), "utf8");
  // Web: captions overlay button gone in portrait and
  // fullscreen; aspect appears only in fullscreen and
  // cycles Fit/Stretch/Crop. Captions stay in the sheet.
  assert.doesNotMatch(app, /\["captions", "caption", "Captions"\]/);
  assert.doesNotMatch(app, /revanced_hide_player_captions_button/);
  assert.doesNotMatch(settings, /revanced_hide_player_captions_button/);
  assert.match(app, /if \(state\.playerFullscreen\) list\.push\(\["aspect", "aspect", "Aspect ratio"\]\)/);
  assert.match(app, /else if \(act === "aspect"\) \{/);
  assert.match(app, /\["caption", "Captions", captionStateLabel\(\), "captions"\]/);
  // Native: no CC button; aspect button fullscreen only,
  // bottom row beside the fullscreen button, resize modes
  // Fit/Stretch(FILL)/Crop(ZOOM). Captions stay in sheet.
  assert.doesNotMatch(player, /player_captions|ccBtnView|toggleCaptions/);
  assert.match(player, /R\.drawable\.player_aspect/);
  assert.match(player, /aspectBtnView\?\.visibility =\s*\n\s*if \(fullscreen && !inPip\) View\.VISIBLE else View\.GONE/);
  assert.match(player, /aspectBtnView\?\.visibility = View\.GONE/);
  assert.match(player, /RESIZE_MODE_FILL/);
  assert.match(player, /RESIZE_MODE_ZOOM/);
  assert.match(player, /RESIZE_MODE_FIT/);
  assert.match(player, /sheetRow\("Captions"/);
  assert.match(player, /sheetRow\("Aspect ratio", aspectMode\)/);
});

test("player: single tap toggles clean, buttons only pause/prev/next, desktop aspect icon", () => {
  const app = read("app.js");
  const icons = read("icons.js");
  const player = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/java/net/youtube/desktop/NativePlayerActivity.kt",
    import.meta.url), "utf8");
  const aspectXml = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/res/drawable/player_aspect.xml",
    import.meta.url), "utf8");
  // Web: tap toggles show-controls immediately; the old
  // delayed tap-to-pause and double-tap seek are gone.
  assert.match(app, /function toggleControls\(\) \{/);
  assert.match(app, /toggleControls\(\);\s*\}\s*playerEl\.addEventListener\("pointerup", endPointer\)/);
  assert.doesNotMatch(app, /Date\.now\(\) - lastTap >= 300\) \{ playPause/);
  assert.doesNotMatch(app, /seekBy\(left \? -seekSec : seekSec\)/);
  // Buttons/seekbar excluded from the tap gesture.
  assert.match(app, /e\.target\.closest\("button,\.seek-wrap,\.p-endscreen"\)/);
  // Pause/prev/next stay on their buttons.
  assert.match(app, /\$\("#p-play"\)\.onclick = function \(\) \{ playPause\(\); showControls\(\); \}/);
  assert.match(app, /\$\("#p-prev"\)\.onclick/);
  assert.match(app, /\$\("#p-next"\)\.onclick/);
  // Native: immediate toggle, no double-tap seek machinery.
  assert.match(player, /toggleControls\(\)\n          \}\n          swipeMode = 0/);
  assert.doesNotMatch(player, /seekAccumSec|lastTapAt|double-tap accumulates/);
  assert.match(player, /setOnClickListener \{ togglePlay\(\) \}/);
  // Aspect icon = desktop yt-chrome.js ASPECT_SVG verbatim
  // geometry in both web icon and native drawable.
  assert.match(icons, /<rect x="3" y="5" width="18" height="14" rx="2"\/><path d="M8\.5 15\.5 15\.5 8\.5"\/><path d="M11 8\.5h4\.5V13"\/><path d="M13 15\.5H8\.5V11"\/>/);
  assert.match(aspectXml, /M8\.5,15\.5L15\.5,8\.5/);
  assert.match(aspectXml, /M11,8\.5h4\.5V13/);
  assert.match(aspectXml, /M13,15\.5H8\.5V11/);
});

test("portrait watch actions: compact like/dislike, download, share, rest", () => {
  const app = read("app.js");
  const css = read("mobile.css");
  const player = readFileSync(new URL(
    "../../../src-tauri/gen/android/app/src/main/java/net/youtube/desktop/NativePlayerActivity.kt",
    import.meta.url), "utf8");
  // Web order: like-split, Download, Share, Save, More.
  const order = ["w-like", "w-dislike", "w-download", "w-share", "w-save", "w-more"]
    .map((id) => app.indexOf('id="' + id + '"'));
  assert.ok(order.every((i) => i > 0));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  // Like/dislike smaller than the other pills (16px icon,
  // 32px split height vs 36px pills).
  assert.match(app, /icon\("like", 16\)/);
  assert.match(app, /icon\("dislike", 16\)/);
  assert.match(css, /\.actions \.like-split\{height:32px\}/);
  // Native order + compact like/dislike chips.
  const nOrder = ['"▲', '"▼', "↓ Download", "↗ Share", "＋ Save"]
    .map((s) => player.indexOf(s));
  assert.ok(nOrder.every((i) => i > 0));
  assert.deepEqual([...nOrder].sort((a, b) => a - b), nOrder);
  assert.match(player, /small = true/);
});

test("settings open: overlay first, render guarded, init steps isolated", () => {
  const app = read("app.js");
  // Overlay opens before render; a render throw shows an
  // error + Retry inside instead of a dead tap.
  assert.match(app, /function openSettingsHome\(\) \{\s*openOverlay\("settings"\);\s*try \{ renderSettingsHome\(\); \}/);
  assert.match(app, /function openVertexSettings\(\) \{\s*openOverlay\("vertex"\);\s*try \{ renderVertexHome\(\); \}/);
  assert.match(app, /Couldn't open Settings/);
  assert.match(app, /Couldn't open Vertex Settings/);
  assert.doesNotMatch(app, /renderSettingsHome\(\); openOverlay\("settings"\)/);
  assert.doesNotMatch(app, /renderVertexHome\(\); openOverlay\("vertex"\)/);
  // Category page same contract.
  assert.match(app, /openOverlay\("category"\);\s*try \{/);
  // Init: wiring first, every step isolated so one throw
  // cannot kill taps/loads (beta.2 phone signature).
  const init = app.slice(app.indexOf("function init()"));
  assert.ok(init.indexOf('step("wireGlobal"') < init.indexOf('step("applyTheme"'));
  assert.match(init, /init step failed/);
  assert.match(init, /step\("loadHome", loadHome\); step\("loadYou", loadYou\)/);
});
