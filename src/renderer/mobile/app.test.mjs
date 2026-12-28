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
    focus() {}, click() {}, setAttribute() {},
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
  assert.equal(window.VX.settingCounts.items, 562);
});
