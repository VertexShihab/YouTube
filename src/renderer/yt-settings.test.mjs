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

test("formatBytes clamps negatives and promotes near-unit values", () => {
  assert.equal(settings.formatBytes(-500), "0 B");
  assert.equal(settings.formatBytes(1023.96 * 1024), "1 MB");
  assert.equal(settings.formatBytes(1023 * 1024), "1023 KB");
});

test("playback: ambient defaults off, non-standard quality stays selectable", () => {
  const def = settings.renderPlaybackSection(0, true, {});
  assert.ok(def.includes('id="yt-setting-ambient" />'));
  assert.ok(!def.includes('id="yt-setting-ambient" checked'));
  const custom = settings.renderPlaybackSection(900, true, {});
  assert.ok(custom.includes('<option value="900" selected>900p</option>'));
  assert.ok(custom.includes('aria-label="Preferred quality"'));
});

test("account: channel placeholder when backend marks none selected", () => {
  const html = settings.renderAccountSection(
    { signedIn: true, channel: "A" },
    { name: "A", channels: [
      { name: "A", handle: "@a", hasChannel: true, selected: false },
      { name: "", handle: "", hasChannel: false, selected: false },
    ] }
  );
  assert.ok(html.includes('<option value="" selected disabled>Choose channel</option>'));
  assert.ok(html.includes("Channel (no channel)"));
  assert.ok(!html.includes("undefined"));
});

test("storage unavailable is stated, not Calculating forever", () => {
  const html = settings.renderStorageSection(null, true);
  assert.ok(html.includes("Unavailable"));
  assert.ok(!html.includes("Calculating"));
  assert.ok(settings.renderMyDataSection({ errors: 0, attempts: 0 }, null, true).includes("Unavailable"));
});

test("about: missing version does not render a blank Version line", () => {
  const html = settings.renderAboutSection(null, "");
  assert.ok(!html.includes("Version </em>"));
  assert.ok(settings.renderAboutSection(null, "1.3.6").includes("Version 1.3.6"));
});

test("proxy input: pasted URL understood, invalid never persisted shape", () => {
  assert.deepEqual(
    settings.parseProxyInput({ enabled: true, type: "socks5", host: "socks5://127.0.0.1:1080/path", port: "" }).proxy,
    { enabled: true, type: "socks5", host: "127.0.0.1", port: 1080 }
  );
  assert.deepEqual(
    settings.parseProxyInput({ enabled: true, type: "http", host: "user@proxy.example", port: "8080" }).proxy,
    { enabled: true, type: "http", host: "proxy.example", port: 8080 }
  );
  assert.ok(settings.parseProxyInput({ enabled: true, type: "http", host: "127.0.0.1", port: "99999" }).error);
  assert.ok(settings.parseProxyInput({ enabled: true, type: "http", host: "", port: "8080" }).error);
  assert.ok(settings.parseProxyInput({ enabled: true, type: "http", host: "bad host", port: "8080" }).error);
  assert.equal(settings.parseProxyInput({ enabled: false, type: "http", host: "", port: "" }).proxy.enabled, false);
});

test("shortcuts list the verified player keys", () => {
  const labels = settings.PLAYER_SHORTCUTS.map(([k]) => k).join(" ");
  for (const key of ["Space", "M", "C", "F", "I", "N / P"]) assert.ok(labels.includes(key), key);
  const html = settings.renderShortcutsPage();
  assert.ok(html.includes("Play or pause"));
  assert.ok(html.includes("Picture-in-picture"));
});

test("appearance cards have no nested interactive; search finds Channel", () => {
  const html = settings.renderAppearancePage();
  assert.ok(!html.includes('role="button"'));
  assert.ok(html.includes('aria-label="Apply Deep Ocean"'));
  assert.ok(html.includes('aria-pressed='));
  const labels = settings.SETTINGS_INDEX.map((r) => `${r.page}:${r.label}`);
  assert.ok(labels.includes("account:Channel"));
});

test("libraryImportToast is one combined message", () => {
  const counts = { subscriptions: 12, playlists: 3 };
  assert.equal(
    settings.libraryImportToast(counts, { subscribed: 10, failedChannelIds: ["UCx", "UCy"] }),
    "Imported 12 subscriptions, 3 playlists — subscribed on your account: 10, 2 failed",
  );
  assert.equal(
    settings.libraryImportToast(counts, { subscribed: 12, failedChannelIds: [] }),
    "Imported 12 subscriptions, 3 playlists — subscribed on your account: 12",
  );
  assert.equal(
    settings.libraryImportToast(counts, { skipped: "signed out" }),
    "Imported 12 subscriptions, 3 playlists",
  );
  assert.equal(
    settings.libraryImportToast(counts, { skipped: "backend unavailable" }),
    "Imported 12 subscriptions, 3 playlists — subscriptions were not added to your account (backend unavailable)",
  );
});

test("preset preview colours live in the stylesheet, in sync with themes.js", async () => {
  // 2026-12-27: inline style backgrounds did not paint on the
  // user's PC (every card pale in light theme), so preview /
  // pill / swatch colours moved to per-preset CSS vars. This
  // guards both halves: no inline backgrounds in the card
  // markup, and every var matching the preset's real colours.
  const { readFileSync } = await import("node:fs");
  const { THEME_PRESETS } = await import("./themes.js");
  const css = readFileSync(new URL("./styles-settings.css", import.meta.url), "utf8");
  const html = settings.renderAppearancePage();
  assert.ok(!html.includes('class="thm-preview" style='), "preview must not rely on inline style");
  assert.ok(!html.includes('class="thm-swatch" style='), "swatches must not rely on inline style");
  for (const p of THEME_PRESETS) {
    const dark = p.dark?.["--bg"] || "#0c0a0e";
    const card = p.dark?.["--card"] || "#1c1820";
    const accent = p.accent || "#8191dc";
    const light = p.light?.["--bg"] || "#f6f4f8";
    const rule = `.thm-card[data-preset="${p.id}"] { --thm-dark: ${dark}; --thm-card-dark: ${card}; --thm-accent: ${accent}; --thm-light: ${light}; }`;
    assert.ok(css.includes(rule), `missing/drifted preview colours for ${p.id}`);
    assert.ok(html.includes(`data-preset="${p.id}"`), `card missing for ${p.id}`);
  }
  // Title-bar dim strip while settings is open (separate-strip fix).
  assert.ok(css.includes("body.settings-open::before"), "titlebar dim strip missing");
  assert.ok(css.includes("pointer-events: none"), "dim strip must not block window controls");
});
