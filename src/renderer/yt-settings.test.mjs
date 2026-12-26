// Node tests for Settings downloads-folder / storage rendering
// (features 5 and 8).
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.window = { matchMedia: () => ({ matches: false, addEventListener: () => {} }) };
globalThis.document = {
  documentElement: { dataset: {}, classList: { add: () => {}, remove: () => {}, contains: () => false }, style: { setProperty: () => {}, removeProperty: () => {} }, setAttribute: () => {}, removeAttribute: () => {} },
  body: { classList: { toggle: () => {}, contains: () => false } },
};
const settings = await import("./yt-settings.js");

test("formatBytes scales B/KB/MB/GB", () => {
  assert.equal(settings.formatBytes(0), "0 B");
  assert.equal(settings.formatBytes(512), "512 B");
  assert.equal(settings.formatBytes(1024), "1 KB");
  assert.equal(settings.formatBytes(1536), "1.5 KB");
  assert.equal(settings.formatBytes(5 * 1024 * 1024), "5 MB");
  assert.equal(settings.formatBytes(2.5 * 1024 * 1024 * 1024), "2.5 GB");
  assert.equal(settings.formatBytes(undefined), "0 B");
});

test("downloads section: change/open always, reset only when custom", () => {
  const def = settings.renderDownloadsSection({
    downloadsDir: "C:\\Users\\x\\AppData\\Roaming\\net.youtube.desktop\\youtube-downloads",
    sessionDir: "C:\\Users\\x\\AppData\\Roaming\\net.youtube.desktop\\youtube",
    isCustomDownloadsDir: false,
  });
  assert.ok(def.includes("youtube-downloads"));
  assert.ok(def.includes('id="yt-dl-folder-change"'));
  assert.ok(def.includes('id="yt-dl-folder-open"'));
  assert.ok(!def.includes('id="yt-dl-folder-reset"'));
  assert.ok(def.includes("moves your existing downloads"));

  const custom = settings.renderDownloadsSection({
    downloadsDir: "D:\\Videos\\YouTube",
    sessionDir: "C:\\session",
    isCustomDownloadsDir: true,
  });
  assert.ok(custom.includes("D:\\Videos\\YouTube"));
  assert.ok(custom.includes('id="yt-dl-folder-reset"'));

  const unavailable = settings.renderDownloadsSection({
    downloadsDir: "C:\\default\\youtube-downloads",
    sessionDir: "C:\\session",
    isCustomDownloadsDir: false,
    unavailableDownloadsDir: "E:\\Gone\\Videos",
  });
  assert.ok(unavailable.includes("E:\\Gone\\Videos"));
  assert.ok(unavailable.includes("not available right now"));
});

test("storage section shows downloads/cache/app-data sizes and clear", () => {
  const html = settings.renderStorageSection({
    downloadsBytes: 1500 * 1024 * 1024,
    downloadsCount: 3,
    cacheBytes: 2 * 1024 * 1024,
    localCacheBytes: 512 * 1024,
    appDataBytes: 40 * 1024 * 1024,
  });
  assert.ok(html.includes("3 downloaded videos"));
  assert.ok(html.includes("1.5 GB"));
  // Cache = backend 2 MB + local 0.5 MB.
  assert.ok(html.includes("2.5 MB"));
  assert.ok(html.includes("40 MB"));
  assert.ok(html.includes('id="yt-clear-cache"'));
  assert.ok(html.includes("sign-in, settings, history and downloads stay"));

  const loading = settings.renderStorageSection(null);
  assert.ok(loading.includes("Calculating…"));
  assert.ok(loading.includes('id="yt-clear-cache"'));
});

test("my data includes storage and settings search finds the rows", () => {
  const html = settings.renderMyDataSection({ errors: 0, attempts: 0 }, {
    downloadsBytes: 0, downloadsCount: 0, cacheBytes: 0, localCacheBytes: 0, appDataBytes: 1024,
  });
  assert.ok(html.includes("Storage"));
  assert.ok(html.includes("Clear cache"));
  assert.ok(html.includes("Export backup"));
  assert.ok(html.includes("also added to your YouTube account")); // import text is honest
  const labels = settings.SETTINGS_INDEX.map((r) => `${r.page}:${r.label}`);
  assert.ok(labels.includes("data:Storage"));
  assert.ok(labels.includes("data:Clear cache"));
  assert.ok(labels.includes("playback:Downloads folder"));
});

test("playback section: media keys + keep screen on toggles, default on", () => {
  const def = settings.renderPlaybackSection(0, true, {});
  assert.ok(def.includes('id="yt-setting-media-keys" checked'));
  assert.ok(def.includes('id="yt-setting-keep-screen-on" checked'));
  assert.ok(def.includes("Media keys and Windows overlay"));
  assert.ok(def.includes("Keep screen on while playing"));

  const off = settings.renderPlaybackSection(0, true, { mediaKeys: false, keepScreenOn: false });
  assert.ok(off.includes('id="yt-setting-media-keys" />'));
  assert.ok(off.includes('id="yt-setting-keep-screen-on" />'));
  assert.ok(!off.includes('id="yt-setting-media-keys" checked'));

  const labels = settings.SETTINGS_INDEX.map((r) => `${r.page}:${r.label}`);
  assert.ok(labels.includes("playback:Media keys and Windows overlay"));
  assert.ok(labels.includes("playback:Keep screen on while playing"));
});
