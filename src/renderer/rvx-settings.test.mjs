// Node tests for Vertex Settings (rvx-prefs.js, yt-rvx-settings.js):
// the RVX-derived Player / Mini player / Shorts / Hide preferences.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.window = { matchMedia: () => ({ matches: false, addEventListener: () => {} }) };
globalThis.document = {
  documentElement: {
    dataset: {},
    classList: { add: () => {}, remove: () => {}, contains: () => false, toggle: () => {} },
    style: { setProperty: () => {}, removeProperty: () => {} },
    setAttribute: () => {},
    removeAttribute: () => {},
  },
  body: { classList: { toggle: () => {}, contains: () => false } },
};

const prefs = await import("./rvx-prefs.js");
const rvxSettings = await import("./yt-rvx-settings.js");
const settings = await import("./yt-settings.js");
const here = path.dirname(fileURLToPath(import.meta.url));

test("rvx defaults: stock player behaviour, nothing hidden", () => {
  const d = prefs.normalizeRvx(null);
  assert.equal(d.loopVideo, false);
  assert.equal(d.speedOverlay, true);
  assert.equal(d.speedOverlayValue, 2);
  assert.equal(d.hideShorts, false);
  assert.equal(d.hideComments, false);
  assert.equal(d.miniStyle, "modern");
  assert.equal(d.miniWidth, 360);
  assert.equal(d.brightness, 100);
  assert.equal(d.shortsLoop, true);
  assert.equal(d.hideTime, false);
  assert.equal(d.hideSeekbar, false);
});

test("normalizeRvx validates ranges, enums and booleans", () => {
  const n = prefs.normalizeRvx({
    brightness: 5, miniWidth: 9999, miniStyle: "fancy",
    speedOverlayValue: 7, loopVideo: "yes", hideComments: true,
  });
  assert.equal(n.brightness, 20);
  assert.equal(n.miniWidth, 520);
  assert.equal(n.miniStyle, "modern");
  assert.equal(n.speedOverlayValue, 2);
  assert.equal(n.loopVideo, false); // non-boolean ignored
  assert.equal(n.hideComments, true);
  assert.equal(prefs.normalizeRvx({ miniWidth: 100 }).miniWidth, 220);
  assert.equal(prefs.normalizeRvx({ brightness: 80 }).brightness, 80);
  assert.equal(prefs.normalizeRvx({ miniStyle: "classic" }).miniStyle, "classic");
  assert.equal(prefs.normalizeRvx({ speedOverlayValue: 1.5 }).speedOverlayValue, 1.5);
});

test("getRvx / setRvx round-trip through localStorage youtube.rvx", () => {
  store.clear();
  assert.equal(prefs.getRvx().hideSeekbar, false);
  const next = prefs.setRvx({ hideSeekbar: true, miniWidth: 300, miniStyle: "classic" });
  assert.equal(next.hideSeekbar, true);
  assert.equal(next.miniWidth, 300);
  assert.equal(next.miniStyle, "classic");
  assert.equal(JSON.parse(store.get("youtube.rvx")).hideSeekbar, true);
  assert.equal(prefs.getRvx().miniWidth, 300);
  store.set("youtube.rvx", "{broken json");
  assert.equal(prefs.getRvx().hideSeekbar, false);
  store.clear();
});

test("rvxClassState maps booleans to html classes and modifiers", () => {
  const state = prefs.rvxClassState({
    hideCaptionsBtn: true, hideTime: true, hideShorts: true,
    miniRounded: false, miniGlass: false, miniStyle: "classic", miniWidth: 300,
  });
  assert.ok(state.classes.includes("rvx-hide-pp-captions"));
  assert.ok(state.classes.includes("rvx-hide-time"));
  assert.ok(state.classes.includes("rvx-hide-shorts"));
  assert.ok(state.classes.includes("rvx-mini-square"));
  assert.ok(state.classes.includes("rvx-mini-no-glass"));
  assert.ok(state.classes.includes("rvx-mini-classic"));
  assert.equal(state.miniWidth, 300);
  assert.equal(state.brightness, 100);
  assert.ok(!state.classes.includes("rvx-hide-comments"));
});

test("styles-rvx.css has a rule for every rvx-* class and the safe-area fixes", () => {
  const css = readFileSync(path.join(here, "styles-rvx.css"), "utf8");
  for (const cls of Object.values(prefs.RVX_CLASSES)) {
    assert.ok(css.includes("." + cls), "missing CSS for " + cls);
  }
  for (const cls of ["rvx-mini-square", "rvx-mini-no-glass", "rvx-mini-classic"]) {
    assert.ok(css.includes("." + cls), "missing CSS for " + cls);
  }
  // Android edge-to-edge: system-bar insets on the shell and player chrome.
  assert.ok(css.includes("env(safe-area-inset-top"));
  assert.ok(css.includes("env(safe-area-inset-bottom"));
  assert.ok(css.includes("env(safe-area-inset-left"));
  assert.ok(css.includes("env(safe-area-inset-right"));
  assert.ok(css.includes(".p-dim"));
  assert.ok(css.includes(".p-gesture-hud"));
});

test("Vertex Settings pages render every control wired to a pref key", () => {
  const player = rvxSettings.renderRvxPlayerPage();
  for (const key of ["loopVideo", "skipAutoplayCountdown", "speedOverlay", "speedOverlayValue",
    "expandDescription", "hideRelated", "hideCaptionsBtn",
    "hideDownloadBtn", "hidePrevNext", "hideFullscreenBtn", "hideSettingsBtn", "hideTime",
    "hideSeekbar", "hideSeekMarks"]) {
    assert.ok(player.includes(`rvx-${key}`), "player page missing " + key);
  }
  const mini = rvxSettings.renderRvxMiniPlayerPage();
  for (const key of ["miniStyle", "miniWidth", "miniRounded", "miniGlass", "miniHideTitle",
    "miniHideExtras", "miniDrag", "miniDoubleTapExpand", "miniSwipeDismiss"]) {
    assert.ok(mini.includes(`rvx-${key}`), "mini page missing " + key);
  }
  const shorts = rvxSettings.renderRvxShortsPage();
  for (const key of ["hideShorts", "shortsOpenInPlayer", "shortsLoop", "shortsHideButtons"]) {
    assert.ok(shorts.includes(`rvx-${key}`), "shorts page missing " + key);
  }
  const hide = rvxSettings.renderRvxHidePage();
  for (const key of ["hideChips", "hideContinueWatching", "hideLive", "hideComments",
    "hideSearchSuggestions", "hideNavShorts", "hideNavSubscriptions", "hideNavLibrary",
    "hideNavHistory", "hideNavDownloads", "hideNavProfile", "hideActionLike",
    "hideActionDislike", "hideActionShare", "hideActionSave", "hideActionDownload"]) {
    assert.ok(hide.includes(`rvx-${key}`), "hide page missing " + key);
  }
  const swipe = rvxSettings.renderRvxSwipePage();
  const dislike = rvxSettings.renderRvxDislikePage();
  const sponsor = rvxSettings.renderRvxSponsorPage(true, ["intro"]);
  assert.ok(sponsor.includes('data-sb-category="sponsor"'));
  assert.ok(!sponsor.includes('data-sb-category="intro" checked'));
  // General page controls (start page / nav / copy) live in yt-settings.
  const settingsSrc = readFileSync(new URL("./yt-settings.js", import.meta.url), "utf8");
  // Every pref key is reachable from one of the pages.
  const all = player + mini + shorts + hide + swipe + dislike + settingsSrc;
  for (const key of Object.keys(prefs.RVX_DEFAULTS)) {
    if (["miniWidth"].includes(key)) assert.ok(all.includes(`data-rvx-range="${key}"`));
    else assert.ok(all.includes(`data-rvx-toggle="${key}"`) || all.includes(`data-rvx-select="${key}"`) || all.includes(`data-rvx-range="${key}"`) || all.includes(`rvxToggle("${key}"`), "no control for " + key);
  }
  // Duplicates live in one place only: Hide comments on Feed,
  // swipe/brightness on Swipe controls.
  assert.ok(!player.includes('data-rvx-toggle="hideComments"'));
  assert.ok(!player.includes('data-rvx-toggle="swipeControls"'));
  assert.ok(!player.includes('data-rvx-range="brightness"'));
  assert.ok(hide.includes('data-rvx-toggle="hideComments"'));
  assert.ok(swipe.includes('data-rvx-range="brightness"'));
  // RVX row pattern: select subtitle = current value, slider box
  // with min/max + steppers, toggle state subtitle.
  assert.ok(player.includes('class="stg-select-value"'));
  assert.ok(swipe.includes('class="stg-slider-min">20%'));
  assert.ok(swipe.includes('data-rvx-step="-1"'));
  assert.ok(player.includes('class="stg-state"'));
  // SponsorBlock categories dim while the master is off.
  assert.ok(rvxSettings.renderRvxSponsorPage(false, []).includes("stg-dimmed"));
  assert.ok(player.includes("Always repeat"));
  assert.ok(mini.includes("Mini player style"));
  assert.ok(shorts.includes("Hide Shorts"));
  assert.ok(hide.includes("Video action buttons"));
});

test("Vertex Settings search index + nav pages are registered", () => {
  const labels = settings.SETTINGS_INDEX.map((r) => `${r.page}:${r.label}`);
  for (const page of ["player", "miniplayer", "shorts", "hide"]) {
    assert.ok(settings.SETTINGS_INDEX.some((r) => r.page === page), "no search rows for " + page);
  }
  assert.ok(labels.includes("player:Always repeat"));
  assert.ok(labels.includes("miniplayer:Mini player style"));
  assert.ok(labels.includes("shorts:Open Shorts in the normal player"));
  assert.ok(labels.includes("hide:Hide category chips"));
  // Search index: one entry per setting, new items included.
  const ids = settings.SETTINGS_INDEX.map((r) => `${r.page}:${r.label}`);
  assert.equal(new Set(ids).size, ids.length, "duplicate search entries");
  for (const id of ["general:Start page", "playback:Quality on Wi-Fi", "playback:Subtitle size",
    "data:Export backup", "sponsorblock:Skip SponsorBlock segments", "swipe:Video brightness",
    "hide:Hide comments", "branding:Theme settings", "miniplayer:Miniplayer"]) {
    assert.ok(ids.includes(id), "search index missing " + id);
  }
  const src = readFileSync(path.join(here, "yt-settings.js"), "utf8");
  assert.ok(src.includes('group: "Vertex Settings"'));
  assert.ok(src.includes("renderRvxPlayerPage"));
  assert.ok(src.includes("wireRvxPage(column)"));
});

test("wireRvxPage saves toggles, selects and ranges to youtube.rvx", () => {
  store.clear();
  const mk = (dataset, extra = {}) => {
    const handlers = {};
    return {
      dataset, ...extra,
      addEventListener: (t, fn) => { (handlers[t] ||= []).push(fn); },
      fire: (t) => (handlers[t] || []).forEach((fn) => fn()),
    };
  };
  const toggleEl = mk({ rvxToggle: "hideComments" }, { checked: true });
  const selectEl = mk({ rvxSelect: "miniStyle" }, { value: "classic" });
  const rangeEl = mk({ rvxRange: "miniWidth", rvxUnit: "px" }, { value: "300" });
  const outEl = { textContent: "" };
  const root = {
    querySelectorAll: (sel) =>
      sel === "[data-rvx-toggle]" ? [toggleEl] : sel === "[data-rvx-select]" ? [selectEl] : sel === "[data-rvx-range]" ? [rangeEl] : [],
    querySelector: () => outEl,
  };
  rvxSettings.wireRvxPage(root);
  toggleEl.fire("change");
  assert.equal(prefs.getRvx().hideComments, true);
  selectEl.fire("change");
  assert.equal(prefs.getRvx().miniStyle, "classic");
  rangeEl.fire("input");
  assert.equal(prefs.getRvx().miniWidth, 300);
  assert.equal(outEl.textContent, "300px");
  store.clear();
});

test("index.html and backup/reset lists include Vertex Settings", () => {
  const html = readFileSync(path.join(here, "index.html"), "utf8");
  assert.ok(html.includes('href="styles-rvx.css"'));
  assert.ok(html.includes('src="rvx-prefs.js"'));
  const data = readFileSync(path.join(here, "yt-data.js"), "utf8");
  assert.ok(data.includes('"youtube.rvx"'));
  assert.ok(data.includes('"youtube.branding"'));
  const shell = readFileSync(path.join(here, "yt-shell.js"), "utf8");
  assert.ok(shell.includes('"youtube.rvx"'));
  // The player / shorts / app modules read the RVX store.
  assert.ok(readFileSync(path.join(here, "yt-chrome.js"), "utf8").includes("rvx-prefs.js"));
  assert.ok(readFileSync(path.join(here, "yt-shorts.js"), "utf8").includes("rvx-prefs.js"));
  assert.ok(readFileSync(path.join(here, "yt-home.js"), "utf8").includes("rvx-prefs.js"));
  assert.ok(readFileSync(path.join(here, "yt-app.js"), "utf8").includes("shortsOpenInPlayer"));
});
